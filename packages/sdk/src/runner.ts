import { spawn, type ChildProcess } from "node:child_process";
import {
  findFreePort,
  generateAuthToken,
  startAuthProxy,
  type AuthProxyHandle,
} from "./auth-proxy.js";
import {
  resolveEffectiveConfig,
  type RetryConfig,
  type RouteRule,
  type TransportProtocol,
} from "./config.js";
import {
  assertCloudflaredAuth,
  assertCloudflaredInstalled,
} from "./preflight.js";
import { acquireLock, releaseLock } from "./state.js";
import {
  ensureTunnelAndDns,
  pickAvailablePrefix,
  resolveRoutes,
  writeTunnelConfig,
  type NormalizedRoute,
  type PickPrefixOptions,
  type ResolvedPrefix,
} from "./tunnel.js";

export interface ExposeOptions extends PickPrefixOptions {
  prefix: string;
  /** Local port to expose (required unless `cmd` is provided, which auto-picks a free port). */
  port?: number;
  cmd?: string;
  basePath?: string;
  /** Optional explicit config.yaml path */
  configPath?: string;
  /** Constant Bearer token (empty = disabled unless autoAuth is true) */
  token?: string;
  /** Generate a fresh random Bearer token per run when no constant token is set */
  autoAuth?: boolean;
  /** Target host to proxy (default: config.yaml localHost or "127.0.0.1") */
  localHost?: string;
  /** Transport protocol: auto | http2 | quic */
  protocol?: TransportProtocol;
  /** Retry settings (overrides config.yaml retries) */
  retries?: Partial<RetryConfig>;
  /** Optional path-based routing rules under the same hostname */
  routes?: RouteRule[];
  /** Overwrite existing DNS record instead of retrying random suffixes */
  overwriteDns?: boolean;
  /** Auto-restart cloudflared / supergateway if they exit unexpectedly (default: true) */
  autoRestart?: boolean;
  quiet?: boolean;
  onLog?: (msg: string) => void;
}

export interface ExposeHandle {
  resolved: ResolvedPrefix;
  publicUrl: string;
  port: number;
  tunnelTargetPort: number;
  authToken: string | null;
  routes: NormalizedRoute[];
  stop: () => Promise<void>;
  children: ChildProcess[];
}

export function formatMcpClientConfig(
  name: string,
  url: string,
  token?: string | null
): string {
  const entry: Record<string, unknown> = {
    type: "http",
    url,
  };
  if (token) {
    entry.headers = { Authorization: `Bearer ${token}` };
  }
  return JSON.stringify({ mcpServers: { [name]: entry } }, null, 2);
}

