import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export type TransportProtocol = "auto" | "http2" | "quic";

export interface RouteRule {
  path: string;
  port: number;
  localHost?: string;
}

export function parseRouteSpec(spec: string): RouteRule {
  const eqIdx = spec.indexOf("=");
  if (eqIdx === -1) {
    throw new Error(`Invalid route "${spec}". Use <path>=<port> (e.g. /api=8000 or /api/*=8000).`);
  }
  const rawPath = spec.slice(0, eqIdx).trim();
  const rawTarget = spec.slice(eqIdx + 1).trim();
  if (!rawPath.startsWith("/")) {
    throw new Error(`Invalid route path "${rawPath}". Route paths must start with "/".`);
  }
  let port: number;
  let localHost: string | undefined;
  if (/^\d+$/.test(rawTarget)) {
    port = Number(rawTarget);
  } else {
    let parsed: URL;
    try {
      parsed = new URL(rawTarget.includes("://") ? rawTarget : `http://${rawTarget}`);
    } catch {
      throw new Error(`Invalid route target "${rawTarget}". Expected a port or host:port.`);
    }
    port = Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
    localHost = parsed.hostname;
  }
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid route port "${rawTarget}". Expected 1-65535.`);
  }
  return localHost ? { path: rawPath, port, localHost } : { path: rawPath, port };
}

export interface RetryConfig {
  collision: number;
  startup: number;
  delayMs: number;
}

export interface CfpipeConfig {
  domain?: string;
  suffix?: string;
  retries?: Partial<RetryConfig>;
  token?: string;
  autoAuth?: boolean;
  localHost?: string;
  protocol?: TransportProtocol;
  readyTimeoutMs?: number;
  overwriteDns?: boolean;
  cloudflaredBin?: string;
  routes?: RouteRule[];
}

export interface ResolvedCfpipeConfig {
  domain: string;
  suffix: string;
  retries: RetryConfig;
  token: string;
  autoAuth: boolean;
  localHost: string;
  protocol: TransportProtocol;
  readyTimeoutMs: number;
  overwriteDns: boolean;
  cloudflaredBin: string;
  routes: RouteRule[];
}

export interface DetectedDefaults {
  cloudflaredBin: string | null;
  cloudflaredVersion: string | null;
  hasCert: boolean;
  certPath: string;
  domains: string[];
  existingConfigPath: string | null;
  existingConfig: CfpipeConfig;
  envHints: Partial<CfpipeConfig>;
}

export const DEFAULT_RETRIES: RetryConfig = {
  collision: 5,
  startup: 3,
  delayMs: 1000,
};

export function getGlobalConfigPath(): string {
  return join(homedir(), ".cfpipe", "config.yaml");
}

export function getLocalConfigPath(cwd = process.cwd()): string {
  return resolve(cwd, "cfpipe.yaml");
}

export function getActiveConfigPath(explicitPath?: string, cwd = process.cwd()): string | null {
  if (explicitPath) {
    return resolve(cwd, explicitPath);
  }
  const local = getLocalConfigPath(cwd);
  if (existsSync(local)) return local;
  const global = getGlobalConfigPath();
  if (existsSync(global)) return global;
  return null;
}

function unquoteYaml(val: string): string {
  const t = val.trim();
  if ((t.startsWith("\"") && t.endsWith("\"")) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

function stripInlineComment(line: string): string {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === "\"" && !inSingle) inDouble = !inDouble;
    else if (ch === "#" && !inSingle && !inDouble) {
      if (i === 0 || /\s/.test(line[i - 1])) {
        return line.slice(0, i);
      }
    }
  }
  return line;
}

function parseScalar(raw: string): string | number | boolean {
  const unquoted = unquoteYaml(raw);
  if (raw.trim() === "true") return true;
  if (raw.trim() === "false") return false;
  if (/^-?\d+$/.test(raw.trim())) return Number(raw.trim());
  return unquoted;
}

export function parseConfigYaml(yaml: string): CfpipeConfig {
  const cfg: CfpipeConfig = {};
  let section: "none" | "retries" | "routes" = "none";
  let currentRoute: Partial<RouteRule> | null = null;

  const flushRoute = () => {
    if (currentRoute && typeof currentRoute.path === "string" && typeof currentRoute.port === "number") {
      cfg.routes = cfg.routes ?? [];
      const rule: RouteRule = { path: currentRoute.path, port: currentRoute.port };
      if (currentRoute.localHost) rule.localHost = currentRoute.localHost;
      cfg.routes.push(rule);
    }
    currentRoute = null;
  };

  for (const rawLine of yaml.split(/\r?\n/)) {
    const line = stripInlineComment(rawLine).replace(/\s+$/, "");
    if (!line.trim()) continue;

    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    const trimmed = line.trim();

    if (indent === 0) {
      flushRoute();
      section = "none";
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx === -1) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      const rawVal = trimmed.slice(colonIdx + 1).trim();

      if (key === "retries" && rawVal === "") {
        section = "retries";
        cfg.retries = cfg.retries ?? {};
        continue;
      }
      if (key === "routes" && rawVal === "") {
        section = "routes";
        cfg.routes = cfg.routes ?? [];
        continue;
      }
      const val = parseScalar(rawVal);
      if (key === "domain") cfg.domain = String(val);
      else if (key === "suffix") cfg.suffix = String(val);
      else if (key === "token") cfg.token = String(val);
      else if (key === "autoAuth") cfg.autoAuth = Boolean(val);
      else if (key === "localHost") cfg.localHost = String(val);
      else if (key === "protocol" && (val === "auto" || val === "http2" || val === "quic")) {
        cfg.protocol = val;
      } else if (key === "readyTimeoutMs" && typeof val === "number") cfg.readyTimeoutMs = val;
      else if (key === "overwriteDns") cfg.overwriteDns = Boolean(val);
      else if (key === "cloudflaredBin") cfg.cloudflaredBin = String(val);
    } else if (section === "retries") {
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx === -1) continue;
      const key = trimmed.slice(0, colonIdx).trim();
      const rawVal = trimmed.slice(colonIdx + 1).trim();
      const val = parseScalar(rawVal);
      cfg.retries = cfg.retries ?? {};
      if (key === "collision" && typeof val === "number") cfg.retries.collision = val;
      else if (key === "startup" && typeof val === "number") cfg.retries.startup = val;
      else if (key === "delayMs" && typeof val === "number") cfg.retries.delayMs = val;
    } else if (section === "routes") {
      if (trimmed.startsWith("-")) {
        flushRoute();
        currentRoute = {};
        const rest = trimmed.slice(1).trim();
        if (rest) {
          const colonIdx = rest.indexOf(":");
          if (colonIdx !== -1) {
            const key = rest.slice(0, colonIdx).trim();
            const val = parseScalar(rest.slice(colonIdx + 1).trim());
            if (key === "path") currentRoute.path = String(val);
            else if (key === "port" && typeof val === "number") currentRoute.port = val;
            else if (key === "localHost") currentRoute.localHost = String(val);
          }
        }
      } else if (currentRoute) {
        const colonIdx = trimmed.indexOf(":");
        if (colonIdx === -1) continue;
        const key = trimmed.slice(0, colonIdx).trim();
        const val = parseScalar(trimmed.slice(colonIdx + 1).trim());
        if (key === "path") currentRoute.path = String(val);
        else if (key === "port" && typeof val === "number") currentRoute.port = val;
        else if (key === "localHost") currentRoute.localHost = String(val);
      }
    }
  }

  flushRoute();
  return cfg;
}

export function serializeConfigYaml(cfg: CfpipeConfig): string {
  const retries: RetryConfig = {
    collision: cfg.retries?.collision ?? DEFAULT_RETRIES.collision,
    startup: cfg.retries?.startup ?? DEFAULT_RETRIES.startup,
    delayMs: cfg.retries?.delayMs ?? DEFAULT_RETRIES.delayMs,
  };
  const q = (s: string | undefined) => JSON.stringify(s ?? "");
  return [
    "# cfpipe flat configuration (generated by `cfpipe init`)",
    `domain: ${q(cfg.domain)}`,
    `suffix: ${q(cfg.suffix)}`,
    "retries:",
    `  collision: ${retries.collision}`,
    `  startup: ${retries.startup}`,
    `  delayMs: ${retries.delayMs}`,
    "",
    "# Optional auth (defaults to none)",
    `token: ${q(cfg.token)}`,
    `autoAuth: ${cfg.autoAuth ? "true" : "false"}`,
    "",
    "# Optional runtime defaults",
    `localHost: ${q(cfg.localHost ?? "127.0.0.1")}`,
    `protocol: ${cfg.protocol ?? "auto"}`,
    `readyTimeoutMs: ${cfg.readyTimeoutMs ?? 15000}`,
    `overwriteDns: ${cfg.overwriteDns ? "true" : "false"}`,
    `cloudflaredBin: ${q(cfg.cloudflaredBin)}`,
    ...(cfg.routes && cfg.routes.length > 0
      ? [
          "",
          "# Optional path-based routing under one URL",
          "routes:",
          ...cfg.routes.flatMap((r) => [
            `  - path: ${q(r.path)}`,
            `    port: ${r.port}`,
            ...(r.localHost ? [`    localHost: ${q(r.localHost)}`] : []),
          ]),
        ]
      : []),
    "",
  ].join("\n");
}

export function loadConfig(explicitPath?: string, cwd = process.cwd()): CfpipeConfig {
  const target = getActiveConfigPath(explicitPath, cwd);
  if (!target) return {};
  if (!existsSync(target)) {
    if (explicitPath) {
      throw new Error(`Config file not found: ${target}`);
    }
    return {};
  }
  return parseConfigYaml(readFileSync(target, "utf8"));
}

export function saveConfig(
  cfg: CfpipeConfig,
  options: { path?: string; local?: boolean; cwd?: string } = {}
): string {
  const target = options.path
    ? resolve(options.cwd ?? process.cwd(), options.path)
    : options.local
      ? getLocalConfigPath(options.cwd)
      : getGlobalConfigPath();
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, serializeConfigYaml(cfg), "utf8");
  return target;
}

export function resolveEffectiveConfig(
  overrides: CfpipeConfig = {},
  explicitConfigPath?: string
): ResolvedCfpipeConfig {
  const fileCfg = loadConfig(explicitConfigPath);
  const envDomain = process.env.CFPIPE_DOMAIN ?? process.env.CF_DOMAIN;
  const envSuffix = process.env.CFPIPE_SUFFIX;
  const envToken = process.env.CFPIPE_TOKEN;
  const envProtocol = process.env.CFPIPE_PROTOCOL as TransportProtocol | undefined;
  const envLocalHost = process.env.CFPIPE_LOCAL_HOST;
  const envBin = process.env.CFPIPE_CLOUDFLARED_BIN;

  return {
    domain: (overrides.domain ?? envDomain ?? fileCfg.domain ?? "").trim(),
    suffix: overrides.suffix ?? envSuffix ?? fileCfg.suffix ?? "",
    retries: {
      collision:
        overrides.retries?.collision ??
        fileCfg.retries?.collision ??
        DEFAULT_RETRIES.collision,
      startup:
        overrides.retries?.startup ??
        fileCfg.retries?.startup ??
        DEFAULT_RETRIES.startup,
      delayMs:
        overrides.retries?.delayMs ??
        fileCfg.retries?.delayMs ??
        DEFAULT_RETRIES.delayMs,
    },
    token: overrides.token ?? envToken ?? fileCfg.token ?? "",
    autoAuth: overrides.autoAuth ?? fileCfg.autoAuth ?? false,
    localHost: overrides.localHost ?? envLocalHost ?? fileCfg.localHost ?? "127.0.0.1",
    protocol:
      overrides.protocol ??
      (envProtocol === "auto" || envProtocol === "http2" || envProtocol === "quic"
        ? envProtocol
        : undefined) ??
      fileCfg.protocol ??
      "auto",
    readyTimeoutMs: overrides.readyTimeoutMs ?? fileCfg.readyTimeoutMs ?? 15000,
    overwriteDns: overrides.overwriteDns ?? fileCfg.overwriteDns ?? false,
    cloudflaredBin: overrides.cloudflaredBin ?? envBin ?? fileCfg.cloudflaredBin ?? "",
    routes: overrides.routes && overrides.routes.length > 0 ? overrides.routes : (fileCfg.routes ?? []),
  };
}

export function setConfigKey(cfg: CfpipeConfig, key: string, rawValue: string): CfpipeConfig {
  const next: CfpipeConfig = {
    ...cfg,
    retries: { ...(cfg.retries ?? {}) },
  };
  const parseBool = (v: string) => {
    if (v === "true" || v === "1" || v === "yes") return true;
    if (v === "false" || v === "0" || v === "no") return false;
    throw new Error(`Invalid boolean value "${v}". Use true or false.`);
  };
  const parseNonNegInt = (v: string) => {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0) {
      throw new Error(`Invalid integer value "${v}". Expected a non-negative integer.`);
    }
    return n;
  };

  switch (key) {
    case "domain":
      next.domain = rawValue.trim();
      break;
    case "suffix":
      next.suffix = rawValue;
      break;
    case "token":
      next.token = rawValue;
      break;
    case "autoAuth":
      next.autoAuth = parseBool(rawValue);
      break;
    case "localHost":
      next.localHost = rawValue.trim();
      break;
    case "protocol":
      if (rawValue !== "auto" && rawValue !== "http2" && rawValue !== "quic") {
        throw new Error(`Invalid protocol "${rawValue}". Use auto, http2, or quic.`);
      }
      next.protocol = rawValue;
      break;
    case "readyTimeoutMs":
      next.readyTimeoutMs = parseNonNegInt(rawValue);
      break;
    case "overwriteDns":
      next.overwriteDns = parseBool(rawValue);
      break;
    case "cloudflaredBin":
      next.cloudflaredBin = rawValue.trim();
      break;
    case "retries.collision":
      next.retries!.collision = parseNonNegInt(rawValue);
      break;
    case "retries.startup":
      next.retries!.startup = parseNonNegInt(rawValue);
      break;
    case "retries.delayMs":
      next.retries!.delayMs = parseNonNegInt(rawValue);
      break;
    default:
      throw new Error(
        `Unknown config key "${key}". Valid keys: domain, suffix, token, autoAuth, localHost, protocol, readyTimeoutMs, overwriteDns, cloudflaredBin, retries.collision, retries.startup, retries.delayMs`
      );
  }
  return next;
}

export function unsetConfigKey(cfg: CfpipeConfig, key: string): CfpipeConfig {
  const next: CfpipeConfig = {
    ...cfg,
    retries: { ...(cfg.retries ?? {}) },
  };
  switch (key) {
    case "domain":
    case "suffix":
    case "token":
    case "localHost":
    case "cloudflaredBin":
      next[key] = "";
      break;
    case "autoAuth":
    case "overwriteDns":
      next[key] = false;
      break;
    case "protocol":
      next.protocol = "auto";
      break;
    case "readyTimeoutMs":
      next.readyTimeoutMs = 15000;
      break;
    case "retries.collision":
      delete next.retries!.collision;
      break;
    case "retries.startup":
      delete next.retries!.startup;
      break;
    case "retries.delayMs":
      delete next.retries!.delayMs;
      break;
    default:
      throw new Error(`Unknown config key "${key}".`);
  }
  return next;
}

export function maskSecret(secret?: string): string {
  if (!secret) return "(none)";
  if (secret.length <= 6) return "***";
  return `${secret.slice(0, 3)}***${secret.slice(-2)}`;
}

function extractDomainsFromYamlFile(filePath: string): string[] {
  const found: string[] = [];
  try {
    const content = readFileSync(filePath, "utf8");
    const regex = /hostname:\s*["']?([a-zA-Z0-9.-]+)["']?/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(content)) !== null) {
      const host = match[1].replace(/^\*\./, "");
      const parts = host.split(".");
      if (parts.length >= 2) {
        found.push(parts.slice(-2).join("."));
      }
    }
  } catch {
    // ignore unreadable config files
  }
  return found;
}

function scanDirForDomains(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const results: string[] = [];
  try {
    for (const entry of readdirSync(dir)) {
      if (entry.endsWith(".yml") || entry.endsWith(".yaml")) {
        results.push(...extractDomainsFromYamlFile(join(dir, entry)));
      }
    }
  } catch {
    // ignore
  }
  return results;
}

export function detectDefaults(cwd = process.cwd()): DetectedDefaults {
  const certPath = join(homedir(), ".cloudflared", "cert.pem");
  const hasCert = existsSync(certPath);

  let cloudflaredBin: string | null = null;
  let cloudflaredVersion: string | null = null;
  try {
    const lookupCmd = process.platform === "win32" ? "where" : "which";
    const resolved = execFileSync(lookupCmd, ["cloudflared"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    })
      .trim()
      .split(/\r?\n/)[0];
    if (resolved) cloudflaredBin = resolved;
  } catch {
    cloudflaredBin = null;
  }
  try {
    cloudflaredVersion = execFileSync(cloudflaredBin ?? "cloudflared", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    cloudflaredVersion = null;
  }

  const existingConfigPath = getActiveConfigPath(undefined, cwd);
  const existingConfig = existingConfigPath ? loadConfig(existingConfigPath, cwd) : {};

  const domainSet = new Set<string>();
  const envDomain = process.env.CFPIPE_DOMAIN ?? process.env.CF_DOMAIN;
  if (envDomain) domainSet.add(envDomain.trim());
  if (existingConfig.domain) domainSet.add(existingConfig.domain.trim());
  for (const d of scanDirForDomains(join(homedir(), ".cloudflared"))) domainSet.add(d);
  for (const d of scanDirForDomains(join(homedir(), ".cfpipe", "configs"))) domainSet.add(d);

  const envHints: Partial<CfpipeConfig> = {};
  if (envDomain) envHints.domain = envDomain;
  if (process.env.CFPIPE_SUFFIX) envHints.suffix = process.env.CFPIPE_SUFFIX;
  if (process.env.CFPIPE_TOKEN) envHints.token = process.env.CFPIPE_TOKEN;
  if (process.env.CFPIPE_LOCAL_HOST) envHints.localHost = process.env.CFPIPE_LOCAL_HOST;
  if (process.env.CFPIPE_PROTOCOL === "auto" || process.env.CFPIPE_PROTOCOL === "http2" || process.env.CFPIPE_PROTOCOL === "quic") {
    envHints.protocol = process.env.CFPIPE_PROTOCOL;
  }

  return {
    cloudflaredBin,
    cloudflaredVersion,
    hasCert,
    certPath,
    domains: Array.from(domainSet).filter(Boolean),
    existingConfigPath,
    existingConfig,
    envHints,
  };
}
