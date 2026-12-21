# cfpipe

**cfpipe** is a Tunnelmole-style Cloudflare Tunnel toolkit for publishing local web servers and `stdio` MCP servers to your own domain without touching the Cloudflare dashboard.

## Monorepo Packages

| Package | Path | Description |
| :--- | :--- | :--- |
| `cfpipe-sdk` | `packages/sdk` | JS/TS SDK for tunnel checks, collision retries, Bearer auth proxy, service generators, and process runners |
| `cfpipe-cli` | `packages/cli` | TypeScript CLI (`cfpipe`) with `doctor`, `ls`, `rm`, `up`, and `service install/uninstall` |
| `vite-plugin-cfpipe` | `packages/vite-plugin` | Vite plugin (`cfpipePlugin`) that exposes your dev server automatically |

## Prerequisites

- **Node.js** 18+
- **`cloudflared`** installed and authenticated once per device:
  ```bash
  cloudflared tunnel login
  ```
  Run `cfpipe doctor` to verify your setup—if `cloudflared` or `cert.pem` is missing, `cfpipe` prints explicit OS-specific install/login steps.

## Quick Start

```bash
npm install -g cfpipe-cli
cfpipe doctor

# Expose a local HTTP server on port 3000
cfpipe 3000 --prefix api
# -> https://api-mcp.faaris.tech

# Wrap a stdio MCP server (stdio -> Streamable HTTP)
cfpipe --cmd "npx -y @modelcontextprotocol/server-filesystem /workspace" --prefix laptop --auto-auth
# -> https://laptop-mcp.faaris.tech/mcp  (+ prints copy-paste MCP client JSON)

# Keep it online across reboots (Linux systemd user service / macOS launchd)
cfpipe service install --prefix laptop --cmd "npx -y @modelcontextprotocol/server-filesystem /workspace" --token my-secret
```

## Multi-Service Mode (`cfpipe.json`)

```json
{
  "domain": "faaris.tech",
  "services": [
    { "prefix": "laptop", "cmd": "npx -y @modelcontextprotocol/server-filesystem /workspace", "autoAuth": true },
    { "prefix": "api", "port": 3000 }
  ]
}
```
```bash
cfpipe up cfpipe.json
```

## Vite Plugin

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { cfpipePlugin } from "vite-plugin-cfpipe";

export default defineConfig({
  plugins: [cfpipePlugin({ prefix: "myapp" })],
});
```

## Documentation

- [Architecture & Workflow](docs/workflow.md)
- [CLI Reference](docs/cli.md)
- [SDK Reference](docs/sdk.md)
- [Vite Plugin Guide](docs/vite-plugin.md)

## Optional Profiles (`config.yaml`)

Suffix and Bearer token both default to **none**. You can optionally save reusable settings to `config.yaml` or a named profile under `~/.cfpipe/profiles/<name>.yaml`:

```bash
# Save a named profile
cfpipe config set --profile work --prefix api --port 3000 --save

# Or write a local config.yaml
cfpipe config set --profile work --prefix api --port 3000 --out ./config.yaml

# Load and run (CLI flags override profile values)
cfpipe --profile work
cfpipe --config ./config.yaml
```
