import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_RETRIES, type RouteRule } from "./config.js";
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
  /** Maximum collision retry attempts (from config.yaml retries.collision) */
  collisionRetries?: number;
  /** Optional custom retry stages (overrides collisionRetries when provided) */
  stages?: RetryStage[];
  cloudflaredBin?: string;
  onWarn?: (message: string) => void;
  checker?: TunnelChecker;
  rng?: () => number;
}

export interface NormalizedRoute {
  path: string;
  prefix: string;
  regex: string | null;
  isCatchAll: boolean;
  port: number;
  localHost: string;
  service: string;
}

function escapeRegexLiteral(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, (m) => "\\" + m);
}

export function normalizeRoutePath(raw: string): {
  prefix: string;
  isCatchAll: boolean;
  regex: string | null;
} {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) {
    throw new Error(`Invalid route path "${raw}". Route paths must start with "/".`);
  }
  const withoutWildcard = trimmed.endsWith("/*")
    ? trimmed.slice(0, -2)
    : trimmed.endsWith("*")
      ? trimmed.slice(0, -1)
      : trimmed;
  const normalized = withoutWildcard.replace(/\/+$/, "") || "/";
  if (normalized === "/") {
    return { prefix: "/", isCatchAll: true, regex: null };
  }
  return {
    prefix: normalized,
    isCatchAll: false,
    regex: `^${escapeRegexLiteral(normalized)}(/.*)?$`,
  };
}

export function resolveRoutes(
  routes: RouteRule[],
  defaultPort: number | undefined,
  defaultLocalHost = "127.0.0.1"
): NormalizedRoute[] {
  const seen = new Set<string>();
  const resolved: NormalizedRoute[] = [];

  for (const r of routes) {
    if (!Number.isInteger(r.port) || r.port <= 0 || r.port > 65535) {
      throw new Error(`Invalid route port "${r.port}" for path "${r.path}". Expected 1-65535.`);
    }
    const { prefix, isCatchAll, regex } = normalizeRoutePath(r.path);
    if (seen.has(prefix)) {
      throw new Error(`Duplicate route path "${prefix}" in path-based routing configuration.`);
    }
    seen.add(prefix);
    const localHost = (r.localHost ?? defaultLocalHost).trim() || "127.0.0.1";
    resolved.push({
      path: r.path.trim(),
      prefix,
      regex,
      isCatchAll,
      port: r.port,
      localHost,
      service: `http://${localHost}:${r.port}`,
    });
  }

  if (defaultPort !== undefined && !seen.has("/")) {
    const localHost = defaultLocalHost.trim() || "127.0.0.1";
    resolved.push({
      path: "/*",
      prefix: "/",
      regex: null,
      isCatchAll: true,
      port: defaultPort,
      localHost,
      service: `http://${localHost}:${defaultPort}`,
    });
  }

  // Sort most-specific prefix first, catch-all "/" last
  resolved.sort((a, b) => {
    if (a.isCatchAll && !b.isCatchAll) return 1;
    if (!a.isCatchAll && b.isCatchAll) return -1;
    return b.prefix.length - a.prefix.length;
  });

  return resolved;
}

export interface ListedTunnel {
  id: string;
  name: string;
  prefix: string;
  mine: boolean;
  connections: number;
  createdAt?: string;
}

export const DEFAULT_DOMAIN = "";
export const DEFAULT_SUFFIX = "";
export const DEFAULT_TUNNEL_PREFIX = "cfpipe-";

export function buildRetryStages(maxRetries = DEFAULT_RETRIES.collision): RetryStage[] {
  if (maxRetries <= 0) return [];
  const d1 = Math.min(maxRetries, 3);
  const d2 = Math.min(Math.max(0, maxRetries - d1), 5);
  const d3 = Math.max(0, maxRetries - d1 - d2);
  const stages: RetryStage[] = [];
  if (d1 > 0) stages.push({ digits: 1, tries: d1 });
  if (d2 > 0) stages.push({ digits: 2, tries: d2 });
  if (d3 > 0) stages.push({ digits: 3, tries: d3 });
  return stages;
}

export function getCloudflaredDir(): string {
  return join(homedir(), ".cloudflared");
}

export function getCfpipeConfigPath(tunnelName: string): string {
  return join(homedir(), ".cfpipe", "configs", `${tunnelName}.yml`);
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
  suffix = ""
): string {
  return `${prefix}${suffix}.${domain}`;
}

function queryTunnelByName(tunnelName: string, bin = "cloudflared"): {
  id: string;
  name: string;
  connections: number;
} | null {
  const raw = execFileSync(
    bin || "cloudflared",
    ["tunnel", "list", "--output", "json", "--name", tunnelName],
    {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }
  );
  const parsed = JSON.parse(raw || "[]") as Array<{
    id: string;
    name: string;
    connections?: unknown[];
  }>;
  const exact = parsed.find((t) => t.name === tunnelName);
  if (!exact) return null;
  return {
    id: exact.id,
    name: exact.name,
    connections: Array.isArray(exact.connections) ? exact.connections.length : 0,
  };
}

