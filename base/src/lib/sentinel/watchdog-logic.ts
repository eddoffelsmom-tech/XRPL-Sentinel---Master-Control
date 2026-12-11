import type { FeedHealth, FeedStatus } from "./types";

export interface WatchdogThresholds {
  /** No successful fetch for this long = unreachable. */
  unreachableMs: number;
  /** CEX quote value unchanged this long while fetches succeed = frozen. */
  frozenMs: number;
  /** XRPL validated ledger index not advancing this long = ledger stalled. */
  ledgerStallMs: number;
  /** DEX mid unchanged this long while ledgers advance = quiet market (informational). */
  quietMs: number;
}

export const DEFAULT_THRESHOLDS: WatchdogThresholds = {
  unreachableMs: 20_000,
  frozenMs: 90_000,
  ledgerStallMs: 30_000,
  quietMs: 180_000,
};

const age = (now: number, t: number | null) => (t === null ? Infinity : now - t);

/**
 * Distinguish three very different failure modes that all look like "price not moving":
 *   unreachable  — our fetches fail (network / venue down)
 *   frozen       — fetches succeed but the CEX value never changes (stale venue feed)
 *   ledger_stalled — XRPL answers but validated ledgers stopped advancing (network issue,
 *                    NOT a quote problem)  vs  quiet — ledgers advance, book just isn't moving.
 */
export function classifyFeeds(h: FeedHealth, now: number, t: WatchdogThresholds = DEFAULT_THRESHOLDS): { cex: FeedStatus; dex: FeedStatus } {
  const sec = (ms: number) => `${Math.round(ms / 1000)}s`;

  let cex: FeedStatus;
  if (age(now, h.cex.lastOkAt) > t.unreachableMs) {
    cex = { level: "down", code: "unreachable", detail: h.cex.lastError ?? `no CEX quote for ${sec(age(now, h.cex.lastOkAt))}` };
  } else if (age(now, h.cex.lastChangeAt) > t.frozenMs) {
    cex = { level: "warn", code: "frozen", detail: `${h.cex.source ?? "venue"} answers but price unchanged for ${sec(age(now, h.cex.lastChangeAt))}` };
  } else {
    cex = { level: "ok", code: "ok", detail: `via ${h.cex.source ?? "?"}` };
  }

  let dex: FeedStatus;
  if (age(now, h.dex.lastOkAt) > t.unreachableMs) {
    dex = { level: "down", code: "unreachable", detail: h.dex.lastError ?? `no XRPL quote for ${sec(age(now, h.dex.lastOkAt))}` };
  } else if (age(now, h.dex.ledgerAdvancedAt) > t.ledgerStallMs) {
    dex = { level: "warn", code: "ledger_stalled", detail: `XRPL ledger #${h.dex.ledgerIndex} has not advanced for ${sec(age(now, h.dex.ledgerAdvancedAt))} — network issue, quotes not trustworthy` };
  } else if (age(now, h.dex.lastChangeAt) > t.quietMs) {
    dex = { level: "ok", code: "quiet", detail: `ledgers advancing, book unchanged for ${sec(age(now, h.dex.lastChangeAt))} (quiet market)` };
  } else {
    dex = { level: "ok", code: "ok", detail: `ledger #${h.dex.ledgerIndex ?? "?"} via ${h.dex.server ?? "?"}` };
  }
  return { cex, dex };
}

export function organTaskLevel(task: { intervalMs: number; lastBeat: number; restarts: number; state: string }, now: number) {
  const overdue = now - task.lastBeat > Math.max(task.intervalMs * 4, 30_000);
  if (task.state === "stopped") return { level: "down" as const, detail: "stopped" };
  if (overdue) return { level: "warn" as const, detail: `no heartbeat for ${Math.round((now - task.lastBeat) / 1000)}s` };
  if (task.state === "backoff") return { level: "warn" as const, detail: "recovering (backoff)" };
  return { level: "ok" as const, detail: task.restarts ? `${task.restarts} restarts` : "healthy" };
}
