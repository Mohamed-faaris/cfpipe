# CLI Reference (`cfpipe-cli`)

```text
cfpipe <port> --prefix <word> [options]
cfpipe --cmd "<stdio MCP command>" --prefix <word> [options]
cfpipe up [cfpipe.json]
cfpipe ls
cfpipe rm <prefix>
cfpipe doctor
cfpipe service install --prefix <word> [options] [--dry-run]
cfpipe service uninstall --prefix <word>
```

## Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--prefix <word>` | `<hostname>-<port>` | Subdomain prefix (`laptop` → `laptop-mcp.faaris.tech`) |
| `--domain <domain>` | `CF_DOMAIN` or `faaris.tech` | Base Cloudflare domain |
| `--suffix <suffix>` | `-mcp` | Suffix appended to `<prefix>` (use `""` for no suffix) |
| `--port <port>` | auto free port (with `--cmd`) or `8001` | Local port to expose or bind `supergateway` to |
| `--cmd <command>` | — | Wrap a `stdio` MCP server using `supergateway` |
| `--base-path <path>` | — | Optional base path passed to `supergateway` |
| `--token <secret>` | — | Require `Authorization: Bearer <secret>` via local auth proxy |
| `--auto-auth` | `false` | Auto-generate a random Bearer token and print it |
| `--no-restart` | `false` | Disable automatic restart if `cloudflared` or `supergateway` exits |
| `--force` | `false` | Overwrite existing DNS/tunnel ownership intentionally |
| `--quiet` | `false` | Suppress `cloudflared` and `supergateway` logs |