export async function startTunnel(
  options: ExposeOptions
): Promise<ExposeHandle> {
  const eff = resolveEffectiveConfig(
    {
      domain: options.domain,
      suffix: options.suffix,
      token: options.token,
      autoAuth: options.autoAuth,
      localHost: options.localHost,
      protocol: options.protocol,
      overwriteDns: options.overwriteDns ?? options.force,
      cloudflaredBin: options.cloudflaredBin,
      routes: options.routes,
      retries: options.retries ?? (options.collisionRetries !== undefined ? { collision: options.collisionRetries } : undefined),
    },
    options.configPath
  );

  const cfBin = eff.cloudflaredBin || "cloudflared";
  assertCloudflaredInstalled(cfBin);
  assertCloudflaredAuth();

  const warn = options.onWarn ?? ((msg: string) => console.warn(msg));

  const hasRoutes = eff.routes.length > 0;
  const catchAllRoute = eff.routes.find((r) => r.path === "/" || r.path === "/*");
  const targetPort =
    options.port ??
    (options.cmd ? await findFreePort() : undefined) ??
    catchAllRoute?.port ??
    (hasRoutes ? eff.routes[0].port : undefined);

  if (!targetPort) {
    throw new Error(
      `No local port specified.\n\nPass a port (e.g. "cfpipe 3000 --prefix ${options.prefix}"), add --route /api=8000, or pass --cmd to wrap a stdio MCP server.`
    );
  }

  const normalizedRoutes = hasRoutes
    ? resolveRoutes(eff.routes, options.port, eff.localHost)
    : [];

  const resolved = pickAvailablePrefix(options.prefix, {
    domain: eff.domain,
    suffix: eff.suffix,
    tunnelPrefix: options.tunnelPrefix,
    force: eff.overwriteDns,
    collisionRetries: eff.retries.collision,
    stages: options.stages,
    cloudflaredBin: cfBin,
    onWarn: warn,
    checker: options.checker,
    rng: options.rng,
  });

  const tunnelId = ensureTunnelAndDns(resolved, eff.overwriteDns, cfBin);

  const authToken = eff.token
    ? eff.token
    : eff.autoAuth
      ? generateAuthToken()
      : null;

  let authProxy: AuthProxyHandle | null = null;
  let tunnelTargetPort = targetPort;

  if (authToken) {
    if (normalizedRoutes.length > 1) {
      warn(
        "[cfpipe] Bearer auth proxy currently wraps only the primary target port; secondary path routes bypass the local auth proxy."
      );
    }
    authProxy = await startAuthProxy(targetPort, authToken);
    tunnelTargetPort = authProxy.port;
  }

  const publicUrl = options.cmd
    ? `${resolved.publicUrl}${options.basePath ?? ""}/mcp`
    : `${resolved.publicUrl}${options.basePath ?? ""}`;

  acquireLock({
    prefix: resolved.prefix,
    tunnelName: resolved.tunnelName,
    hostname: resolved.hostname,
    publicUrl,
    port: targetPort,
    pid: process.pid,
    startedAt: new Date().toISOString(),
    cmd: options.cmd,
  });

  const children: ChildProcess[] = [];
  const timers = new Set<NodeJS.Timeout>();
  const stdio = options.quiet ? "ignore" : "inherit";
  const autoRestart = options.autoRestart ?? true;
  let stopping = false;

  function spawnManaged(
    label: string,
    command: string,
    cmdArgs: string[]
  ): ChildProcess {
    let restarts = 0;
    const launch = (): ChildProcess => {
      const child = spawn(command, cmdArgs, { stdio });
      children.push(child);
      child.on("exit", (code, signal) => {
        if (stopping || !autoRestart) return;
        restarts += 1;
        if (eff.retries.startup >= 0 && restarts > eff.retries.startup) {
          warn(
            `[cfpipe] ${label} exited (code=${code ?? "null"}, signal=${signal ?? "null"}). Max startup retries (${eff.retries.startup}) reached.`
          );
          return;
        }
        const delayMs = Math.min(eff.retries.delayMs * restarts, 15_000);
        warn(
          `[cfpipe] ${label} exited (code=${code ?? "null"}, signal=${signal ?? "null"}). Restarting in ${delayMs / 1000}s (attempt ${restarts}/${eff.retries.startup})...`
        );
        const t = setTimeout(() => {
          timers.delete(t);
          if (!stopping) launch();
        }, delayMs);
        timers.add(t);
      });
      return child;
    };
    return launch();
  }

  if (options.cmd) {
    const gwArgs = [
      "-y",
      "supergateway",
      "--stdio",
      options.cmd,
      "--outputTransport",
      "streamableHttp",
      "--port",
      String(targetPort),
    ];
    if (options.basePath) {
      gwArgs.push("--basePath", options.basePath);
    }
    spawnManaged("supergateway", "npx", gwArgs);
  }

  const effectiveRoutes =
    authProxy && normalizedRoutes.length > 0
      ? normalizedRoutes.map((r) =>
          r.port === targetPort && r.isCatchAll
            ? { ...r, port: tunnelTargetPort, service: `http://127.0.0.1:${tunnelTargetPort}` }
            : r
        )
      : normalizedRoutes;

  const cfConfigPath = writeTunnelConfig(
    resolved.tunnelName,
    tunnelId,
    resolved.hostname,
    tunnelTargetPort,
    eff.localHost,
    effectiveRoutes
  );

  const cfArgs = ["tunnel", "--config", cfConfigPath, "run"];
  if (eff.protocol && eff.protocol !== "auto") {
    cfArgs.push("--protocol", eff.protocol);
  }
  cfArgs.push(tunnelId);

  spawnManaged("cloudflared", cfBin, cfArgs);

  const stop = async () => {
    if (stopping) return;
    stopping = true;
    for (const t of timers) clearTimeout(t);
    timers.clear();
    for (const child of children) {
      if (!child.killed) {
        child.kill("SIGINT");
      }
    }
    if (authProxy) {
      await authProxy.close();
      authProxy = null;
    }
    releaseLock(resolved.tunnelName);
  };

  return {
    resolved,
    publicUrl,
    port: targetPort,
    tunnelTargetPort,
    authToken,
    routes: normalizedRoutes,
    stop,
    children,
  };
}
