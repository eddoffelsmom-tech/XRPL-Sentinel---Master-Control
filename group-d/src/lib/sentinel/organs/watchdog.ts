import fs from "node:fs";
import path from "node:path";
import { lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { sentinelAlerts, sentinelHeartbeats } from "@/db/schema";
import { GlitchFilter } from "../glitch";
import { getLogStats } from "../logger";
import { Organ } from "../organ";
import { backupDir, dataDir, lastBackupFile, logDir, logFile } from "../paths";
import { describeSecretStore } from "../secrets";
import { getSettings } from "../settings";
import {
  evaluateBackup,
  evaluateDisk,
  evaluateLogStall,
  evaluateOrgan,
  parseBackupMarker,
  worst,
  type BackupVerdict,
  type Level,
} from "../watchdog-logic";

export interface WatchdogSnapshot {
  at: number;
  overall: Level;
  issues: string[];
  db: { level: Level; latencyMs: number | null; detail: string };
  organs: Array<{ id: string; name: string; level: Level; ageS: number | null; detail: string; restarts: number; lastError: string | null }>;
  disks: Array<{ label: string; path: string; level: Level; freeBytes: number; totalBytes: number; freePct: number; detail: string }>;
  logs: { level: Level; path: string; ageS: number | null; detail: string };
  backup: BackupVerdict & { lastAt: number | null; lastFile: string | null; lastBytes: number | null; dir: string };
  secrets: { backend: string; strength: string; level: Level };
}

/** Walk up to the nearest existing directory so statfs works before dirs are created. */
async function existingAncestor(p: string): Promise<string> {
  let cur = path.resolve(p);
  for (;;) {
    try {
      await fs.promises.access(cur);
      return cur;
    } catch {
      const up = path.dirname(cur);
      if (up === cur) return cur;
      cur = up;
    }
  }
}

export class Watchdog extends Organ {
  readonly id = "watchdog";
  readonly name = "Watchdog";
  readonly description = "DB reachability, organ heartbeats, disk space, log stalls, backup reminder, retention";

  private glitch = new GlitchFilter(2);
  private active = new Set<string>();
  private lastFileErrors = 0;
  private bootedAt = Date.now();

  protected async onStart() {
    const s = await getSettings();
    this.bootedAt = Date.now();
    this.lastFileErrors = getLogStats().fileErrors;
    this.every("heartbeat-log", () => s.logs.heartbeatS * 1000, async () => {
      // Deliberate periodic log line: its absence is how a log stall is detected.
      this.log.info("watchdog heartbeat", { overall: this.hub.getState<WatchdogSnapshot>("watchdog")?.overall ?? "starting" });
    });
    this.every("health", () => s.watchdog.tickS * 1000, () => this.tick());
    this.every("housekeeping", 15 * 60_000, () => this.housekeeping());
  }

  async check(): Promise<WatchdogSnapshot> {
    const s = await getSettings();
    const now = Date.now();

    // DB
    let dbv: WatchdogSnapshot["db"];
    const t0 = performance.now();
    try {
      await db.execute(sql`select 1`);
      const ms = Math.round(performance.now() - t0);
      dbv = { level: ms > 2000 ? "warn" : "ok", latencyMs: ms, detail: ms > 2000 ? `slow (${ms} ms)` : `${ms} ms` };
    } catch (e) {
      dbv = { level: "crit", latencyMs: null, detail: `unreachable: ${e instanceof Error ? e.message : String(e)}`.slice(0, 160) };
    }

    // Organs (excluding ourselves — we are demonstrably running)
    const organs = this.hub.organs().map((o) => {
      const v = o.id === this.id ? { level: "ok" as Level, ageS: 0, detail: "running" } : evaluateOrgan(o, now, s.watchdog.organStaleS);
      return { id: o.id, name: o.name, ...v, restarts: o.restarts, lastError: o.lastError };
    });

    // Disks
    const targets: Array<[string, string]> = [
      ["data", dataDir()],
      ["logs", logDir()],
      ["backups", backupDir()],
    ];
    const disks: WatchdogSnapshot["disks"] = [];
    for (const [label, p] of targets) {
      try {
        const st = await fs.promises.statfs(await existingAncestor(p));
        const total = Number(st.blocks) * Number(st.bsize);
        const free = Number(st.bavail) * Number(st.bsize);
        const v = evaluateDisk(free, total, s.disk);
        disks.push({ label, path: p, level: v.level, freeBytes: free, totalBytes: total, freePct: v.freePct, detail: v.detail });
      } catch (e) {
        disks.push({ label, path: p, level: "warn", freeBytes: 0, totalBytes: 0, freePct: 0, detail: `statfs failed: ${e instanceof Error ? e.message : String(e)}`.slice(0, 120) });
      }
    }

    // Log stall
    let mtimeMs: number | null = null;
    try {
      mtimeMs = (await fs.promises.stat(logFile())).mtimeMs;
    } catch {
      /* missing */
    }
    const fe = getLogStats().fileErrors;
    const lv = evaluateLogStall({
      nowMs: now,
      mtimeMs,
      uptimeS: (now - this.bootedAt) / 1000,
      stallS: s.logs.stallS,
      newFileErrors: Math.max(0, fe - this.lastFileErrors),
    });
    this.lastFileErrors = fe;

    // Backup reminder (file-backed marker written by scripts/backup.mjs)
    let raw: string | null = null;
    try {
      raw = await fs.promises.readFile(lastBackupFile(), "utf8");
    } catch {
      /* none */
    }
    const marker = parseBackupMarker(raw);
    let bv = evaluateBackup(marker, now, s.backup.intervalDays, s.backup.overdueFactor);
    if (marker?.file) {
      const exists = await fs.promises.access(marker.file).then(() => true, () => false);
      if (!exists) {
        bv = { ...bv, level: worst([bv.level, "warn"]), detail: `${bv.detail}; backup folder no longer on disk` };
      }
    }

    // Secrets backend
    let sec: WatchdogSnapshot["secrets"] = { backend: "unknown", strength: "unknown", level: "warn" };
    try {
      const d = await describeSecretStore();
      sec = { ...d, level: d.strength === "keyfile" ? "warn" : "ok" };
    } catch {
      /* keep unknown */
    }

    const snap: WatchdogSnapshot = {
      at: now,
      overall: "ok",
      issues: [],
      db: dbv,
      organs,
      disks,
      logs: { level: lv.level, path: logFile(), ageS: lv.ageS, detail: lv.detail },
      backup: {
        ...bv,
        lastAt: marker?.at ?? null,
        lastFile: marker?.file ?? null,
        lastBytes: marker?.bytes ?? null,
        dir: backupDir(),
      },
      secrets: sec,
    };
    const rows: Array<[string, Level, string]> = [
      ["database", dbv.level, dbv.detail],
      ...organs.map((o): [string, Level, string] => [`organ ${o.id}`, o.level, o.detail]),
      ...disks.map((d): [string, Level, string] => [`disk ${d.label}`, d.level, d.detail]),
      ["logs", lv.level, lv.detail],
      ["backup", bv.level, bv.detail],
    ];
    // The keyfile warning is informational in the UI; it does not degrade overall health.
    snap.overall = worst(rows.map((r) => r[1]));
    snap.issues = rows.filter((r) => r[1] !== "ok").map((r) => `${r[0]}: ${r[2]}`);
    return snap;
  }

  private async report(key: string, level: Level, title: string, detail: string, opts: { confirm: boolean; cooldownS: number }) {
    const bad = level !== "ok";
    const confirmed = opts.confirm ? this.glitch.observe(key, bad) : bad;
    if (confirmed) {
      this.active.add(key);
      await this.hub.notify({
        source: this.id,
        severity: level === "crit" ? "crit" : "warn",
        key: `watchdog:${key}:${level}`,
        title,
        body: detail,
        cooldownS: opts.cooldownS,
      });
    } else if (!bad && this.active.delete(key)) {
      await this.hub.notify({ source: this.id, severity: "info", key: `watchdog:${key}:recovered`, title: `${title} — recovered`, body: detail, cooldownS: 0 });
    }
  }

  private async tick() {
    const s = await getSettings();
    const snap = await this.check();
    this.hub.setState("watchdog", snap);

    await this.report("db", snap.db.level, "Database check failed", snap.db.detail, { confirm: true, cooldownS: 900 });
    for (const o of snap.organs) await this.report(`organ:${o.id}`, o.level, `Organ ${o.name} unhealthy`, o.detail, { confirm: true, cooldownS: 900 });
    for (const d of snap.disks) {
      await this.report(`disk:${d.label}`, d.level, `Low disk space (${d.label})`, `${d.path}: ${d.detail}`, { confirm: true, cooldownS: d.level === "crit" ? 1800 : 6 * 3600 });
    }
    await this.report("logs", snap.logs.level, "Logging stalled", `${snap.logs.path}: ${snap.logs.detail}`, { confirm: true, cooldownS: 1800 });
    await this.report("backup", snap.backup.level, snap.backup.status === "never" ? "No backup has been taken" : "Backup due", snap.backup.detail, {
      confirm: false,
      cooldownS: s.backup.notifyCooldownH * 3600,
    });

    // Persist heartbeats (best effort; DB being down is already reported above).
    if (snap.db.level !== "crit") {
      const nowD = new Date();
      for (const o of this.hub.organs()) {
        await db
          .insert(sentinelHeartbeats)
          .values({ organId: o.id, state: o.state, lastBeat: o.lastBeat ? new Date(o.lastBeat) : nowD, detail: o.lastError ?? "" })
          .onConflictDoUpdate({
            target: sentinelHeartbeats.organId,
            set: { state: o.state, lastBeat: o.lastBeat ? new Date(o.lastBeat) : nowD, detail: o.lastError ?? "" },
          });
      }
    }
  }

  private async housekeeping() {
    const s = await getSettings();
    const day = 86_400_000;
    await db.delete(sentinelAlerts).where(lt(sentinelAlerts.ts, new Date(Date.now() - s.retention.alertsDays * day)));
    await db.delete(sentinelHeartbeats).where(lt(sentinelHeartbeats.lastBeat, new Date(Date.now() - s.retention.heartbeatsDays * day)));
    // sentinel_trade_log is append-only and is the tax record: it is never pruned.
  }
}
