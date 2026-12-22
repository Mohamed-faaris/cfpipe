import {
  resolveEffectiveConfig,
  startTunnel,
  type ExposeHandle,
  type RetryConfig,
  type RetryStage,
  type TransportProtocol,
} from "cfpipe-sdk";
import type { Plugin } from "vite";

export interface CfpipeVitePluginOptions {
  /** Subdomain prefix, e.g. "myapp" -> myapp.<domain> */
  prefix: string;
  /** Cloudflare domain (inherits from config.yaml or CFPIPE_DOMAIN when omitted) */
  domain?: string;
  /** Optional hostname suffix after prefix (default: none) */
  suffix?: string;
  /** Optional constant Bearer token (default: none) */
  token?: string;
  /** Generate a random Bearer token per run when no constant token is set */
  autoAuth?: boolean;
  /** Optional path to flat config.yaml */
  configPath?: string;
  /** Retry overrides */
  retries?: Partial<RetryConfig>;
  /** Transport protocol override */
  protocol?: TransportProtocol;
  /** Overwrite existing DNS record instead of retrying suffixes */
  force?: boolean;
  /** Optional custom duplicate retry stages */
  stages?: RetryStage[];
  /** Suppress cloudflared logs in Vite terminal (default: true) */
  quiet?: boolean;
}

export function cfpipePlugin(options: CfpipeVitePluginOptions): Plugin {
  let handle: ExposeHandle | null = null;
  const eff = resolveEffectiveConfig(
    {
      domain: options.domain,
      suffix: options.suffix,
    },
    options.configPath
  );

  return {
    name: "vite-plugin-cfpipe",
    apply: "serve",

    config() {
      if (!eff.domain) return {};
      return {
        server: {
          allowedHosts: [`.${eff.domain}`],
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
          domain: options.domain,
          suffix: options.suffix,
          token: options.token,
          autoAuth: options.autoAuth,
          configPath: options.configPath,
          retries: options.retries,
          protocol: options.protocol,
          overwriteDns: options.force,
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
