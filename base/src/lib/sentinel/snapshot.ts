import { ensureHub } from "./hub";
import { getSetting } from "./settings";
import { parseLimits } from "./risk";
import { recentAlerts, recentAudit, recentPredictions, tradeUsage } from "./store";
import { killState } from "./killswitch";
import { NotifierOrgan } from "./organs/notifier";
import type { RadarSnapshot, WatchdogSnapshot } from "./types";

/**
 * One read-only JSON snapshot for the web/phone view. Contains no secrets and no
 * way to act — everything here is derived from Hub snapshots + Store reads.
 */
export async function buildState(authMode: "token" | "open") {
  const hub = ensureHub();
  const [kill, limitsRaw, usage, alerts, audit, preds, network, execMode] = await Promise.all([
    killState(),
    getSetting("limits"),
    tradeUsage(),
    recentAlerts(30),
    recentAudit(15),
    recentPredictions(10),
    getSetting("network"),
    getSetting("execution_mode"),
  ]);
  return {
    now: Date.now(),
    authMode,
    hub: { startedAt: hub.startedAt, organs: hub.organs().map((o) => ({ id: o.id, name: o.name, description: o.description })) },
    modules: {
      autotrade: hub.getState("organ:autotrade") ?? null,
      recipes: hub.getState("organ:recipes") ?? null,
      portfolio: hub.getState("portfolio") ?? null,
      maker: hub.getState("organ:maker") ?? null,
      scanner: hub.getState("organ:scanner") ?? null,
      learner: hub.getState("learner") ?? null,
      briefing: hub.getState("briefing") ?? null,
    },
    radar: hub.getState<RadarSnapshot>("radar") ?? null,
    watchdog: hub.getState<WatchdogSnapshot>("watchdog") ?? null,
    risk: { kill, limits: parseLimits(limitsRaw), usage, network, executionMode: execMode, mainnetAllowedByHost: process.env.SENTINEL_ALLOW_MAINNET === "1" },
    push: { ntfy: NotifierOrgan.enabled() },
    alerts,
    audit,
    predictions: preds,
  };
}
