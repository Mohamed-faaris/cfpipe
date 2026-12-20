#!/usr/bin/env node
import { hostname } from "node:os";
import { DEFAULT_DOMAIN, DEFAULT_SUFFIX, startTunnel } from "cfpipe-sdk";

const args = process.argv.slice(2);

function getFlag(name: string): string | undefined {
  const i = args.indexOf(name);
  return i !== -1 && args[i + 1] !== undefined ? args[i + 1] : undefined;
}

function hasFlag(name: string): boolean {
  return args.includes(name);
}

if (hasFlag("--help") || hasFlag("-h") || args.length === 0) {
  console.log(`cft - Publish local ports and stdio MCP servers via Cloudflare Tunnel

Usage:
  cfpipe <port> --prefix <word> [options]
  cfpipe --cmd "<stdio MCP command>" --prefix <word> [options]

Options:
  --prefix <word>     Subdomain prefix (e.g. "laptop" -> laptop-mcp.faaris.tech)
  --domain <domain>   Base domain (default: CF_DOMAIN env or "${DEFAULT_DOMAIN}")
  --suffix <suffix>   Hostname suffix (default: "${DEFAULT_SUFFIX}")
  --port <port>       Local port to expose or bind supergateway to (default: 8001)
  --cmd <command>     Wrap a stdio MCP server with supergateway -> Streamable HTTP
  --base-path <path>  Optional base path (e.g. "/desktop")
  --force             Overwrite existing DNS/tunnel ownership intentionally
  --quiet             Suppress cloudflared and supergateway output
  -h, --help          Show this help message

Examples:
  cfpipe 3000 --prefix api
  cfpipe --cmd "npx -y @wonderwhy-er/desktop-commander@latest" --prefix laptop
  cfpipe 5173 --prefix myapp --suffix ""
`);
  process.exit(0);
}

const positionalPort = args.find((a) => /^\d+$/.test(a));
const port = Number(getFlag("--port") ?? positionalPort ?? 8001);
const cmd = getFlag("--cmd");
const defaultPrefix = `${hostname().split(".")[0]}-${port}`;
const prefix = getFlag("--prefix") ?? defaultPrefix;
const domain = getFlag("--domain") ?? process.env.CF_DOMAIN ?? DEFAULT_DOMAIN;
const suffix = getFlag("--suffix") ?? DEFAULT_SUFFIX;
const basePath = getFlag("--base-path");
const force = hasFlag("--force");
const quiet = hasFlag("--quiet");

if (!Number.isFinite(port) || port <= 0 || port > 65535) {
  console.error(`Invalid port: ${port}`);
  process.exit(1);
}

try {
  const handle = startTunnel({
    prefix,
    port,
    cmd,
    domain,
    suffix,
    basePath,
    force,
    quiet,
  });

  console.log(`\nLive at: ${handle.publicUrl}`);
  console.log(
    `Tunnel:  ${handle.resolved.tunnelName} -> http://localhost:${handle.port}`
  );
  console.log("Press Ctrl+C to stop.\n");

  const shutdown = () => {
    handle.stop();
    process.exit(0);
  };

  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
} catch (err) {
  console.error(`\nError: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
}
