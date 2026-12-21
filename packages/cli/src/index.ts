#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { resolve } from "node:path";
import {
  DEFAULT_DOMAIN,
  DEFAULT_SUFFIX,
  deleteTunnel,
  formatMcpClientConfig,
  installService,
  listProfiles,
  listTunnels,
  loadProfile,
  readState,
  runDoctor,
  saveProfile,
  serializeProfileYaml,
  startTunnel,
  uninstallService,
  type ExposeHandle,
  type ExposeOptions,
  type ProfileConfig,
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

function printHelp(): void {
  console.log(`cfpipe - Publish local ports and stdio MCP servers via Cloudflare Tunnel

Usage:
  cfpipe <port> --prefix <word> [options]
  cfpipe --cmd "<stdio MCP command>" --prefix <word> [options]
  cfpipe --profile <name> [overrides]
  cfpipe --config <path/to/config.yaml> [overrides]
  cfpipe config set --profile <name> [options] [--out config.yaml]
  cfpipe config list
  cfpipe config show <name|path>
  cfpipe up [cfpipe.json]
  cfpipe ls
  cfpipe rm <prefix>
  cfpipe doctor
  cfpipe service install --prefix <word> [options] [--dry-run]
  cfpipe service uninstall --prefix <word>

Options:
  --prefix <word>     Subdomain prefix (e.g. "laptop" -> laptop.faaris.tech)
  --domain <domain>   Base domain (default: CF_DOMAIN env or "${DEFAULT_DOMAIN}")
  --suffix <suffix>   Optional hostname suffix (default: none)
  --port <port>       Local port to expose (auto-picked free port when used with --cmd)
  --cmd <command>     Wrap a stdio MCP server with supergateway -> Streamable HTTP
  --base-path <path>  Optional base path (e.g. "/app")
  --token <secret>    Optional Bearer token required on every request (default: none)
  --auto-auth         Auto-generate a strong random Bearer token
  --profile <name>    Optional saved YAML profile name from ~/.cfpipe/profiles/<name>.yaml
  --config <path>     Optional path to a config.yaml profile file
  --no-restart        Disable automatic restart if cloudflared/supergateway exits
  --force             Overwrite existing DNS/tunnel ownership intentionally
  --quiet             Suppress cloudflared and supergateway output
  -h, --help          Show this help message

Examples:
  cfpipe doctor
  cfpipe 3000 --prefix api
  cfpipe --cmd "npx -y @modelcontextprotocol/server-filesystem /workspace" --prefix laptop
  cfpipe config set --profile work --prefix api --port 3000 --save
  cfpipe --profile work
  cfpipe --config ./config.yaml
  cfpipe service install --cmd "npx -y @modelcontextprotocol/server-filesystem /workspace" --prefix laptop
  cfpipe up cfpipe.json
`);
}

function handleError(err: unknown): never {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}

async function cmdDoctor(): Promise<void> {
  const result = runDoctor();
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
  const tunnels = listTunnels();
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
  const { tunnelName } = deleteTunnel(prefix);
  console.log(`Deleted tunnel: ${tunnelName}`);
}

async function cmdConfig(rest: string[]): Promise<void> {
  const action = rest[0];
  const flags = rest.slice(1);

  if (action === "list" || action === "ls") {
    const profiles = listProfiles();
    if (profiles.length === 0) {
      console.log("No saved profiles found in ~/.cfpipe/profiles.");
      return;
    }
    for (const p of profiles) {
      console.log(p);
    }
    return;
  }

  if (action === "show") {
    const target = flags[0] ?? getFlag(flags, "--profile") ?? getFlag(flags, "--config");
    if (!target) {
      console.error("Usage: cfpipe config show <profile-name|config.yaml>");
      process.exit(1);
    }
    const cfg = loadProfile(target);
    process.stdout.write(serializeProfileYaml(cfg));
    return;
  }

  if (action === "set" || action === "save") {
    const name = getFlag(flags, "--profile") ?? "default";
    const outPath = getFlag(flags, "--out") ?? getFlag(flags, "--config");
    const portStr = getFlag(flags, "--port");
    const cmd = getFlag(flags, "--cmd");
    const cfg: ProfileConfig = {
      profile: name,
      mode: cmd ? "mcp" : "port",
      prefix: getFlag(flags, "--prefix"),
      domain: getFlag(flags, "--domain") ?? process.env.CF_DOMAIN ?? DEFAULT_DOMAIN,
      suffix: getFlag(flags, "--suffix") ?? DEFAULT_SUFFIX,
      port: portStr ? Number(portStr) : undefined,
      cmd,
      basePath: getFlag(flags, "--base-path"),
      token: getFlag(flags, "--token"),
      autoAuth: hasFlag(flags, "--auto-auth") ? true : undefined,
      force: hasFlag(flags, "--force") ? true : undefined,
      quiet: hasFlag(flags, "--quiet") ? true : undefined,
    };

    const writtenPath = saveProfile(name, cfg, { outPath });
    console.log(`Saved profile "${name}" to ${writtenPath}\n`);
    process.stdout.write(serializeProfileYaml(cfg));
    return;
  }

  console.error("Usage: cfpipe config <set|list|show> [options]");
  process.exit(1);
}

interface CfpipeConfigFile {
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
  const parsed = JSON.parse(readFileSync(configPath, "utf8")) as CfpipeConfigFile;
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
      suffix: svc.suffix ?? parsed.suffix ?? DEFAULT_SUFFIX,
      basePath: svc.basePath,
      token: svc.token,
      autoAuth: svc.autoAuth,
      force: svc.force,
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
  const profileArg = getFlag(args, "--profile") ?? getFlag(args, "--config");
  const loaded: ProfileConfig = profileArg ? loadProfile(profileArg) : {};

  const positionalPort = args.find((a) => /^\d+$/.test(a));
  const portFlag = getFlag(args, "--port") ?? positionalPort;
  const cmd = getFlag(args, "--cmd") ?? loaded.cmd;
  const port = portFlag !== undefined ? Number(portFlag) : loaded.port;

  if (port !== undefined && (!Number.isFinite(port) || port <= 0 || port > 65535)) {
    throw new Error(`Invalid port: ${portFlag}`);
  }

  const defaultPrefix = `${hostname().split(".")[0]}-${port ?? "mcp"}`;
  const opts: ExposeOptions = {
    prefix: getFlag(args, "--prefix") ?? loaded.prefix ?? defaultPrefix,
    port,
    cmd,
    domain: getFlag(args, "--domain") ?? loaded.domain ?? process.env.CF_DOMAIN ?? DEFAULT_DOMAIN,
    suffix: getFlag(args, "--suffix") ?? loaded.suffix ?? DEFAULT_SUFFIX,
    basePath: getFlag(args, "--base-path") ?? loaded.basePath,
    token: getFlag(args, "--token") ?? loaded.token,
    autoAuth: hasFlag(args, "--auto-auth") || Boolean(loaded.autoAuth),
    autoRestart: !hasFlag(args, "--no-restart"),
    force: hasFlag(args, "--force") || Boolean(loaded.force),
    quiet: hasFlag(args, "--quiet") || Boolean(loaded.quiet),
  };

  const handle = await startTunnel(opts);

  console.log(`\nLive at: ${handle.publicUrl}`);
  console.log(
    `Tunnel:  ${handle.resolved.tunnelName} -> http://127.0.0.1:${handle.port}${
      handle.authToken ? ` (protected via local Bearer proxy on :${handle.tunnelTargetPort})` : ""
    }`
  );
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

  switch (subcommand) {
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
      return cmdExpose();
  }
}

main().catch(handleError);
