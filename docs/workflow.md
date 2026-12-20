# Architecture & Workflow

1. **One-time auth per device:** Run `cloudflared tunnel login` once to save `~/.cloudflared/cert.pem`.
2. **Ownership & duplicate check:** `cfpipe` runs `cloudflared tunnel info cfpipe-<prefix>`:
   - `free` → tunnel doesn't exist yet; creates it and routes DNS.
   - `mine` → tunnel exists and `~/.cloudflared/<tunnel-id>.json` is present locally; reuses it.
   - `taken` → tunnel exists without local credentials; logs the conflicting tunnel name/ID and retries with random non-repeating numeric suffixes:
     - 1-digit (`0–9`): 3 tries
     - 2-digit (`10–99`): 5 tries
     - 3-digit (`100–999`): 10 tries
     - Fails cleanly if all 18 retries collide (unless `--force` is passed).
3. **DNS routing:** Uses `cloudflared tunnel route dns` without `--overwrite-dns` by default so other devices are never hijacked.
4. **SSL:** First-level hostnames (`*-mcp.faaris.tech`) are automatically covered by Cloudflare's free Universal SSL (`*.faaris.tech`).
5. **Process wiring:**
   - Port mode: connects `cloudflared` straight to `http://localhost:<port>`.
   - Command mode (`--cmd`): spawns `supergateway` to bridge `stdio` → Streamable HTTP, then tunnels that port.
6. **Clean shutdown:** `SIGINT` / `SIGTERM` stops both `cloudflared` and `supergateway`.
