import {
  DEFAULT_DOMAIN,
  DEFAULT_SUFFIX,
  startTunnel,
  type ExposeHandle,
  type RetryStage,
} from "@mohamed_faaris/cft-sdk";
import type { Plugin } from "vite";

export interface CftVitePluginOptions {
  /** Subdomain prefix, e.g. "myapp" -> myapp-mcp.faaris.tech */
  prefix: string;
  /** Cloudflare domain (default: CF_DOMAIN env or "faaris.tech") */
  domain?: string;
  /** Hostname suffix after prefix (default: "-mcp") */
  suffix?: string;
  /** Force overwrite if another tunnel owns this prefix (default: false) */
  force?: boolean;
  /** Custom duplicate retry stages (default: 1-digit x3, 2-digit x5, 3-digit x10) */
  stages?: RetryStage[];
  /** Suppress cloudflared logs in Vite terminal (default: true) */
  quiet?: boolean;
}

export function cftPlugin(options: CftVitePluginOptions): Plugin {
  let handle: ExposeHandle | null = null;
  const domain = options.domain ?? process.env.CF_DOMAIN ?? DEFAULT_DOMAIN;

  return {
    name: "@mohamed_faaris/cft-vite-plugin",
    apply: "serve",

    config() {
      return {
        server: {
          allowedHosts: [`.${domain}`],
        },
      };
    },

    configureServer(server) {
      server.httpServer?.once("listening", () => {
        const addr = server.httpServer?.address();
        const port = typeof addr === "object" && addr ? addr.port : 5173;

        try {
          handle = startTunnel({
            prefix: options.prefix,
            port,
            domain,
            suffix: options.suffix ?? DEFAULT_SUFFIX,
            force: options.force ?? false,
            stages: options.stages,
            quiet: options.quiet ?? true,
            onWarn: (msg) => server.config.logger.warn(msg),
            onLog: (msg) => server.config.logger.info(msg),
          });
          server.config.logger.info(`  ➜  Tunnel:  ${handle.publicUrl}`);
        } catch (err) {
          server.config.logger.error(
            `[cft] Failed to start tunnel: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      });

      server.httpServer?.once("close", () => {
        handle?.stop();
        handle = null;
      });
    },
  };
}
