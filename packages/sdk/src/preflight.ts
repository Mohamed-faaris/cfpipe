import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CLOUDFLARED_DOWNLOADS_URL =
  "https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/";

export class CloudflaredNotInstalledError extends Error {
  readonly installHint: string;
  constructor(installHint: string) {
    super(
      `cloudflared is not installed or not found in PATH.\n\nInstall it from Cloudflare's official page:\n${installHint}`
    );
    this.name = "CloudflaredNotInstalledError";
    this.installHint = installHint;
  }
}

export class CloudflaredNotAuthenticatedError extends Error {
  readonly certPath: string;
  constructor(certPath: string) {
    super(
      `cloudflared is not authenticated (missing ${certPath}).\n\nRun this once to log in and authorize your domain:\n  cloudflared tunnel login`
    );
    this.name = "CloudflaredNotAuthenticatedError";
    this.certPath = certPath;
  }
}

export function getInstallHint(): string {
  return `  ${CLOUDFLARED_DOWNLOADS_URL}`;
}

export function getCloudflaredCertPath(): string {
  return join(homedir(), ".cloudflared", "cert.pem");
}

export function getCloudflaredVersion(bin = "cloudflared"): string | null {
  try {
    const out = execFileSync(bin || "cloudflared", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim();
  } catch {
    return null;
  }
}

export function assertCloudflaredInstalled(bin = "cloudflared"): string {
  const version = getCloudflaredVersion(bin);
  if (!version) {
    throw new CloudflaredNotInstalledError(getInstallHint());
  }
  return version;
}

export function assertCloudflaredAuth(): string {
  const certPath = getCloudflaredCertPath();
  if (!existsSync(certPath)) {
    throw new CloudflaredNotAuthenticatedError(certPath);
  }
  return certPath;
}

export interface DoctorCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export function runDoctor(bin = "cloudflared"): { ok: boolean; checks: DoctorCheck[] } {
  const checks: DoctorCheck[] = [];

  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "Node.js",
    ok: nodeMajor >= 18,
    detail: `v${process.versions.node}${nodeMajor < 18 ? " (requires >= 18)" : ""}`,
  });

  const cfVersion = getCloudflaredVersion(bin);
  checks.push({
    name: "cloudflared",
    ok: Boolean(cfVersion),
    detail: cfVersion ?? `Not found. Install from ${CLOUDFLARED_DOWNLOADS_URL}`,
  });

  const certPath = getCloudflaredCertPath();
  const hasCert = existsSync(certPath);
  checks.push({
    name: "Cloudflare auth",
    ok: hasCert,
    detail: hasCert
      ? certPath
      : `Missing ${certPath} — run "cloudflared tunnel login"`,
  });

  let npxVersion: string | null = null;
  try {
    npxVersion = execFileSync("npx", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    npxVersion = null;
  }
  checks.push({
    name: "npx (for --cmd)",
    ok: Boolean(npxVersion),
    detail: npxVersion ? `v${npxVersion}` : "Not found in PATH",
  });

  return {
    ok: checks.every((c) => c.ok),
    checks,
  };
}
