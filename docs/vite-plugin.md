# Vite Plugin Guide (`@mohamed_faaris/cft-vite-plugin`)

`cftPlugin` runs only in dev mode (`apply: "serve"`), automatically allows `.<domain>` in `server.allowedHosts`, detects Vite's actual bound port (including automatic port fallbacks like `5173` → `5174`), and stops the tunnel cleanly when Vite closes.

```ts
// vite.config.ts
import { defineConfig } from "vite";
import { cftPlugin } from "@mohamed_faaris/cft-vite-plugin";

export default defineConfig({
  plugins: [
    cftPlugin({
      prefix: "myapp",        // -> https://myapp-mcp.faaris.tech
      domain: "faaris.tech",  // optional
      suffix: "-mcp",         // optional (use "" for https://myapp.faaris.tech)
      quiet: true,            // optional
    }),
  ],
});
```
