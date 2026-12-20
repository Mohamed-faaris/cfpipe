# cfpipe

**cfpipe** is a lightweight, Tunnelmole-style Cloudflare Tunnel toolkit for publishing local web servers and `stdio` MCP servers (like [DesktopCommanderMCP](https://github.com/wonderwhy-er/DesktopCommanderMCP)) to `*-mcp.faaris.tech` without touching the Cloudflare dashboard.

## Monorepo Packages

| Package | Path | Description |
| :--- | :--- | :--- |
| `cfpipe-sdk` | `packages/sdk` | JavaScript/TypeScript SDK for tunnel checks, collision retries, DNS routing, and process runners |
| `cfpipe-cli` | `packages/cli` | TypeScript CLI (`cfpipe`) for exposing ports or `stdio` MCP commands |
| `vite-plugin-cfpipe` | `packages/vite-plugin` | Vite plugin (`cfpipePlugin`) that exposes your dev server automatically |

## Prerequisites

- **Node.js** 18+
- **`cloudflared`** installed and authenticated once per device:
  ```bash
  cloudflared tunnel login
  ```
  Select your domain (default: `faaris.tech`). This saves `~/.cloudflared/cert.pem` locally.

## Quick Start

```bash
npm install
npm run check   # builds all packages and runs SDK tests
npm link -w cfpipe-cli
```

### CLI

```bash
# Expose a local HTTP server on port 3000
cfpipe 3000 --prefix api
# -> https://api-mcp.faaris.tech

# Wrap DesktopCommanderMCP (stdio -> Streamable HTTP) and publish it
cfpipe --cmd "npx -y @wonderwhy-er/desktop-commander@latest" --prefix laptop
# -> https://laptop-mcp.faaris.tech/mcp
```

### Vite Plugin

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { cfpipePlugin } from "vite-plugin-cfpipe";

export default defineConfig({
  plugins: [cfpipePlugin({ prefix: "myapp" })],
});
```

### SDK

```ts
import { startTunnel } from "cfpipe-sdk";

const handle = startTunnel({ prefix: "api", port: 3000 });
console.log("Live at:", handle.publicUrl);
// Later: handle.stop();
```

## Documentation

- [Architecture & Workflow](docs/workflow.md)
- [CLI Reference](docs/cli.md)
- [SDK Reference](docs/sdk.md)
- [Vite Plugin Guide](docs/vite-plugin.md)

## Security Note

Never expose shell-executing MCP servers (like DesktopCommanderMCP) publicly without authentication. Protect `*-mcp.faaris.tech` with **Cloudflare Access** (free tier supports up to 50 users).