export function checkTunnel(
  candidate: string,
  tunnelPrefix = DEFAULT_TUNNEL_PREFIX,
  bin = "cloudflared"
): TunnelCheckResult {
  assertCloudflaredInstalled(bin);
  assertCloudflaredAuth();

  const tunnelName = `${tunnelPrefix}${candidate}`;
  try {
    const found = queryTunnelByName(tunnelName, bin);
    if (!found) {
      return {
        status: "free",
        tunnelName,
        id: null,
        info: null,
      };
    }
    const isMine = existsSync(join(getCloudflaredDir(), `${found.id}.json`));
    return {
      status: isMine ? "mine" : "taken",
      tunnelName,
      id: found.id,
      info: `ID=${found.id}, connections=${found.connections}`,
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
  const domain = (
    options.domain ??
    process.env.CFPIPE_DOMAIN ??
    process.env.CF_DOMAIN ??
    DEFAULT_DOMAIN
  ).trim();

  if (!domain) {
    throw new Error(
      `No domain configured.\n\nRun "cfpipe init" to set a default domain, set "domain" in ~/.cfpipe/config.yaml, or pass --domain <your-domain>.`
    );
  }

  const suffix = options.suffix ?? DEFAULT_SUFFIX;
  const tunnelPrefix = options.tunnelPrefix ?? DEFAULT_TUNNEL_PREFIX;
  const stages = options.stages ?? buildRetryStages(options.collisionRetries ?? DEFAULT_RETRIES.collision);
  const warn = options.onWarn ?? ((msg: string) => console.warn(msg));
  const checker =
    options.checker ??
    ((cand, tp) => checkTunnel(cand, tp, options.cloudflaredBin || "cloudflared"));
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
      `  Trying up to ${stages.reduce((s, st) => s + st.tries, 0)} random suffix retries...`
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
    `Failed to allocate a free prefix for "${basePrefix}" after configured collision retries.`
  );
}

export function writeTunnelConfig(
  tunnelName: string,
  tunnelId: string,
  hostname: string,
  targetPort: number,
  localHost = "127.0.0.1",
  routes?: NormalizedRoute[]
): string {
  const cfgPath = getCfpipeConfigPath(tunnelName);
  mkdirSync(join(homedir(), ".cfpipe", "configs"), { recursive: true });
  const credsPath = join(getCloudflaredDir(), `${tunnelId}.json`);

  const ingressLines =
    routes && routes.length > 0
      ? routes.flatMap((r) => [
          `  - hostname: ${hostname}`,
          ...(r.regex ? [`    path: ${r.regex}`] : []),
          `    service: ${r.service}`,
        ])
      : [
          `  - hostname: ${hostname}`,
          `    service: http://${localHost}:${targetPort}`,
        ];

  const content = [
    `tunnel: ${tunnelId}`,
    `credentials-file: ${credsPath}`,
    "ingress:",
    ...ingressLines,
    "  - service: http_status:404",
    "",
  ].join("\n");
  writeFileSync(cfgPath, content, "utf8");
  return cfgPath;
}

export function ensureTunnelAndDns(
  resolved: ResolvedPrefix,
  force = false,
  bin = "cloudflared"
): string {
  const cfBin = bin || "cloudflared";
  assertCloudflaredInstalled(cfBin);
  assertCloudflaredAuth();

  let tunnelId = resolved.id;

  if (resolved.status === "free") {
    execFileSync(cfBin, ["tunnel", "create", resolved.tunnelName], {
      stdio: "inherit",
    });
    const created = queryTunnelByName(resolved.tunnelName, cfBin);
    tunnelId = created?.id ?? null;
  }

  if (!tunnelId) {
    const found = queryTunnelByName(resolved.tunnelName, cfBin);
    tunnelId = found?.id ?? null;
  }

  if (!tunnelId) {
    throw new Error(`Could not resolve tunnel ID for "${resolved.tunnelName}".`);
  }

  const dnsArgs = ["tunnel", "route", "dns"];
  if (force || resolved.status === "free") {
    dnsArgs.push("--overwrite-dns");
  }
  dnsArgs.push(tunnelId, resolved.hostname);

  try {
    execFileSync(cfBin, dnsArgs, { stdio: "inherit" });
  } catch (err) {
    if (resolved.status === "mine" && !force) {
      return tunnelId;
    }
    throw err;
  }

  return tunnelId;
}

export function listTunnels(
  tunnelPrefix = DEFAULT_TUNNEL_PREFIX,
  bin = "cloudflared"
): ListedTunnel[] {
  const cfBin = bin || "cloudflared";
  assertCloudflaredInstalled(cfBin);
  assertCloudflaredAuth();

  const raw = execFileSync(cfBin, ["tunnel", "list", "--output", "json"], {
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
  tunnelPrefix = DEFAULT_TUNNEL_PREFIX,
  bin = "cloudflared"
): { tunnelName: string } {
  const cfBin = bin || "cloudflared";
  assertCloudflaredInstalled(cfBin);
  assertCloudflaredAuth();

  const prefix = sanitizePrefix(rawPrefix);
  const tunnelName = `${tunnelPrefix}${prefix}`;
  execFileSync(cfBin, ["tunnel", "delete", "-f", tunnelName], {
    stdio: "inherit",
  });
  return { tunnelName };
}
