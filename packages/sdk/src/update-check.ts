import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export const DEFAULT_UPDATE_CHECK_TTL_MS = 24 * 60 * 60 * 1000;

export interface UpdateCheckCache {
  lastCheckedAt: number;
  latestVersion: string;
}

export interface UpdateCheckOptions {
  packageName: string;
  currentVersion: string;
  cachePath?: string;
  ttlMs?: number;
  timeoutMs?: number;
  now?: number;
  fetchFn?: typeof fetch;
  registryUrl?: string;
}

export interface UpdateCheckResult {
  packageName: string;
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  fromCache: boolean;
}

export function getUpdateCheckCachePath(): string {
  return join(homedir(), ".cfpipe", "update-check.json");
}

function parseSemver(raw: string): [number, number, number] | null {
  const cleaned = raw.trim().replace(/^v/, "").split("-")[0];
  const parts = cleaned.split(".");
  if (parts.length !== 3) return null;
  const nums = parts.map((p) => Number.parseInt(p, 10));
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return [nums[0], nums[1], nums[2]];
}

/**
 * Returns >0 if `a` is newer than `b`, <0 if older, 0 if equal or unparseable.
 */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function formatUpdateNotice(
  packageName: string,
  currentVersion: string,
  latestVersion: string
): string {
  return `[cfpipe] Update available: ${packageName} ${currentVersion} -> ${latestVersion} (run: npm i -g ${packageName}@latest)`;
}

function readCache(cachePath: string): UpdateCheckCache | null {
  try {
    if (!existsSync(cachePath)) return null;
    const raw = JSON.parse(readFileSync(cachePath, "utf8")) as Partial<UpdateCheckCache>;
    if (typeof raw.lastCheckedAt === "number" && typeof raw.latestVersion === "string") {
      return { lastCheckedAt: raw.lastCheckedAt, latestVersion: raw.latestVersion };
    }
    return null;
  } catch {
    return null;
  }
}

function writeCache(cachePath: string, data: UpdateCheckCache): void {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    writeFileSync(cachePath, JSON.stringify(data, null, 2) + "\n", "utf8");
  } catch {
    // ignore cache write failures
  }
}

export function isUpdateCheckDisabled(): boolean {
  const optOut = (process.env.CFPIPE_NO_UPDATE_NOTIFIER ?? "").toLowerCase();
  if (optOut === "1" || optOut === "true" || optOut === "yes") return true;
  const ci = (process.env.CI ?? "").toLowerCase();
  if (ci === "1" || ci === "true") return true;
  return false;
}

export async function checkForUpdate(
  options: UpdateCheckOptions
): Promise<UpdateCheckResult | null> {
  if (isUpdateCheckDisabled()) return null;

  const cachePath = options.cachePath ?? getUpdateCheckCachePath();
  const ttlMs = options.ttlMs ?? DEFAULT_UPDATE_CHECK_TTL_MS;
  const timeoutMs = options.timeoutMs ?? 1500;
  const now = options.now ?? Date.now();
  const fetchFn = options.fetchFn ?? globalThis.fetch;

  const cached = readCache(cachePath);
  if (cached && now - cached.lastCheckedAt < ttlMs) {
    return {
      packageName: options.packageName,
      currentVersion: options.currentVersion,
      latestVersion: cached.latestVersion,
      updateAvailable: compareSemver(cached.latestVersion, options.currentVersion) > 0,
      fromCache: true,
    };
  }

  if (typeof fetchFn !== "function") return null;

  const baseUrl = (options.registryUrl ?? "https://registry.npmjs.org").replace(/\/+$/, "");
  const url = `${baseUrl}/${encodeURIComponent(options.packageName)}/latest`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();

  try {
    const res = await fetchFn(url, {
      signal: controller.signal,
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { version?: unknown };
    if (typeof data.version !== "string" || !data.version.trim()) return null;

    const latestVersion = data.version.trim();
    writeCache(cachePath, { lastCheckedAt: now, latestVersion });

    return {
      packageName: options.packageName,
      currentVersion: options.currentVersion,
      latestVersion,
      updateAvailable: compareSemver(latestVersion, options.currentVersion) > 0,
      fromCache: false,
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
