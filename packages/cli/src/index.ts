#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import {
  CLOUDFLARED_DOWNLOADS_URL,
  checkForUpdate,
  formatUpdateNotice,
  parseRouteSpec,
  DEFAULT_RETRIES,
  deleteTunnel,
  detectDefaults,
  formatMcpClientConfig,
  generateAuthToken,
  getActiveConfigPath,
  getGlobalConfigPath,
  getLocalConfigPath,
  installService,
  listTunnels,
  loadConfig,
  maskSecret,
  readState,
  resolveEffectiveConfig,
  runDoctor,
  saveConfig,
  serializeConfigYaml,
  setConfigKey,
  startTunnel,
  uninstallService,
  unsetConfigKey,
  type CfpipeConfig,
  type ExposeHandle,
  type ExposeOptions,
  type TransportProtocol,
} from "cfpipe-sdk";

const args = process.argv.slice(2);
const subcommand = args[0];

function getFlag(list: string[], name: string): string | undefined {
  const i = list.indexOf(name);
  return i !== -1 && list[i + 1] !== undefined ? list[i + 1] : undefined;
}

function hasFlag(list: string[], name: string): boolean {
  return list.includes(name);
}

function getAllFlags(list: string[], name: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < list.length; i++) {
    if (list[i] === name && list[i + 1] !== undefined) {
      out.push(list[i + 1]);
      i += 1;
    }
  }
  return out;
}

