import { spawn, type ChildProcess } from "node:child_process";
import {
  ensureTunnelAndDns,
  pickAvailablePrefix,
  type PickPrefixOptions,
  type ResolvedPrefix,
} from "./tunnel.js";

export interface ExposeOptions extends PickPrefixOptions {
  prefix: string;
  port: number;
  cmd?: string;
  basePath?: string;
  quiet?: boolean;
  onLog?: (msg: string) => void;
}

export interface ExposeHandle {
  resolved: ResolvedPrefix;
  publicUrl: string;
  port: number;
  stop: () => void;
  children: ChildProcess[];
}

export function startTunnel(options: ExposeOptions): ExposeHandle {
  const log = options.onLog ?? ((msg: string) => console.log(msg));
  const resolved = pickAvailablePrefix(options.prefix, {
    domain: options.domain,
    suffix: options.suffix,
    tunnelPrefix: options.tunnelPrefix,
    force: options.force,
    stages: options.stages,
    onWarn: options.onWarn ?? log,
    checker: options.checker,
    rng: options.rng,
  });

  ensureTunnelAndDns(resolved, options.force);

  const children: ChildProcess[] = [];
  const stdio = options.quiet ? "ignore" : "inherit";

  if (options.cmd) {
    const gwArgs = [
      "-y",
      "supergateway",
      "--stdio",
      options.cmd,
      "--outputTransport",
      "streamableHttp",
      "--port",
      String(options.port),
    ];
    if (options.basePath) {
      gwArgs.push("--basePath", options.basePath);
    }
    const gw = spawn("npx", gwArgs, { stdio });
    children.push(gw);
  }

  const cf = spawn(
    "cloudflared",
    [
      "tunnel",
      "run",
      "--url",
      `http://localhost:${options.port}`,
      resolved.tunnelName,
    ],
    { stdio }
  );
  children.push(cf);

  const publicUrl = options.cmd
    ? `${resolved.publicUrl}${options.basePath ?? ""}/mcp`
    : `${resolved.publicUrl}${options.basePath ?? ""}`;

  const stop = () => {
    for (const child of children) {
      if (!child.killed) {
        child.kill("SIGINT");
      }
    }
  };

  return { resolved, publicUrl, port: options.port, stop, children };
}
