import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  assertCloudflaredAuth,
  assertCloudflaredInstalled,
} from "./preflight.js";

export type TunnelStatus = "free" | "mine" | "taken";

export interface TunnelCheckResult {
  status: TunnelStatus;
  tunnelName: string;
  id: string | null;
  info: string | null;
}

export interface RetryStage {
  digits: number;
  tries: number;
}

export interface ResolvedPrefix extends TunnelCheckResult {
  prefix: string;
  hostname: string;
  publicUrl: string;
}

export type TunnelChecker = (
  candidate: string,
  tunnelPrefix: string
) => TunnelCheckResult;

export interface PickPrefixOptions {
  domain?: string;
  suffix?: string;
  tunnelPrefix?: string;
  force?: boolean;
  stages?: RetryStage[];
  onWarn?: (message: string) => void;
  checker?: TunnelChecker;
  rng?: () => number;
}

export interface ListedTunnel {
  id: string;
  name: string;
  prefix: string;
  mine: boolean;
  connections: number;
  createdAt?: string;
}

export const DEFAULT_DOMAIN = "faaris.tech";
export const DEFAULT_SUFFIX = "-mcp";
export const DEFAULT_TUNNEL_PREFIX = "cfpipe-";

export const DEFAULT_RETRY_STAGES: RetryStage[] = [
  { digits: 1, tries: 3 },
  { digits: 2, tries: 5 },
  { digits: 3, tries: 10 },
];

export function getCloudflaredDir(): string {
  return join(homedir(), ".cloudflared");
}

export function sanitizePrefix(raw: string): string {
  const cleaned = raw
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!cleaned) {
    throw new Error(
      `Invalid prefix "${raw}". Use letters, numbers, or hyphens.`
    );
  }
  return cleaned;
}

export function buildHostname(
  prefix: string,
  domain: string,
  suffix: string
): string {
  return `${prefix}${suffix}.${domain}`;
}

export function checkTunnel(
  candidate: string,
  tunnelPrefix = DEFAULT_TUNNEL_PREFIX
): TunnelCheckResult {
  assertCloudflaredInstalled();
  assertCloudflaredAuth();

  const tunnelName = `${tunnelPrefix}${candidate}`;
  try {
    const info = execFileSync("cloudflared", ["tunnel", "info", tunnelName], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const id =
      info.match(
        /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i
      )?.[1] ?? null;
    const isMine = Boolean(
      id && existsSync(join(getCloudflaredDir(), `${id}.json`))
    );
    return {
      status: isMine ? "mine" : "taken",
      tunnelName,
      id,
      info: info.trim(),
    };
  } catch {
    return {
      status: "free",
      tunnelName,
      id: null,
      info: null,
    };
  }
}

function randomDigits(
  len: number,
  used: Set<string>,
  rng: () => number
): string | null {
  const min = len === 1 ? 0 : 10 ** (len - 1);
  const max = 10 ** len - 1;
  const range = max - min + 1;
  for (let i = 0; i < Math.max(50, range); i++) {
    const n = String(Math.floor(rng() * range) + min);
    if (!used.has(n)) {
      used.add(n);
      return n;
    }
  }
  return null;
}

export function pickAvailablePrefix(
  rawPrefix: string,
  options: PickPrefixOptions = {}
): ResolvedPrefix {
  const domain = options.domain ?? process.env.CF_DOMAIN ?? DEFAULT_DOMAIN;
  const suffix = options.suffix ?? DEFAULT_SUFFIX;
  const tunnelPrefix = options.tunnelPrefix ?? DEFAULT_TUNNEL_PREFIX;
  const stages = options.stages ?? DEFAULT_RETRY_STAGES;
  const warn = options.onWarn ?? ((msg: string) => console.warn(msg));
  const checker = options.checker ?? checkTunnel;
  const rng = options.rng ?? Math.random;
  const basePrefix = sanitizePrefix(rawPrefix);

  const first = checker(basePrefix, tunnelPrefix);
  if (first.status !== "taken" || options.force) {
    const hostname = buildHostname(basePrefix, domain, suffix);
    return {
      ...first,
      prefix: basePrefix,
      hostname,
      publicUrl: `https://${hostname}`,
    };
  }

  warn(
    `[cfpipe] "${buildHostname(basePrefix, domain, suffix)}" is already in use by another device.\n` +
      `  Tunnel: ${first.tunnelName} (ID: ${first.id ?? "unknown"})\n` +
      `  Trying random suffixes (1-digit x3, 2-digit x5, 3-digit x10)...`
  );

  const used = new Set<string>();

  for (const { digits, tries } of stages) {
    for (let attempt = 1; attempt <= tries; attempt++) {
      const rand = randomDigits(digits, used, rng);
      if (!rand) break;

      const candidate = `${basePrefix}-${rand}`;
      const result = checker(candidate, tunnelPrefix);
      const hostname = buildHostname(candidate, domain, suffix);

      if (result.status !== "taken") {
        warn(`[cfpipe] Using fallback: ${hostname}`);
        return {
          ...result,
          prefix: candidate,
          hostname,
          publicUrl: `https://${hostname}`,
        };
      }

      warn(
        `  [${digits}-digit ${attempt}/${tries}] "${candidate}" taken ` +
          `(Tunnel: ${result.tunnelName}, ID: ${result.id ?? "unknown"})`
      );
    }
  }

  throw new Error(
    `Failed to allocate a free prefix for "${basePrefix}" after all retry stages.`
  );
}

export function ensureTunnelAndDns(
  resolved: ResolvedPrefix,
  force = false
): void {
  assertCloudflaredInstalled();
  assertCloudflaredAuth();

  if (resolved.status === "free") {
    execFileSync("cloudflared", ["tunnel", "create", resolved.tunnelName], {
      stdio: "inherit",
    });
  }

  const dnsArgs = ["tunnel", "route", "dns"];
  if (force) dnsArgs.push("--overwrite-dns");
  dnsArgs.push(resolved.tunnelName, resolved.hostname);

  try {
    execFileSync("cloudflared", dnsArgs, { stdio: "inherit" });
  } catch (err) {
    if (resolved.status === "mine" && !force) {
      return;
    }
    throw err;
  }
}

export function listTunnels(
  tunnelPrefix = DEFAULT_TUNNEL_PREFIX
): ListedTunnel[] {
  assertCloudflaredInstalled();
  assertCloudflaredAuth();

  const raw = execFileSync("cloudflared", ["tunnel", "list", "--output", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

  const parsed = JSON.parse(raw || "[]") as Array<{
    id: string;
    name: string;
    created_at?: string;
    connections?: unknown[];
  }>;

  const cfDir = getCloudflaredDir();
  return parsed
    .filter((t) => t.name.startsWith(tunnelPrefix))
    .map((t) => ({
      id: t.id,
      name: t.name,
      prefix: t.name.slice(tunnelPrefix.length),
      mine: existsSync(join(cfDir, `${t.id}.json`)),
      connections: Array.isArray(t.connections) ? t.connections.length : 0,
      createdAt: t.created_at,
    }));
}

export function deleteTunnel(
  rawPrefix: string,
  tunnelPrefix = DEFAULT_TUNNEL_PREFIX
): { tunnelName: string } {
  assertCloudflaredInstalled();
  assertCloudflaredAuth();

  const prefix = sanitizePrefix(rawPrefix);
  const tunnelName = `${tunnelPrefix}${prefix}`;
  execFileSync("cloudflared", ["tunnel", "delete", "-f", tunnelName], {
    stdio: "inherit",
  });
  return { tunnelName };
}