function getCliVersion(): string {
  try {
    const pkgPath = join(dirname(fileURLToPath(import.meta.url)), "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function startUpdateCheck(): void {
  const currentVersion = getCliVersion();
  void checkForUpdate({ packageName: "cfpipe-cli", currentVersion }).then((res) => {
    if (res?.updateAvailable) {
      console.error(formatUpdateNotice(res.packageName, res.currentVersion, res.latestVersion));
    }
  });
}

function printHelp(): void {
  console.log(`cfpipe - Dev tool for quick local testing, sharing, and Cloudflare Tunnel access

Usage:
  cfpipe init [--local] [--out <path>]
  cfpipe <port> --prefix <word> [options]
  cfpipe --cmd "<stdio MCP command>" --prefix <word> [options]
  cfpipe config show [--config <path>]
  cfpipe config set <key> <value> [--local] [--config <path>]
  cfpipe config unset <key> [--local] [--config <path>]
  cfpipe up [cfpipe.json]
  cfpipe ls
  cfpipe rm <prefix>
  cfpipe doctor
  cfpipe service install --prefix <word> [options] [--dry-run]
  cfpipe service uninstall --prefix <word>

Options:
  --prefix <word>     Subdomain prefix (e.g. "demo" -> demo.<domain>)
  --domain <domain>   Cloudflare domain (overrides config.yaml & CFPIPE_DOMAIN)
  --suffix <suffix>   Optional hostname suffix (default: none)
  --port <port>       Local port to expose (auto-picked free port with --cmd)
  --cmd <command>     Wrap a stdio MCP server with supergateway -> Streamable HTTP
  --base-path <path>  Optional base path (e.g. "/app")
  --route <path=port> Path-based route under the same URL (repeatable, e.g. /api=8000)
  --token <secret>    Constant Bearer token (overrides config.yaml token)
  --auto-auth         Generate a fresh random Bearer token when no constant token is set
  --config <path>     Explicit path to flat config.yaml (default: ./cfpipe.yaml or ~/.cfpipe/config.yaml)
  --protocol <proto>  Transport protocol: auto | http2 | quic
  --no-restart        Disable automatic restart if cloudflared/supergateway exits
  --force             Overwrite existing DNS/tunnel ownership intentionally
  --quiet             Suppress cloudflared and supergateway output
  -h, --help          Show this help message

Config keys (flat config.yaml — no profiles):
  domain, suffix, token, autoAuth, localHost, protocol,
  readyTimeoutMs, overwriteDns, cloudflaredBin,
  retries.collision, retries.startup, retries.delayMs

Examples:
  cfpipe init
  cfpipe 3000 --prefix demo
  cfpipe 5173 --prefix app --route /api=8000
  cfpipe config set domain example.com
  cfpipe config set token my-constant-secret
  cfpipe config set retries.collision 5
  cfpipe --cmd "npx -y @modelcontextprotocol/server-filesystem /workspace" --prefix laptop
  cfpipe doctor
`);
}

function handleError(err: unknown): never {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

async function cmdInit(rest: string[]): Promise<void> {
  const isLocal = hasFlag(rest, "--local");
  const explicitOut = getFlag(rest, "--out") ?? getFlag(rest, "--config");
  const targetPath = explicitOut
    ? resolve(explicitOut)
    : isLocal
      ? getLocalConfigPath()
      : getGlobalConfigPath();

  const detected = detectDefaults();
  const prev = detected.existingConfig;

  console.log("cfpipe init — auto-detected environment\n");
  console.log(
    `  cloudflared: ${
      detected.cloudflaredVersion
        ? `${detected.cloudflaredVersion} (${detected.cloudflaredBin ?? "PATH"})`
        : `not found — install from ${CLOUDFLARED_DOWNLOADS_URL}`
    }`
  );
  console.log(
    `  auth cert:   ${
      detected.hasCert
        ? detected.certPath
        : `missing — run "cloudflared tunnel login"`
    }`
  );
  console.log(
    `  domains:     ${
      detected.domains.length > 0 ? detected.domains.join(", ") : "(none detected)"
    }`
  );
  if (detected.existingConfigPath) {
    console.log(`  existing:    ${detected.existingConfigPath}`);
  }
  console.log(`  saving to:   ${targetPath}\n`);

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (label: string, fallback = ""): Promise<string> => {
    const hint = fallback ? ` [${fallback}]` : " [none]";
    const ans = (await rl.question(`${label}${hint}: `)).trim();
    return ans === "" ? fallback : ans;
  };

  try {
    const defaultDomain = prev.domain ?? detected.envHints.domain ?? detected.domains[0] ?? "";
    const domain = await ask("Default domain (optional)", defaultDomain);

    const defaultSuffix = prev.suffix ?? detected.envHints.suffix ?? "";
    const suffix = await ask("Custom hostname suffix (optional)", defaultSuffix);

    const defaultAuthMode = prev.token
      ? "constant"
      : prev.autoAuth
        ? "auto"
        : "none";
    const authChoiceRaw = (
      await ask("Auth mode (none | constant | auto)", defaultAuthMode)
    ).toLowerCase();
    const authMode =
      authChoiceRaw === "constant" || authChoiceRaw === "auto"
        ? authChoiceRaw
        : "none";

    let token = "";
    let autoAuth = false;
    if (authMode === "constant") {
      const hasExisting = Boolean(prev.token);
      const tokenPrompt = hasExisting
        ? "Constant Bearer token (Enter to keep existing, or type new / \"gen\")"
        : "Constant Bearer token (Enter to auto-generate one, or type secret)";
      const entered = (await rl.question(`${tokenPrompt}: `)).trim();
      if (!entered && hasExisting) {
        token = prev.token!;
      } else if (!entered || entered === "gen") {
        token = generateAuthToken();
        console.log(`  Generated constant token: ${token}`);
      } else {
        token = entered;
      }
    } else if (authMode === "auto") {
      autoAuth = true;
    }

    const colRaw = await ask(
      "Collision retries",
      String(prev.retries?.collision ?? DEFAULT_RETRIES.collision)
    );
    const startRaw = await ask(
      "Startup retries",
      String(prev.retries?.startup ?? DEFAULT_RETRIES.startup)
    );

    const localHost = await ask(
      "Local host",
      prev.localHost ?? detected.envHints.localHost ?? "127.0.0.1"
    );
    const protoRaw = (
      await ask("Protocol (auto | http2 | quic)", prev.protocol ?? detected.envHints.protocol ?? "auto")
    ).toLowerCase();
    const protocol: TransportProtocol =
      protoRaw === "http2" || protoRaw === "quic" ? protoRaw : "auto";

    const overwriteRaw = (
      await ask("Overwrite DNS on collision? (true | false)", String(prev.overwriteDns ?? false))
    ).toLowerCase();
    const overwriteDns = overwriteRaw === "true" || overwriteRaw === "yes" || overwriteRaw === "y";

    const isNonStandardBin =
      detected.cloudflaredBin &&
      !/^\/(usr\/)?(local\/)?bin\/cloudflared$/.test(detected.cloudflaredBin);

    const cfg: CfpipeConfig = {
      domain,
      suffix,
      retries: {
        collision: Math.max(0, Number.parseInt(colRaw, 10) || 0),
        startup: Math.max(0, Number.parseInt(startRaw, 10) || 0),
        delayMs: prev.retries?.delayMs ?? DEFAULT_RETRIES.delayMs,
      },
      token,
      autoAuth,
      localHost,
      protocol,
      readyTimeoutMs: prev.readyTimeoutMs ?? 15000,
      overwriteDns,
      cloudflaredBin: prev.cloudflaredBin ?? (isNonStandardBin ? detected.cloudflaredBin! : ""),
    };

    const written = saveConfig(cfg, { path: targetPath });
    console.log(`\nSaved config to ${written}`);
    console.log(`  domain:  ${cfg.domain || "(none)"}`);
    console.log(`  suffix:  ${cfg.suffix || "(none)"}`);
    console.log(`  auth:    ${authMode}${cfg.token ? ` (${maskSecret(cfg.token)})` : ""}`);
    console.log(`  retries: collision=${cfg.retries!.collision}, startup=${cfg.retries!.startup}`);

    if (!detected.cloudflaredVersion) {
      console.log(`\nNext step: install cloudflared from:\n  ${CLOUDFLARED_DOWNLOADS_URL}`);
    } else if (!detected.hasCert) {
      console.log(`\nNext step: run once to authorize your domain:\n  cloudflared tunnel login`);
    } else {
      console.log(`\nReady! Try: cfpipe 3000 --prefix demo`);
    }
  } finally {
    rl.close();
  }
}

async function cmdDoctor(): Promise<void> {
  const eff = resolveEffectiveConfig({}, getFlag(args, "--config"));
  const result = runDoctor(eff.cloudflaredBin || "cloudflared");
  console.log("cfpipe doctor\n");
  for (const check of result.checks) {
    const icon = check.ok ? "✓" : "✗";
    console.log(`  ${icon} ${check.name}: ${check.detail}`);
  }
  console.log();
  if (!result.ok) {
    process.exit(1);
  }
}

async function cmdList(): Promise<void> {
  const eff = resolveEffectiveConfig({}, getFlag(args, "--config"));
  const tunnels = listTunnels(undefined, eff.cloudflaredBin || "cloudflared");
  const state = readState();
  if (tunnels.length === 0) {
    console.log("No cfpipe tunnels found.");
    return;
  }
  console.log("PREFIX               OWNER       CONNS  LOCAL     TUNNEL ID");
  for (const t of tunnels) {
    const local = state[t.name] ? `PID ${state[t.name].pid}` : "stopped";
    const owner = t.mine ? "this-device" : "other";
    console.log(
      `${t.prefix.padEnd(20)} ${owner.padEnd(11)} ${String(t.connections).padEnd(6)} ${local.padEnd(9)} ${t.id}`
    );
  }
}

async function cmdRemove(rest: string[]): Promise<void> {
  const prefix = rest[0] ?? getFlag(rest, "--prefix");
  if (!prefix) {
    console.error("Usage: cfpipe rm <prefix>");
    process.exit(1);
  }
  const eff = resolveEffectiveConfig({}, getFlag(rest, "--config"));
  const { tunnelName } = deleteTunnel(prefix, undefined, eff.cloudflaredBin || "cloudflared");
  console.log(`Deleted tunnel: ${tunnelName}`);
}

async function cmdConfig(rest: string[]): Promise<void> {
  const action = rest[0];
  const flags = rest.slice(1);
  const explicitPath = getFlag(flags, "--config") ?? getFlag(flags, "--out");
  const isLocal = hasFlag(flags, "--local");

  if (!action || action === "show" || action === "get") {
    const path = getActiveConfigPath(explicitPath);
    if (!path) {
      console.log(`No config.yaml found yet. Run "cfpipe init" to create ${getGlobalConfigPath()}.`);
      return;
    }
    const cfg = loadConfig(path);
    const masked = { ...cfg, token: cfg.token ? maskSecret(cfg.token) : "" };
    console.log(`# ${path}`);
    process.stdout.write(serializeConfigYaml(masked));
    return;
  }

  if (action === "set") {
    const key = flags[0];
    const value = flags[1];
    if (!key || value === undefined) {
      console.error("Usage: cfpipe config set <key> <value> [--local] [--config <path>]");
      process.exit(1);
    }
    const targetPath = explicitPath
      ? resolve(explicitPath)
      : isLocal
        ? getLocalConfigPath()
        : getGlobalConfigPath();
    const current = existsSync(targetPath) ? loadConfig(targetPath) : {};
    const updated = setConfigKey(current, key, value);
    saveConfig(updated, { path: targetPath });
    const displayVal = key === "token" ? maskSecret(value) : value;
    console.log(`Updated ${key} = ${displayVal} in ${targetPath}`);
    return;
  }

  if (action === "unset" || action === "rm") {
    const key = flags[0];
    if (!key) {
      console.error("Usage: cfpipe config unset <key> [--local] [--config <path>]");
      process.exit(1);
    }
    const targetPath = explicitPath
      ? resolve(explicitPath)
      : isLocal
        ? getLocalConfigPath()
        : getGlobalConfigPath();
    const current = existsSync(targetPath) ? loadConfig(targetPath) : {};
    const updated = unsetConfigKey(current, key);
    saveConfig(updated, { path: targetPath });
    console.log(`Cleared ${key} in ${targetPath}`);
    return;
  }

  console.error("Usage: cfpipe config <show|set|unset> [key] [value]");
  process.exit(1);
}

interface CfpipeJsonConfigFile {
  domain?: string;
  suffix?: string;
  services: Array<{
    prefix: string;
    port?: number;
    cmd?: string;
    domain?: string;
    suffix?: string;
    basePath?: string;
    token?: string;
    autoAuth?: boolean;
    force?: boolean;
    quiet?: boolean;
  }>;
}

async function cmdUp(rest: string[]): Promise<void> {
  const configPath = resolve(rest[0] ?? "cfpipe.json");
  if (!existsSync(configPath)) {
    throw new Error(
      `Config file not found: ${configPath}\nCreate a cfpipe.json with a "services" array first.`
    );
  }
  const parsed = JSON.parse(readFileSync(configPath, "utf8")) as CfpipeJsonConfigFile;
  if (!Array.isArray(parsed.services) || parsed.services.length === 0) {
    throw new Error(`No "services" entries found in ${configPath}`);
  }

  const handles: ExposeHandle[] = [];
  for (const svc of parsed.services) {
    const h = await startTunnel({
      prefix: svc.prefix,
      port: svc.port,
      cmd: svc.cmd,
      domain: svc.domain ?? parsed.domain,
      suffix: svc.suffix ?? parsed.suffix,
      basePath: svc.basePath,
      token: svc.token,
      autoAuth: svc.autoAuth,
      overwriteDns: svc.force,
      quiet: svc.quiet ?? true,
    });
    handles.push(h);
    console.log(
      `✓ ${h.resolved.prefix} -> ${h.publicUrl} (localhost:${h.port}${
        h.authToken ? ", Bearer auth enabled" : ""
      })`
    );
    if (h.authToken) {
      console.log(`  Token: ${h.authToken}`);
    }
  }

  console.log("\nAll services running. Press Ctrl+C to stop.\n");

  const shutdown = async () => {
    await Promise.all(handles.map((h) => h.stop()));
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

async function cmdService(rest: string[]): Promise<void> {
  const action = rest[0];
  const flags = rest.slice(1);
  const prefix = getFlag(flags, "--prefix");

  if (action === "install") {
    if (!prefix) {
      console.error(
        "Usage: cfpipe service install --prefix <word> [--port <n>] [--cmd <command>] [--token <secret>] [--dry-run]"
      );
      process.exit(1);
    }
    const portStr = getFlag(flags, "--port");
    const dryRun = hasFlag(flags, "--dry-run");
    const res = installService(
      {
        prefix,
        port: portStr ? Number(portStr) : undefined,
        cmd: getFlag(flags, "--cmd"),
        domain: getFlag(flags, "--domain"),
        suffix: getFlag(flags, "--suffix"),
        token: getFlag(flags, "--token"),
        basePath: getFlag(flags, "--base-path"),
      },
      { dryRun }
    );

    if (dryRun) {
      console.log(`# Would write to: ${res.filePath}\n`);
      console.log(res.content);
      return;
    }

    console.log(`Installed ${res.platform} service: ${res.filePath}`);
    if (res.activated) {
      console.log(`Service "${res.serviceName}" enabled and started.`);
    } else {
      console.log(
        `Service file written, but could not auto-activate (run systemctl --user enable --now ${res.serviceName} or launchctl load -w ${res.filePath}).`
      );
    }
    return;
  }

  if (action === "uninstall") {
    const target = prefix ?? flags[0];
    if (!target) {
      console.error("Usage: cfpipe service uninstall --prefix <word>");
      process.exit(1);
    }
    const res = uninstallService(target);
    console.log(
      res.removed
        ? `Removed service: ${res.filePath}`
        : `Service not found: ${res.filePath}`
    );
    return;
  }

  console.error("Usage: cfpipe service <install|uninstall> --prefix <word>");
  process.exit(1);
}

async function cmdExpose(): Promise<void> {
  const configPath = getFlag(args, "--config");
  const positionalPort = args.find((a) => /^\d+$/.test(a));
  const portFlag = getFlag(args, "--port") ?? positionalPort;
  const cmd = getFlag(args, "--cmd");
  const port = portFlag !== undefined ? Number(portFlag) : undefined;

  if (port !== undefined && (!Number.isFinite(port) || port <= 0 || port > 65535)) {
    throw new Error(`Invalid port: ${portFlag}`);
  }

  const defaultPrefix = `${hostname().split(".")[0]}-${port ?? "mcp"}`;
  const routeSpecs = getAllFlags(args, "--route");
  const routes = routeSpecs.length > 0 ? routeSpecs.map(parseRouteSpec) : undefined;
  const protocolRaw = getFlag(args, "--protocol");
  const protocol =
    protocolRaw === "auto" || protocolRaw === "http2" || protocolRaw === "quic"
      ? protocolRaw
      : undefined;

  const opts: ExposeOptions = {
    prefix: getFlag(args, "--prefix") ?? defaultPrefix,
    port,
    cmd,
    domain: getFlag(args, "--domain"),
    suffix: getFlag(args, "--suffix"),
    basePath: getFlag(args, "--base-path"),
    routes,
    token: getFlag(args, "--token"),
    autoAuth: hasFlag(args, "--auto-auth") ? true : undefined,
    configPath,
    protocol,
    autoRestart: !hasFlag(args, "--no-restart"),
    overwriteDns: hasFlag(args, "--force") ? true : undefined,
    quiet: hasFlag(args, "--quiet"),
  };

  const handle = await startTunnel(opts);

  console.log(`\nLive at: ${handle.publicUrl}`);
  if (handle.routes.length > 0) {
    console.log(`Tunnel:  ${handle.resolved.tunnelName} (path-based routes)`);
    for (const r of handle.routes) {
      const displayPath = r.isCatchAll ? "/*" : `${r.prefix}/*`;
      console.log(`  ${displayPath.padEnd(18)} -> ${r.service}`);
    }
  } else {
    console.log(
      `Tunnel:  ${handle.resolved.tunnelName} -> http://127.0.0.1:${handle.port}${
        handle.authToken ? ` (protected via local Bearer proxy on :${handle.tunnelTargetPort})` : ""
      }`
    );
  }
  if (handle.authToken) {
    console.log(`Bearer:  ${handle.authToken}`);
  }
  if (cmd) {
    console.log("\nMCP client config (copy-paste):");
    console.log(
      formatMcpClientConfig(handle.resolved.prefix, handle.publicUrl, handle.authToken)
    );
  }
  console.log("\nPress Ctrl+C to stop.\n");

  const shutdown = async () => {
    await handle.stop();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

async function main(): Promise<void> {
  if (hasFlag(args, "--help") || hasFlag(args, "-h") || args.length === 0) {
    printHelp();
    process.exit(0);
  }

  startUpdateCheck();

  switch (subcommand) {
    case "init":
      return cmdInit(args.slice(1));
    case "doctor":
      return cmdDoctor();
    case "ls":
    case "list":
      return cmdList();
    case "rm":
    case "remove":
      return cmdRemove(args.slice(1));
    case "config":
      return cmdConfig(args.slice(1));
    case "up":
      return cmdUp(args.slice(1));
    case "service":
      return cmdService(args.slice(1));
    default:
      if (/^\d+$/.test(subcommand) || subcommand.startsWith("-")) {
        return cmdExpose();
      }
      console.error(`Unknown command: "${subcommand}"\n`);
      printHelp();
      process.exit(1);
  }
}

main().catch(handleError);
