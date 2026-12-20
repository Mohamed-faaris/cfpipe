import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface ActiveTunnelEntry {
  prefix: string;
  tunnelName: string;
  hostname: string;
  publicUrl: string;
  port: number;
  pid: number;
  startedAt: string;
  cmd?: string;
}

export type StateMap = Record<string, ActiveTunnelEntry>;

export function getStatePath(): string {
  return join(homedir(), ".cfpipe", "state.json");
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    if (err && typeof err === "object" && "code" in err && err.code === "EPERM") {
      return true;
    }
    return false;
  }
}

export function readState(statePath = getStatePath()): StateMap {
  if (!existsSync(statePath)) return {};
  try {
    const raw = JSON.parse(readFileSync(statePath, "utf8")) as StateMap;
    const pruned: StateMap = {};
    for (const [k, entry] of Object.entries(raw)) {
      if (entry && isProcessAlive(entry.pid)) {
        pruned[k] = entry;
      }
    }
    return pruned;
  } catch {
    return {};
  }
}

export function writeState(state: StateMap, statePath = getStatePath()): void {
  mkdirSync(dirname(statePath), { recursive: true });
  writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", "utf8");
}

export function acquireLock(
  entry: ActiveTunnelEntry,
  statePath = getStatePath()
): void {
  const state = readState(statePath);
  const existing = state[entry.tunnelName];
  if (existing && existing.pid !== entry.pid && isProcessAlive(existing.pid)) {
    throw new Error(
      `Tunnel "${entry.tunnelName}" (${existing.hostname}) is already running on this device (PID ${existing.pid}). Stop it first or pick another --prefix.`
    );
  }
  state[entry.tunnelName] = entry;
  writeState(state, statePath);
}

export function releaseLock(
  tunnelName: string,
  pid = process.pid,
  statePath = getStatePath()
): void {
  const state = readState(statePath);
  if (state[tunnelName] && state[tunnelName].pid === pid) {
    delete state[tunnelName];
    writeState(state, statePath);
  }
}
