import { readSetting, writeSetting } from "./settings";
import { getHub } from "./hub";
import { logger } from "./logger";

export interface KillState {
  engaged: boolean;
  reason?: string;
  by?: string;
  at?: string;
}

const log = logger("killswitch");
const g = globalThis as typeof globalThis & { __sentinelKillLatch?: KillState };

/**
 * Current state. Latched in memory (an engaged switch can never be "un-seen" by a DB hiccup) and
 * FAIL-CLOSED: if the persisted state cannot be read, the switch is reported engaged.
 */
export async function killState(): Promise<KillState> {
  if (g.__sentinelKillLatch?.engaged) return g.__sentinelKillLatch;
  try {
    const v = (await readSetting<KillState>("kill")) ?? { engaged: false };
    if (v.engaged) g.__sentinelKillLatch = v;
    return v;
  } catch {
    return { engaged: true, reason: "kill state unreadable (fail-closed)", by: "system" };
  }
}

/** Engage-only from anything reachable by the web. Latches in memory first, then persists. */
export async function engageKill(reason: string, by: string): Promise<KillState> {
  const state: KillState = { engaged: true, reason, by, at: new Date().toISOString() };
  g.__sentinelKillLatch = state;
  log.warn("KILL SWITCH ENGAGED", { reason, by });
  try {
    await writeSetting("kill", state);
  } catch (e) {
    log.error("could not persist kill state (still latched in memory)", { error: String(e) });
  }
  getHub().bus.emit("kill", state);
  return state;
}

/** Operator-only (CLI / SQL). Deliberately NOT reachable from any route. */
export async function releaseKill(by: string): Promise<void> {
  g.__sentinelKillLatch = undefined;
  await writeSetting("kill", { engaged: false, by, at: new Date().toISOString() });
}
