import { appendAudit } from "./store";
import { getSetting, setSetting } from "./settings";
import { logger } from "./log";

const log = logger("kill");

/**
 * Kill switch. Engaging is FAIL-SAFE and therefore available to the
 * authenticated web layer; releasing is deliberately NOT exposed over HTTP
 * (use `node scripts/sentinel-release-kill.mjs` on the host). Both write the audit log.
 */
export async function engageKill(reason: string, actor: string): Promise<void> {
  await setSetting("kill_switch", { engaged: true, reason: reason.slice(0, 200), ts: new Date().toISOString() });
  await appendAudit({ event: "kill_engaged", network: "-", xrp: 0, decision: { reason: reason.slice(0, 200), actor } });
  log.warn(`KILL SWITCH ENGAGED by ${actor}`);
}

export async function releaseKill(actor: string): Promise<void> {
  await setSetting("kill_switch", { engaged: false, reason: "", ts: new Date().toISOString() });
  await appendAudit({ event: "kill_released", network: "-", xrp: 0, decision: { actor } });
  log.warn(`kill switch released by ${actor}`);
}

export async function killState() {
  return getSetting("kill_switch", true);
}
