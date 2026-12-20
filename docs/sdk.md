# SDK Reference (`cfpipe-sdk`)

- `assertCloudflaredInstalled()` / `assertCloudflaredAuth()` / `runDoctor()` — Explicit preflight checks with OS install hints (`CloudflaredNotInstalledError`, `CloudflaredNotAuthenticatedError`).
- `pickAvailablePrefix(rawPrefix, options)` — Checks tunnel ownership and retries 1-digit (3×) → 2-digit (5×) → 3-digit (10×) on collision.
- `listTunnels()` / `deleteTunnel(prefix)` — Manage `cfpipe-*` tunnels via `cloudflared`.
- `startAuthProxy(targetPort, token)` / `generateAuthToken()` / `findFreePort()` — Zero-dependency Bearer-auth HTTP proxy and free-port finder.
- `generateServiceDefinition(cfg)` / `installService(cfg)` / `uninstallService(prefix)` — Linux `systemd --user` and macOS `launchd` background service helpers.
- `startTunnel(options)` — Async end-to-end runner with PID locking, optional auth proxy, auto-restart, and clean `stop()`.
- `formatMcpClientConfig(name, url, token)` — Builds a copy-paste MCP client JSON snippet.
