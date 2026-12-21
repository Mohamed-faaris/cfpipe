import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export interface ProfileConfig {
  profile?: string;
  mode?: "port" | "mcp";
  prefix?: string;
  domain?: string;
  suffix?: string;
  port?: number;
  cmd?: string;
  basePath?: string;
  token?: string;
  autoAuth?: boolean;
  force?: boolean;
  quiet?: boolean;
}

export function sanitizeProfileName(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "") || "default"
  );
}

export function getProfilesDir(customDir?: string): string {
  return customDir ? resolve(customDir) : join(homedir(), ".cfpipe", "profiles");
}

export function getProfilePath(name: string, customDir?: string): string {
  return join(getProfilesDir(customDir), `${sanitizeProfileName(name)}.yaml`);
}

function formatYamlValue(val: string | number | boolean): string {
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  if (val === "" || /[:#"\n\r\t]|\s$|^\s/.test(val)) {
    return JSON.stringify(val);
  }
  return val;
}

export function serializeProfileYaml(cfg: ProfileConfig): string {
  const lines: string[] = [];
  const entries: Array<[keyof ProfileConfig, unknown]> = [
    ["profile", cfg.profile],
    ["mode", cfg.mode],
    ["prefix", cfg.prefix],
    ["domain", cfg.domain],
    ["suffix", cfg.suffix],
    ["port", cfg.port],
    ["cmd", cfg.cmd],
    ["basePath", cfg.basePath],
    ["token", cfg.token],
    ["autoAuth", cfg.autoAuth],
    ["force", cfg.force],
    ["quiet", cfg.quiet],
  ];

  for (const [key, value] of entries) {
    if (value === undefined || value === null) continue;
    if (key === "suffix" && value === "") continue;
    if (key === "token" && value === "") continue;
    lines.push(`${key}: ${formatYamlValue(value as string | number | boolean)}`);
  }
  return lines.join("\n") + "\n";
}

function parseYamlScalar(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith("\"") && trimmed.endsWith("\"")) ||
    (trimmed.startsWith("\x27") && trimmed.endsWith("\x27"))
  ) {
    if (trimmed.startsWith("\"")) {
      try {
        return JSON.parse(trimmed) as string;
      } catch {
        return trimmed.slice(1, -1);
      }
    }
    return trimmed.slice(1, -1);
  }
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^\d+$/.test(trimmed)) return Number(trimmed);
  return trimmed;
}

export function parseProfileYaml(content: string): ProfileConfig {
  const cfg: ProfileConfig = {};
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf(":");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const rawVal = trimmed.slice(idx + 1).trim();
    const val = parseYamlScalar(rawVal);

    switch (key) {
      case "profile":
        cfg.profile = String(val);
        break;
      case "mode":
        if (val === "port" || val === "mcp") cfg.mode = val;
        break;
      case "prefix":
        cfg.prefix = String(val);
        break;
      case "domain":
        cfg.domain = String(val);
        break;
      case "suffix":
        cfg.suffix = String(val);
        break;
      case "port":
        if (typeof val === "number" && Number.isFinite(val)) cfg.port = val;
        break;
      case "cmd":
        cfg.cmd = String(val);
        break;
      case "basePath":
        cfg.basePath = String(val);
        break;
      case "token":
        cfg.token = String(val);
        break;
      case "autoAuth":
        cfg.autoAuth = Boolean(val);
        break;
      case "force":
        cfg.force = Boolean(val);
        break;
      case "quiet":
        cfg.quiet = Boolean(val);
        break;
    }
  }
  return cfg;
}

export function saveProfile(
  name: string,
  cfg: ProfileConfig,
  opts: { outPath?: string; profilesDir?: string } = {}
): string {
  const cleanName = sanitizeProfileName(name);
  const target = opts.outPath ? resolve(opts.outPath) : getProfilePath(cleanName, opts.profilesDir);
  mkdirSync(dirname(target), { recursive: true });
  const payload = serializeProfileYaml({ ...cfg, profile: cleanName });
  writeFileSync(target, payload, "utf8");
  return target;
}

export function loadProfile(
  nameOrPath: string,
  opts: { profilesDir?: string } = {}
): ProfileConfig {
  const isFile =
    nameOrPath.endsWith(".yaml") ||
    nameOrPath.endsWith(".yml") ||
    nameOrPath.includes("/") ||
    nameOrPath.includes("\\") ||
    existsSync(resolve(nameOrPath));

  const target = isFile ? resolve(nameOrPath) : getProfilePath(nameOrPath, opts.profilesDir);
  if (!existsSync(target)) {
    throw new Error(`Profile config not found: ${target}`);
  }
  return parseProfileYaml(readFileSync(target, "utf8"));
}

export function listProfiles(opts: { profilesDir?: string } = {}): string[] {
  const dir = getProfilesDir(opts.profilesDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yaml") || f.endsWith(".yml"))
    .map((f) => f.replace(/\.ya?ml$/, ""))
    .sort();
}
