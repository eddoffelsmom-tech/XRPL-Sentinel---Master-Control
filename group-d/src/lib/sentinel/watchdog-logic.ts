/**
 * Pure watchdog decisions (no I/O, no clocks, no globals) — test-vector friendly.
 */

export type Level = "ok" | "warn" | "crit";

const RANK: Record<Level, number> = { ok: 0, warn: 1, crit: 2 };
export const worst = (levels: Level[]): Level =>
  levels.reduce<Level>((a, b) => (RANK[b] > RANK[a] ? b : a), "ok");

// ── disk ────────────────────────────────────────────────────────────────────
export interface DiskThresholds {
  warnFreePct: number;
  critFreePct: number;
  warnFreeBytes: number;
  critFreeBytes: number;
}
export interface DiskVerdict {
  level: Level;
  freePct: number;
  detail: string;
}

export function fmtBytes(n: number): string {
  if (!Number.isFinite(n) || n < 0) return "n/a";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

export function evaluateDisk(freeBytes: number, totalBytes: number, t: DiskThresholds): DiskVerdict {
  if (!(totalBytes > 0) || !(freeBytes >= 0)) {
    return { level: "warn", freePct: 0, detail: "disk size unavailable" };
  }
  const freePct = (freeBytes / totalBytes) * 100;
  const detail = `${fmtBytes(freeBytes)} free of ${fmtBytes(totalBytes)} (${freePct.toFixed(1)}%)`;
  // Either an absolute or a relative floor trips the level: a 20 TB disk at 3 %
  // is fine, a 20 GB disk at 400 MB is not.
  if (freePct < t.critFreePct || freeBytes < t.critFreeBytes) return { level: "crit", freePct, detail };
  if (freePct < t.warnFreePct || freeBytes < t.warnFreeBytes) return { level: "warn", freePct, detail };
  return { level: "ok", freePct, detail };
}

// ── log stall ───────────────────────────────────────────────────────────────
export interface LogStallInput {
  nowMs: number;
  /** mtime of the active log file, null if it does not exist. */
  mtimeMs: number | null;
  /** Seconds the process has been up (grace period after boot). */
  uptimeS: number;
  stallS: number;
  /** File write errors observed since the previous check. */
  newFileErrors: number;
}
export interface LogVerdict {
  level: Level;
  ageS: number | null;
  detail: string;
}

/**
 * The watchdog writes a heartbeat line on a fixed cadence, so a log file whose
 * mtime stops advancing means logging itself is broken (disk full, permissions,
 * deleted directory, wedged fd) — exactly when you need it most.
 */
export function evaluateLogStall(i: LogStallInput): LogVerdict {
  if (i.newFileErrors > 0) {
    return { level: "crit", ageS: null, detail: `${i.newFileErrors} log write error(s) since last check` };
  }
  if (i.mtimeMs === null) {
    return i.uptimeS < i.stallS
      ? { level: "ok", ageS: null, detail: "log file not created yet (starting up)" }
      : { level: "crit", ageS: null, detail: "log file missing" };
  }
  const ageS = Math.max(0, Math.round((i.nowMs - i.mtimeMs) / 1000));
  if (ageS > i.stallS) return { level: "crit", ageS, detail: `no log writes for ${ageS}s (limit ${i.stallS}s)` };
  if (ageS > i.stallS * 0.6) return { level: "warn", ageS, detail: `last log write ${ageS}s ago` };
  return { level: "ok", ageS, detail: `last log write ${ageS}s ago` };
}

// ── backup reminder ─────────────────────────────────────────────────────────
export interface BackupMarker {
  at: number; // epoch ms
  file: string;
  bytes: number;
}

export function parseBackupMarker(raw: string | null): BackupMarker | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Record<string, unknown>;
    const at = typeof j.at === "string" ? Date.parse(j.at) : typeof j.at === "number" ? j.at : NaN;
    if (!Number.isFinite(at)) return null;
    return {
      at,
      file: typeof j.dir === "string" ? j.dir : typeof j.file === "string" ? j.file : "",
      bytes: typeof j.bytes === "number" ? j.bytes : 0,
    };
  } catch {
    return null;
  }
}

export interface BackupVerdict {
  level: Level;
  status: "ok" | "due" | "overdue" | "never";
  ageDays: number | null;
  nextDueAt: number | null;
  detail: string;
}

export function evaluateBackup(
  marker: BackupMarker | null,
  nowMs: number,
  intervalDays: number,
  overdueFactor: number,
): BackupVerdict {
  const DAY = 86_400_000;
  if (!marker) {
    return {
      level: "warn",
      status: "never",
      ageDays: null,
      nextDueAt: null,
      detail: "no backup recorded — run `node scripts/backup.mjs`",
    };
  }
  const ageDays = (nowMs - marker.at) / DAY;
  const nextDueAt = marker.at + intervalDays * DAY;
  if (ageDays < 0) {
    return { level: "ok", status: "ok", ageDays: 0, nextDueAt, detail: "last backup timestamp is in the future (clock skew?)" };
  }
  if (ageDays >= intervalDays * overdueFactor) {
    return { level: "crit", status: "overdue", ageDays, nextDueAt, detail: `last backup ${ageDays.toFixed(1)} days ago — overdue` };
  }
  if (ageDays >= intervalDays) {
    return { level: "warn", status: "due", ageDays, nextDueAt, detail: `last backup ${ageDays.toFixed(1)} days ago — due` };
  }
  return { level: "ok", status: "ok", ageDays, nextDueAt, detail: `last backup ${ageDays.toFixed(1)} days ago` };
}

// ── organs ──────────────────────────────────────────────────────────────────
export function evaluateOrgan(
  o: { state: string; lastBeat: number | null },
  nowMs: number,
  staleS: number,
): { level: Level; ageS: number | null; detail: string } {
  if (o.state === "stopped") return { level: "crit", ageS: null, detail: "stopped" };
  if (o.lastBeat === null) return { level: "ok", ageS: null, detail: "starting" };
  const ageS = Math.round((nowMs - o.lastBeat) / 1000);
  if (ageS > staleS) return { level: "crit", ageS, detail: `no heartbeat for ${ageS}s` };
  if (o.state === "degraded") return { level: "warn", ageS, detail: "retrying after errors" };
  return { level: "ok", ageS, detail: "running" };
}
