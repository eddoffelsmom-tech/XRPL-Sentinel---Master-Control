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

export interface DiskThresholds {
  warnFreePct: number;
  downFreePct: number;
  warnFreeBytes: number;
  downFreeBytes: number;
}

export interface DiskVerdict {
  level: FeedStatus["level"];
  freePct: number;
  detail: string;
}

export function evaluateDisk(freeBytes: number, totalBytes: number, thresholds: DiskThresholds): DiskVerdict {
  if (!(totalBytes > 0) || !(freeBytes >= 0)) return { level: "warn", freePct: 0, detail: "disk size unavailable" };
  const freePct = (freeBytes / totalBytes) * 100;
  const detail = `${Math.round(freeBytes / 1024 / 1024)} MiB free (${freePct.toFixed(1)}%)`;
  if (freePct < thresholds.downFreePct || freeBytes < thresholds.downFreeBytes) {
    return { level: "down", freePct, detail };
  }
  if (freePct < thresholds.warnFreePct || freeBytes < thresholds.warnFreeBytes) {
    return { level: "warn", freePct, detail };
  }
  return { level: "ok", freePct, detail };
}

export interface LogStallInput {
  nowMs: number;
  mtimeMs: number | null;
  uptimeS: number;
  stallS: number;
  newFileErrors: number;
}

export function evaluateLogStall(input: LogStallInput): { level: FeedStatus["level"]; ageS: number | null; detail: string } {
  if (input.newFileErrors > 0) {
    return { level: "down", ageS: null, detail: `${input.newFileErrors} log write error(s) since last check` };
  }
  if (input.mtimeMs === null) {
    return input.uptimeS < input.stallS
      ? { level: "ok", ageS: null, detail: "log file not created yet (starting up)" }
      : { level: "down", ageS: null, detail: "log file missing" };
  }
  const ageS = Math.max(0, Math.round((input.nowMs - input.mtimeMs) / 1000));
  if (ageS > input.stallS) return { level: "down", ageS, detail: `no log writes for ${ageS}s (limit ${input.stallS}s)` };
  if (ageS > input.stallS * 0.6) return { level: "warn", ageS, detail: `last log write ${ageS}s ago` };
  return { level: "ok", ageS, detail: `last log write ${ageS}s ago` };
}

export interface BackupMarker {
  at: number;
  file: string;
  bytes: number;
}

export function parseBackupMarker(raw: string | null): BackupMarker | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const at = typeof value.at === "string" ? Date.parse(value.at) : typeof value.at === "number" ? value.at : NaN;
    if (!Number.isFinite(at)) return null;
    return {
      at,
      file: typeof value.dir === "string" ? value.dir : typeof value.file === "string" ? value.file : "",
      bytes: typeof value.bytes === "number" ? value.bytes : 0,
    };
  } catch {
    return null;
  }
}

export interface BackupVerdict {
  level: FeedStatus["level"];
  status: "ok" | "due" | "overdue" | "never";
  ageDays: number | null;
  detail: string;
}

export function evaluateBackup(
  marker: BackupMarker | null,
  nowMs: number,
  intervalDays = 7,
  overdueFactor = 2,
): BackupVerdict {
  if (!marker) return { level: "warn", status: "never", ageDays: null, detail: "no backup marker found" };
  const ageDays = (nowMs - marker.at) / 86_400_000;
  if (ageDays >= intervalDays * overdueFactor) {
    return { level: "down", status: "overdue", ageDays, detail: `last backup ${ageDays.toFixed(1)} days ago — overdue` };
  }
  if (ageDays >= intervalDays) {
    return { level: "warn", status: "due", ageDays, detail: `last backup ${ageDays.toFixed(1)} days ago — due` };
  }
  return { level: "ok", status: "ok", ageDays: Math.max(0, ageDays), detail: `last backup ${ageDays.toFixed(1)} days ago` };
}
