import { sql } from "drizzle-orm";
import { db } from "@/db";
import { Organ } from "../organ";
import { classifyFeeds, organTaskLevel } from "../watchdog-logic";
import { pruneOld, upsertHeartbeat } from "../store";
import type { Level, RadarSnapshot, WatchdogSnapshot } from "../types";

const RANK: Record<Level, number> = { ok: 0, warn: 1, down: 2 };
const worst = (...l: Level[]): Level => l.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), "ok" as Level);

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

  protected async onStart() {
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

    if (dbLevel === "ok" && now - this.lastPrune > 3600_000) {
      this.lastPrune = now;
      await pruneOld(3).catch(() => undefined);
    }

    const feedLevel = sim ? "ok" : worst(feeds.cex.level, feeds.dex.level);
    this.hub.setState("watchdog", {
      ts: now,
      overall: worst(feedLevel, dbLevel, ...organs.map((o) => o.level)),
      feeds,
      organs,
      db: dbLevel,
    } satisfies WatchdogSnapshot);
  }
}
