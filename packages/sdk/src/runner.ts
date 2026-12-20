import { spawn, type ChildProcess } from "node:child_process";
import {
  findFreePort,
  generateAuthToken,
  startAuthProxy,
  type AuthProxyHandle,
} from "./auth-proxy.js";
import {
  assertCloudflaredAuth,
  assertCloudflaredInstalled,
} from "./preflight.js";
import { acquireLock, releaseLock } from "./state.js";
import {
  ensureTunnelAndDns,
  pickAvailablePrefix,
  writeTunnelConfig,
  type PickPrefixOptions,
  type ResolvedPrefix,
} from "./tunnel.js";

export interface ExposeOptions extends PickPrefixOptions {
  prefix: string;
  /** Local port to expose (or bind supergateway to). Auto-picked when omitted with `cmd`. */
  port?: number;
  cmd?: string;
  basePath?: string;
  /** Explicit Bearer token to require on every incoming request */
  token?: string;
  /** Auto-generate a strong random Bearer token */
  autoAuth?: boolean;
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
  assertCloudflaredInstalled();
  assertCloudflaredAuth();

  const log = options.onLog ?? ((msg: string) => console.log(msg));
  const warn = options.onWarn ?? ((msg: string) => console.warn(msg));

  const targetPort =
    options.port ?? (options.cmd ? await findFreePort() : 8001);

  const resolved = pickAvailablePrefix(options.prefix, {
    domain: options.domain,
    suffix: options.suffix,
    tunnelPrefix: options.tunnelPrefix,
    force: options.force,
    stages: options.stages,
    onWarn: warn,
    checker: options.checker,
    rng: options.rng,
  });

  const tunnelId = ensureTunnelAndDns(resolved, options.force);

  const authToken = options.token ?? (options.autoAuth ? generateAuthToken() : null);
  let authProxy: AuthProxyHandle | null = null;
  let tunnelTargetPort = targetPort;

  if (authToken) {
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
    args: string[]
  ): ChildProcess {
    let restarts = 0;
    const launch = (): ChildProcess => {
      const child = spawn(command, args, { stdio });
      children.push(child);
      child.on("exit", (code, signal) => {
        if (stopping || !autoRestart) return;
        restarts += 1;
        const delayMs = Math.min(1000 * restarts, 10_000);
        warn(
          `[cfpipe] ${label} exited (code=${code ?? "null"}, signal=${signal ?? "null"}). Restarting in ${delayMs / 1000}s...`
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

  const cfConfigPath = writeTunnelConfig(
    resolved.tunnelName,
    tunnelId,
    resolved.hostname,
    tunnelTargetPort
  );

  spawnManaged("cloudflared", "cloudflared", [
    "tunnel",
    "--config",
    cfConfigPath,
    "run",
    tunnelId,
  ]);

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
    stop,
    children,
  };
}
