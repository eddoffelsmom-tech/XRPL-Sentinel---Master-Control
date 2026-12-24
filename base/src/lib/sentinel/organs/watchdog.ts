import fs from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { Organ } from "../organ";
import { classifyFeeds, evaluateBackup, evaluateDisk, evaluateLogStall, organTaskLevel, parseBackupMarker } from "../watchdog-logic";
import { pruneOld, upsertHeartbeat } from "../store";
import type { Level, RadarSnapshot, WatchdogSnapshot } from "../types";
import { getLogStats, logger } from "../log";
import { backupDir, dataDir, lastBackupFile, logDir, logFile } from "../paths";
import { describeSecretStore } from "../secrets";

const RANK: Record<Level, number> = { ok: 0, warn: 1, down: 2 };
const worst = (...l: Level[]): Level => l.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok" as Level);
const opsLog = logger("watchdog");

async function existingAncestor(target: string): Promise<string> {
  let current = path.resolve(target);
  for (;;) {
    try {
      await fs.promises.access(current);
      return current;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

/**
 * Watchdog — supervises the supervisors. Reads the radar's feed-health snapshot
 * and every organ's task heartbeats, classifies failure modes (unreachable vs
 * frozen vs ledger-stalled), alerts on TRANSITIONS only, persists heartbeats and
 * prunes old samples. It is read-only: it never restarts funds-moving code.
 */
export class WatchdogOrgan extends Organ {
  readonly id = "watchdog";
  readonly name = "Watchdog";
  readonly description = "Feed liveness, organ heartbeats, DB reachability, retention.";

  private prev = new Map<string, string>();
  private lastPrune = 0;
  private lastFileErrors = 0;
  private bootedAt = Date.now();

  protected async onStart() {
    this.bootedAt = Date.now();
    this.lastFileErrors = getLogStats().fileErrors;
    this.every("log-heartbeat", 30_000, async () => {
      opsLog.info("watchdog log heartbeat");
    });
    this.every("watch", 10_000, () => this.check());
  }

  private async transition(key: string, code: string, level: Level, title: string, body: string) {
    const before = this.prev.get(key);
    this.prev.set(key, code);
    if (before === undefined && level === "ok") return;
    if (before === code) return;
    if (level === "ok") {
      if (before !== undefined) await this.hub.notify({ organ: this.id, kind: "health", severity: "info", title: `Recovered: ${title}`, body });
      return;
    }
    await this.hub.notify({ organ: this.id, kind: "health", severity: level === "down" ? "critical" : "warn", title, body });
  }

  private async check() {
    const now = Date.now();
    let dbLevel: Level = "ok";
    try {
      await db.execute(sql`select 1`);
    } catch {
      dbLevel = "down";
    }

    const radar = this.hub.getState<RadarSnapshot>("radar");
    const empty = { level: "warn" as Level, code: "no_data", detail: "radar has not reported yet" };
    const feeds = radar && now - radar.ts < 30_000 ? classifyFeeds(radar.health, now) : { cex: empty, dex: empty };
    // The simulator can't be unreachable/frozen in a meaningful way; don't page on it.
    const sim = radar?.simulated === true;

    if (!sim) {
      await this.transition("feed:cex", feeds.cex.code, feeds.cex.level, `CEX feed ${feeds.cex.code}`, feeds.cex.detail);
      await this.transition("feed:dex", feeds.dex.code, feeds.dex.level, `XRPL feed ${feeds.dex.code}`, feeds.dex.detail);
    }
    await this.transition("db", dbLevel, dbLevel, "Database unreachable", "Postgres did not answer select 1");

    const organs: WatchdogSnapshot["organs"] = [];
    for (const o of this.hub.organs()) {
      let level: Level = "ok";
      let detail = "healthy";
      let restarts = 0;
      for (const t of o.tasks.values()) {
        const r = organTaskLevel(t, now);
        restarts += t.restarts;
        if (RANK[r.level] > RANK[level]) {
          level = r.level;
          detail = `${t.name}: ${r.detail}${t.lastError ? ` — ${t.lastError}` : ""}`;
        } else if (level === "ok" && restarts) detail = `${restarts} restarts`;
      }
      organs.push({ id: o.id, name: o.name, level, detail, restarts });
      await this.transition(`organ:${o.id}`, level, level, `Organ ${o.name} ${level === "ok" ? "ok" : "degraded"}`, detail);
      if (dbLevel === "ok") {
        await upsertHeartbeat({ organId: o.id, status: level, restarts, lastError: level === "ok" ? null : detail }).catch(() => undefined);
      }
    }

    const disks: WatchdogSnapshot["ops"]["disks"] = [];
    for (const [label, target] of [["data", dataDir()], ["logs", logDir()], ["backups", backupDir()]] as const) {
      try {
        const stats = await fs.promises.statfs(await existingAncestor(target));
        const totalBytes = Number(stats.blocks) * Number(stats.bsize);
        const freeBytes = Number(stats.bavail) * Number(stats.bsize);
        const verdict = evaluateDisk(freeBytes, totalBytes, {
          warnFreePct: 15,
          downFreePct: 5,
          warnFreeBytes: 1024 ** 3,
          downFreeBytes: 256 * 1024 ** 2,
        });
        disks.push({ label, level: verdict.level, freeBytes, totalBytes, freePct: verdict.freePct, detail: verdict.detail });
      } catch {
        opsLog.warn(`disk space check unavailable for ${label}`);
        disks.push({ label, level: "warn", freeBytes: 0, totalBytes: 0, freePct: 0, detail: "disk space check unavailable" });
      }
    }

    let logMtime: number | null = null;
    try {
      logMtime = (await fs.promises.stat(logFile())).mtimeMs;
    } catch {
      // The evaluator applies a startup grace period to a missing log file.
    }
    const logStats = getLogStats();
    const logVerdict = evaluateLogStall({
      nowMs: now,
      mtimeMs: logMtime,
      uptimeS: (now - this.bootedAt) / 1000,
      stallS: 120,
      newFileErrors: Math.max(0, logStats.fileErrors - this.lastFileErrors),
    });
    this.lastFileErrors = logStats.fileErrors;

    let backupRaw: string | null = null;
    try {
      backupRaw = await fs.promises.readFile(lastBackupFile(), "utf8");
    } catch {
      // Missing marker is reported as a backup reminder.
    }
    const backupVerdict = evaluateBackup(parseBackupMarker(backupRaw), now);
    let secrets: WatchdogSnapshot["ops"]["secrets"] = { level: "warn", backend: "unknown", strength: "unknown" };
    try {
      const store = await describeSecretStore();
      secrets = { ...store, level: store.strength === "keyfile" ? "warn" : "ok" };
    } catch {
      opsLog.warn("secret store status unavailable");
    }

    for (const disk of disks) {
      await this.transition(`disk:${disk.label}`, disk.level, disk.level, `Disk ${disk.label} space`, disk.detail);
    }
    await this.transition("log-stall", logVerdict.level, logVerdict.level, "Logging stalled", `${logFile()}: ${logVerdict.detail}`);
    await this.transition("backup", backupVerdict.status, backupVerdict.level, "Backup status", backupVerdict.detail);
    await this.transition("secret-store", secrets.level, secrets.level, "Secret store protection", `${secrets.backend} (${secrets.strength})`);

    if (dbLevel === "ok" && now - this.lastPrune > 3600_000) {
      this.lastPrune = now;
      await pruneOld(3).catch(() => undefined);
    }

    const feedLevel = sim ? "ok" : worst(feeds.cex.level, feeds.dex.level);
    const opsLevels = [...disks.map((disk) => disk.level), logVerdict.level, backupVerdict.level, secrets.level];
    this.hub.setState("watchdog", {
      ts: now,
      overall: worst(feedLevel, dbLevel, ...organs.map((o) => o.level), ...opsLevels),
      feeds,
      organs,
      db: dbLevel,
      ops: {
        disks,
        logs: { level: logVerdict.level, ageS: logVerdict.ageS, detail: logVerdict.detail },
        backup: {
          level: backupVerdict.level,
          status: backupVerdict.status,
          ageDays: backupVerdict.ageDays,
          detail: backupVerdict.detail,
        },
        secrets,
      },
    } satisfies WatchdogSnapshot);
  }
}
