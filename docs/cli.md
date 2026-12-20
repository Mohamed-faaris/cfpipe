# CLI Reference (`@mohamed_faaris/cft-cli`)

```text
cft <port> --prefix <word> [options]
cft --cmd "<stdio MCP command>" --prefix <word> [options]
```

## Flags

| Flag | Default | Description |
| :--- | :--- | :--- |
| `--prefix <word>` | `<hostname>-<port>` | Subdomain prefix (`laptop` → `laptop-mcp.faaris.tech`) |
| `--domain <domain>` | `CF_DOMAIN` or `faaris.tech` | Base Cloudflare domain |
| `--suffix <suffix>` | `-mcp` | Suffix appended to `<prefix>` (use `""` for no suffix) |
| `--port <port>` | `8001` | Local port to expose or bind `supergateway` to |
| `--cmd <command>` | — | Wrap a `stdio` MCP server using `supergateway` |
| `--base-path <path>` | — | Optional base path passed to `supergateway` |
| `--force` | `false` | Overwrite existing DNS/tunnel ownership intentionally |
| `--quiet` | `false` | Suppress `cloudflared` and `supergateway` logs |
| `-h`, `--help` | — | Print usage help |
