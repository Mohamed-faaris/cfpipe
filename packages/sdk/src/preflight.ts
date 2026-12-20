import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

export class CloudflaredNotInstalledError extends Error {
  readonly installHint: string;
  constructor(installHint: string) {
    super(
      `cloudflared is not installed or not found in PATH.\n\nInstall it first:\n${installHint}`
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

export function getInstallHint(osPlatform = platform()): string {
  if (osPlatform === "darwin") {
    return "  brew install cloudflared";
  }
  if (osPlatform === "win32") {
    return "  winget install --id Cloudflare.cloudflared";
  }
  return [
    "  # Debian / Ubuntu:",
    "  curl -fsSL https://pkg.cloudflare.com/cloudflare-main.gpg | sudo tee /usr/share/keyrings/cloudflare-main.gpg >/dev/null",
    "  sudo apt-get update && sudo apt-get install -y cloudflared",
    "  # Or download binary: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/",
  ].join("\n");
}

export function getCloudflaredCertPath(): string {
  return join(homedir(), ".cloudflared", "cert.pem");
}

export function getCloudflaredVersion(): string | null {
  try {
    const out = execFileSync("cloudflared", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim();
  } catch {
    return null;
  }
}

export function assertCloudflaredInstalled(): string {
  const version = getCloudflaredVersion();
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

export function runDoctor(): { ok: boolean; checks: DoctorCheck[] } {
  const checks: DoctorCheck[] = [];

  // 1. Node.js
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push({
    name: "Node.js",
    ok: nodeMajor >= 18,
    detail: `v${process.versions.node}${nodeMajor < 18 ? " (requires >= 18)" : ""}`,
  });

  // 2. cloudflared binary
  const cfVersion = getCloudflaredVersion();
  checks.push({
    name: "cloudflared",
    ok: Boolean(cfVersion),
    detail: cfVersion ?? `Not found in PATH. Install:\n${getInstallHint()}`,
  });

  // 3. cloudflared cert.pem
  const certPath = getCloudflaredCertPath();
  const hasCert = existsSync(certPath);
  checks.push({
    name: "Cloudflare auth",
    ok: hasCert,
    detail: hasCert
      ? certPath
      : `Missing ${certPath} — run "cloudflared tunnel login"`,
  });

  // 4. npx availability (needed for --cmd / supergateway)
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
