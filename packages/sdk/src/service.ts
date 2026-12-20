import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";
import { sanitizePrefix } from "./tunnel.js";

export interface ServiceConfig {
  prefix: string;
  port?: number;
  cmd?: string;
  domain?: string;
  suffix?: string;
  token?: string;
  basePath?: string;
  cfpipeBin?: string;
  nodeBin?: string;
  workingDir?: string;
}

export interface GeneratedService {
  platform: "linux" | "darwin";
  serviceName: string;
  filePath: string;
  content: string;
}

function buildCliArgs(cfg: ServiceConfig): string[] {
  const args: string[] = [];
  if (cfg.port !== undefined) args.push("--port", String(cfg.port));
  args.push("--prefix", sanitizePrefix(cfg.prefix));
  if (cfg.cmd) args.push("--cmd", cfg.cmd);
  if (cfg.domain) args.push("--domain", cfg.domain);
  if (cfg.suffix !== undefined) args.push("--suffix", cfg.suffix);
  if (cfg.token) args.push("--token", cfg.token);
  if (cfg.basePath) args.push("--base-path", cfg.basePath);
  return args;
}

function escapeSystemdArg(arg: string): string {
  if (/^[a-zA-Z0-9._:/-]+$/.test(arg)) return arg;
  return `"${arg.replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

export function generateServiceDefinition(
  cfg: ServiceConfig,
  targetPlatform: NodeJS.Platform = platform(),
  home = homedir()
): GeneratedService {
  const safePrefix = sanitizePrefix(cfg.prefix);
  const bin = cfg.cfpipeBin ?? "cfpipe";
  const cliArgs = buildCliArgs(cfg);
  const workDir = cfg.workingDir ?? home;

  if (targetPlatform === "linux") {
    const serviceName = `cfpipe-${safePrefix}.service`;
    const filePath = join(home, ".config", "systemd", "user", serviceName);
    const execStart = [bin, ...cliArgs].map(escapeSystemdArg).join(" ");
    const content = [
      "[Unit]",
      `Description=cfpipe tunnel (${safePrefix})`,
      "After=network-online.target",
      "Wants=network-online.target",
      "",
      "[Service]",
      "Type=simple",
      `WorkingDirectory=${workDir}`,
      `ExecStart=${execStart}`,
      "Restart=always",
      "RestartSec=5",
      `Environment=PATH=${process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin"}`,
      "",
      "[Install]",
      "WantedBy=default.target",
      "",
    ].join("\n");

    return { platform: "linux", serviceName, filePath, content };
  }

  if (targetPlatform === "darwin") {
    const label = `com.cfpipe.${safePrefix}`;
    const serviceName = `${label}.plist`;
    const filePath = join(home, "Library", "LaunchAgents", serviceName);
    const logDir = join(home, ".cfpipe", "logs");
    const programArgs = [bin, ...cliArgs]
      .map((a) => `    <string>${escapeXml(a)}</string>`)
      .join("\n");

    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${escapeXml(label)}</string>
  <key>ProgramArguments</key>
  <array>
${programArgs}
  </array>
  <key>WorkingDirectory</key>
  <string>${escapeXml(workDir)}</string>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${escapeXml(join(logDir, `${safePrefix}.out.log`))}</string>
  <key>StandardErrorPath</key>
  <string>${escapeXml(join(logDir, `${safePrefix}.err.log`))}</string>
</dict>
</plist>
`;
    return { platform: "darwin", serviceName, filePath, content };
  }

  throw new Error(
    `Background service installation is supported on Linux (systemd) and macOS (launchd). Current platform: ${targetPlatform}`
  );
}

export function installService(
  cfg: ServiceConfig,
  options: { dryRun?: boolean } = {}
): GeneratedService & { activated: boolean } {
  const def = generateServiceDefinition(cfg);
  if (options.dryRun) {
    return { ...def, activated: false };
  }

  mkdirSync(dirname(def.filePath), { recursive: true });
  writeFileSync(def.filePath, def.content, "utf8");

  let activated = false;
  if (def.platform === "linux") {
    try {
      execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "inherit" });
      execFileSync("systemctl", ["--user", "enable", "--now", def.serviceName], {
        stdio: "inherit",
      });
      activated = true;
    } catch {
      activated = false;
    }
  } else if (def.platform === "darwin") {
    mkdirSync(join(homedir(), ".cfpipe", "logs"), { recursive: true });
    try {
      execFileSync("launchctl", ["unload", def.filePath], { stdio: "ignore" });
    } catch {
      // ignore if not loaded yet
    }
    try {
      execFileSync("launchctl", ["load", "-w", def.filePath], { stdio: "inherit" });
      activated = true;
    } catch {
      activated = false;
    }
  }

  return { ...def, activated };
}

export function uninstallService(
  prefix: string
): { filePath: string; removed: boolean } {
  const def = generateServiceDefinition({ prefix });
  if (def.platform === "linux") {
    try {
      execFileSync("systemctl", ["--user", "disable", "--now", def.serviceName], {
        stdio: "ignore",
      });
    } catch {
      // ignore
    }
  } else if (def.platform === "darwin") {
    try {
      execFileSync("launchctl", ["unload", "-w", def.filePath], {
        stdio: "ignore",
      });
    } catch {
      // ignore
    }
  }

  if (existsSync(def.filePath)) {
    unlinkSync(def.filePath);
    if (def.platform === "linux") {
      try {
        execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore" });
      } catch {
        // ignore
      }
    }
    return { filePath: def.filePath, removed: true };
  }
  return { filePath: def.filePath, removed: false };
}
