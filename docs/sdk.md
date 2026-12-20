# SDK Reference (`@mohamed_faaris/cft-sdk`)

## Exports

- `sanitizePrefix(raw: string): string` — Normalizes input into a DNS-safe label.
- `buildHostname(prefix: string, domain: string, suffix: string): string` — Builds `<prefix><suffix>.<domain>`.
- `checkTunnel(candidate: string, tunnelPrefix?: string): TunnelCheckResult` — Checks Cloudflare tunnel existence and local credentials ownership.
- `pickAvailablePrefix(rawPrefix: string, options?: PickPrefixOptions): ResolvedPrefix` — Resolves a free/owned prefix using the 1-digit ×3, 2-digit ×5, 3-digit ×10 retry policy.
- `ensureTunnelAndDns(resolved: ResolvedPrefix, force?: boolean): void` — Creates missing tunnels and configures DNS routing.
- `startTunnel(options: ExposeOptions): ExposeHandle` — End-to-end helper that resolves a prefix, starts `supergateway` (if `cmd` is given), spawns `cloudflared`, and returns `{ resolved, publicUrl, port, stop, children }`.
