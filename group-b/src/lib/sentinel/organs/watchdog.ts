// MINIMAL watchdog stand-in: feed classification, organ health, DB reachability, retention pruning.
// Classification order: frozen (radar loop itself stopped publishing) → unreachable (no book data)
// → ledger_stalled (book fetched but ledger index not advancing) → quiet (all fresh, mid flat for a long time) → ok.
import { lt, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  sentinelAlerts,
  sentinelHeartbeats,
  sentinelMakerMarks,
  sentinelPortfolioSnapshots,
  sentinelSamples,
} from "@/db/schema";
import { Organ, type Hub } from "../organ";
import { getSettings, peekSettings } from "../settings";
import type { FeedStatus, RadarSnapshot, WatchdogSnapshot } from "../types";

export class WatchdogOrgan extends Organ {
  readonly id = "watchdog";
  readonly name = "Watchdog (minimal)";
  readonly description = "Feed health classification, organ heartbeats, retention.";
  readonly requires = ["radar"];

  private startedAt = Date.now();
  private lastGoodDexTs = Date.now();
  private lastLedger: number | null = null;
  private lastLedgerChange = Date.now();
  private lastMid: number | null = null;
  private lastMidChange = Date.now();
  private lastPrune: number | null = null;
  private lastBeatWrite = 0;

  constructor(hub: Hub) {
    super(hub);
  }

  protected onStart(): void {
    this.every("tick", () => peekSettings().watchdog.tickS * 1000, () => this.tick());
  }

  private async tick(): Promise<void> {
    const s = await getSettings();
    const w = s.watchdog;
    const now = Date.now();
    const radar = this.hub.getState<RadarSnapshot>("radar");

    if (radar?.dex) {
      this.lastGoodDexTs = radar.dex.ts;
      const li = radar.dex.ledgerIndex;
      if (li !== null && li !== this.lastLedger) {
        this.lastLedger = li;
        this.lastLedgerChange = now;
      }
      const mid = radar.dex.mid;
      if (mid !== null && mid !== this.lastMid) {
        this.lastMid = mid;
        this.lastMidChange = now;
      }
    }

    const radarAgeS = radar ? (now - radar.ts) / 1000 : null;
    const ledgerAgeS = this.lastLedger !== null ? (now - this.lastLedgerChange) / 1000 : null;
    const midUnchangedS = this.lastMid !== null ? (now - this.lastMidChange) / 1000 : null;

    let status: FeedStatus = "ok";
    let detail = "feed healthy";
    if (!radar ? now - this.startedAt > w.feedStaleS * 1000 : (radarAgeS as number) > w.feedStaleS) {
      status = "frozen";
      detail = "radar organ stopped publishing";
    } else if (!radar || now - this.lastGoodDexTs > w.feedStaleS * 1000) {
      status = "unreachable";
      detail = radar?.errors.join(" | ") || "no book data";
    } else if (ledgerAgeS !== null && ledgerAgeS > w.ledgerStallS) {
      status = "ledger_stalled";
      detail = `ledger index unchanged for ${Math.round(ledgerAgeS)}s`;
    } else if (midUnchangedS !== null && midUnchangedS > w.quietAfterS) {
      status = "quiet";
      detail = `mid unchanged for ${Math.round(midUnchangedS)}s (ledger advancing)`;
    }
    if (!radar && status === "ok") {
      status = "unreachable";
      detail = "no radar snapshot yet";
    }

    let dbOk = true;
    try {
      await db.execute(sql`select 1`);
    } catch {
      dbOk = false;
    }

    const organs = this.hub.organs().map((o) => {
      const age = o.lastBeat ? (now - o.lastBeat) / 1000 : null;
      return {
        id: o.id,
        running: o.running,
        restarts: o.restarts,
        lastBeatAgeS: age,
        lastError: o.lastError,
        stale: o.running && (age === null ? now - this.startedAt > 120_000 : age > 180),
      };
    });

    const snap: WatchdogSnapshot = {
      ts: now,
      feed: { status, detail, radarAgeS, ledgerAgeS, midUnchangedS },
      db: { ok: dbOk },
      organs,
      lastPruneTs: this.lastPrune,
    };
    this.hub.setState("watchdog", snap);

    if (dbOk && now - this.lastBeatWrite > 60_000) {
      this.lastBeatWrite = now;
      await db
        .insert(sentinelHeartbeats)
        .values(
          this.hub.organs().map((o) => ({
            organ: o.id,
            status: o.running ? (o.lastError ? "degraded" : "ok") : "stopped",
            restarts: o.restarts,
            lastError: o.lastError,
          })),
        )
        .catch(() => undefined);
    }

    if (dbOk && (this.lastPrune === null || now - this.lastPrune > 3600_000)) {
      this.lastPrune = now;
      const cutoff = new Date(now - w.retentionDays * 86400_000);
      await Promise.allSettled([
        db.delete(sentinelSamples).where(lt(sentinelSamples.ts, cutoff)),
        db.delete(sentinelAlerts).where(lt(sentinelAlerts.ts, cutoff)),
        db.delete(sentinelHeartbeats).where(lt(sentinelHeartbeats.ts, new Date(now - 7 * 86400_000))),
        db.delete(sentinelPortfolioSnapshots).where(lt(sentinelPortfolioSnapshots.ts, cutoff)),
        db.delete(sentinelMakerMarks).where(lt(sentinelMakerMarks.ts, cutoff)),
        // sentinel_trade_log is append-only and never pruned.
      ]);
    }
  }
}
