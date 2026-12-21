import {
  DEFAULT_DOMAIN,
  DEFAULT_SUFFIX,
  startTunnel,
  type ExposeHandle,
  type RetryStage,
} from "cfpipe-sdk";
import type { Plugin } from "vite";

export interface CfpipeVitePluginOptions {
  /** Subdomain prefix, e.g. "myapp" -> myapp-mcp.faaris.tech */
  prefix: string;
  /** Cloudflare domain (default: CF_DOMAIN env or "faaris.tech") */
  domain?: string;
  /** Optional hostname suffix after prefix (default: "") */
  suffix?: string;
  /** Optional Bearer token to protect the tunneled dev server */
  token?: string;
  /** Auto-generate a random Bearer token */
  autoAuth?: boolean;
  /** Force overwrite if another tunnel owns this prefix (default: false) */
  force?: boolean;
  /** Custom duplicate retry stages (default: 1-digit x3, 2-digit x5, 3-digit x10) */
  stages?: RetryStage[];
  /** Suppress cloudflared logs in Vite terminal (default: true) */
  quiet?: boolean;
}

export function cfpipePlugin(options: CfpipeVitePluginOptions): Plugin {
  let handle: ExposeHandle | null = null;
  const domain = options.domain ?? process.env.CF_DOMAIN ?? DEFAULT_DOMAIN;

  return {
    name: "vite-plugin-cfpipe",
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

        void startTunnel({
          prefix: options.prefix,
          port,
          domain,
          suffix: options.suffix ?? DEFAULT_SUFFIX,
          token: options.token,
          autoAuth: options.autoAuth,
          force: options.force ?? false,
          stages: options.stages,
          quiet: options.quiet ?? true,
          onWarn: (msg) => server.config.logger.warn(msg),
          onLog: (msg) => server.config.logger.info(msg),
        })
          .then((h) => {
            handle = h;
            server.config.logger.info(`  ➜  Tunnel:  ${h.publicUrl}`);
            if (h.authToken) {
              server.config.logger.info(`  ➜  Bearer:  ${h.authToken}`);
            }
          })
          .catch((err) => {
            server.config.logger.error(
              `[cfpipe] Failed to start tunnel:\n${
                err instanceof Error ? err.message : String(err)
              }`
            );
          });
      });

      server.httpServer?.once("close", () => {
        void handle?.stop();
        handle = null;
      });
    },
  };
}
