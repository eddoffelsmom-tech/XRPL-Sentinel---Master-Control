import { and, count, eq, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import { sentinelPredictions, sentinelSamples } from "@/db/schema";
import { CexAggregator, type CexQuote } from "../feeds/cex";
import { bookTop, XRP, type BookTop } from "../feeds/xrpl";
import { buildFeatures } from "../features";
import { Organ } from "../organ";
import {
  beta as betaOf,
  bps,
  crossCorrelationLag,
  edgeReport,
  isHit,
  unconditionalBaseline,
  windowReturnBps,
  type Pt,
} from "../radar-math";
import { getSettings } from "../settings";
import type { EdgeReport, RadarSnapshot } from "../types";

export interface PredictionEvent {
  id: number;
  ts: number;
  direction: 1 | -1;
  gapBps: number;
  horizonS: number;
  simulated: boolean;
  features: Record<string, number>;
  cacheAges: { cex: number | null; dex: number | null; btc: number | null };
  venue: {
    cexSource: string | null;
    cexLatencyMs: number | null;
    dexLatencyMs: number | null;
    bidOffers: number;
    askOffers: number;
    bidDepthQuote: number;
    askDepthQuote: number;
  };
  /** Why no alert went out (null when an alert was emitted). */
  blockedReason: "edge_gate" | "cooldown" | "simulated" | null;
}

const MAX_PTS = 1200;
const push = (arr: Pt[], p: Pt) => {
  arr.push(p);
  if (arr.length > MAX_PTS) arr.splice(0, arr.length - MAX_PTS);
};

export class RadarOrgan extends Organ {
  readonly id = "radar";
  readonly name = "Radar";
  readonly description = "CEX→DEX lead/lag radar. Samples prices, logs directional predictions, resolves them strictly after the horizon.";
  readonly requires = ["db"];
  readonly configSchema = [
    { key: "radar.minGapBps", label: "Min gap (bps)", type: "number" as const },
    { key: "radar.horizonS", label: "Horizon (s)", type: "number" as const },
  ];

  private cexAgg = new CexAggregator();
  private cex: Pt[] = [];
  private dex: Pt[] = [];
  private btc: Pt[] = [];
  private retX: number[] = [];
  private retB: number[] = [];
  private retDex: number[] = [];
  private retCex: number[] = [];
  private betaV = 1;
  private lagS: number | null = null;
  private tickN = 0;
  private lastCex: CexQuote | null = null;
  private lastDex: BookTop | null = null;
  private lastPredAt = 0;
  private edge: EdgeReport = edgeReport(0, 0, 0.5, 30);
  private edgeAt = 0;
  private simState = { cex: 0.55, dex: 0.55, btc: 60000 };
  private lastError = "";

  protected onStart() {
    this.publish("starting");
    this.every("tick", () => getSettings().radar.tickS * 1000, () => this.tick());
  }

  private async fetchSim(): Promise<{ cex: CexQuote; dex: BookTop }> {
    const s = this.simState;
    const shock = (Math.random() - 0.5) * 0.0012;
    const prevCex = s.cex;
    s.cex *= 1 + shock;
    s.dex += 0.35 * (prevCex - s.dex) + (Math.random() - 0.5) * 0.0004;
    s.btc *= 1 + (Math.random() - 0.5) * 0.0004;
    const now = Date.now();
    const half = s.dex * 0.0003;
    return {
      cex: { xrp: s.cex, btc: s.btc, source: "simulated", latencyMs: 0, fetchedAt: now },
      dex: {
        bid: s.dex - half,
        ask: s.dex + half,
        mid: s.dex,
        spreadBps: 6,
        crossed: false,
        bidDepthQuote: 5000,
        askDepthQuote: 5000,
        bidOffers: 10,
        askOffers: 10,
        latencyMs: 0,
        fetchedAt: now,
      },
    };
  }

  private async tick() {
    const cfg = getSettings().radar;
    const simulated = cfg.simulate;
    let cex: CexQuote | null = null;
    let dex: BookTop | null = null;

    if (simulated) {
      ({ cex, dex } = await this.fetchSim());
    } else {
      const quote = { currency: cfg.quoteCurrency, issuer: cfg.quoteIssuer };
      const [c, d] = await Promise.allSettled([this.cexAgg.fetch(), bookTop(XRP, quote, { depthBps: 100 })]);
      if (c.status === "fulfilled") cex = c.value;
      if (d.status === "fulfilled" && d.value.mid !== null) dex = d.value;
      if (!cex && !dex) {
        const why = [c, d].map((r) => (r.status === "rejected" ? String(r.reason?.message ?? r.reason) : "")).filter(Boolean).join(" | ");
        this.lastError = why;
        throw new Error(`no data: ${why}`);
      }
    }

    const now = Date.now();
    if (cex) {
      this.lastCex = cex;
      push(this.cex, { t: now, v: cex.xrp });
      if (cex.btc) push(this.btc, { t: now, v: cex.btc });
    }
    if (dex?.mid) {
      this.lastDex = dex;
      push(this.dex, { t: now, v: dex.mid });
    }
    this.updateReturns();

    await db
      .insert(sentinelSamples)
      .values({
        cexMid: cex?.xrp ?? null,
        cexSource: cex?.source ?? null,
        dexMid: dex?.mid ?? null,
        dexBid: dex?.bid ?? null,
        dexAsk: dex?.ask ?? null,
        btcMid: cex?.btc ?? null,
        bidDepthQuote: dex?.bidDepthQuote ?? null,
        askDepthQuote: dex?.askDepthQuote ?? null,
        simulated,
      })
      .catch((e) => this.log.warn("sample insert failed", e));

    await this.resolveDue(now);
    if (now - this.edgeAt > 30_000) await this.refreshEdge(now);
    if (cex && dex?.mid && !dex.crossed) await this.maybePredict(now, cex, dex, simulated);
    this.publish(simulated ? "simulated" : cex && dex ? "ok" : "degraded");
  }

  private updateReturns() {
    const last = (a: Pt[]) => (a.length >= 2 ? bps(a[a.length - 2].v, a[a.length - 1].v) : null);
    const x = last(this.cex);
    const b = last(this.btc);
    const d = last(this.dex);
    if (x !== null && b !== null) {
      this.retX.push(x);
      this.retB.push(b);
    }
    if (x !== null && d !== null) {
      this.retCex.push(x);
      this.retDex.push(d);
    }
    for (const a of [this.retX, this.retB, this.retCex, this.retDex]) if (a.length > 600) a.splice(0, a.length - 600);
    this.tickN++;
    if (this.tickN % 30 === 0) this.betaV = betaOf(this.retB, this.retX);
    if (this.tickN % 20 === 0) {
      const r = crossCorrelationLag(this.retCex, this.retDex, 10);
      this.lagS = r && r.corr > 0.1 ? r.lag * getSettings().radar.tickS : null;
    }
  }

  private async refreshEdge(now: number) {
    const cfg = getSettings().radar;
    const [row] = await db
      .select({
        n: count(),
        hits: sql<number>`count(*) filter (where ${sentinelPredictions.hit})`.mapWith(Number),
      })
      .from(sentinelPredictions)
      .where(and(eq(sentinelPredictions.simulated, false), isNotNull(sentinelPredictions.hit), gte(sentinelPredictions.ts, new Date(now - 7 * 86_400_000))));
    const base = unconditionalBaseline(this.dex, cfg.horizonS * 1000).baseline;
    this.edge = edgeReport(row?.hits ?? 0, row?.n ?? 0, base, cfg.minEdgeN);
    this.edgeAt = now;
  }

  private async resolveDue(now: number) {
    const cfg = getSettings().radar;
    const cur = this.lastDex?.mid;
    if (!cur) return;
    const due = await db
      .select()
      .from(sentinelPredictions)
      .where(and(isNull(sentinelPredictions.resolvedAt), lte(sentinelPredictions.ts, new Date(now - cfg.horizonS * 1000))))
      .limit(200);
    for (const p of due) {
      const age = now - p.ts.getTime();
      // Resolved strictly after the horizon; if we were down for long, the price is no longer "at horizon": expire unlabelled.
      const expired = age > (p.horizonS + 30) * 1000;
      const hit = expired ? null : isHit(p.direction, p.dexMidAtCall, cur);
      await db
        .update(sentinelPredictions)
        .set({ resolvedAt: new Date(now), dexMidAtResolve: expired ? null : cur, hit })
        .where(eq(sentinelPredictions.id, p.id));
      this.hub.bus.publish("prediction_resolved", { id: p.id, hit });
    }
  }

  private async maybePredict(now: number, cex: CexQuote, dex: BookTop, simulated: boolean) {
    const cfg = getSettings().radar;
    if (now - this.lastPredAt < cfg.predictionCooldownS * 1000) return;
    const dexMid = dex.mid!;
    const gapBps = bps(dexMid, cex.xrp);
    if (Math.abs(gapBps) < cfg.minGapBps) return;
    const cexAge = (now - cex.fetchedAt) / 1000;
    const dexAge = (now - dex.fetchedAt) / 1000;
    if (cexAge > 10 || dexAge > 10) return;
    this.lastPredAt = now;

    const direction: 1 | -1 = gapBps > 0 ? 1 : -1;
    const features = buildFeatures({
      now,
      direction,
      gapBps,
      beta: this.betaV,
      cex: this.cex,
      dex: this.dex,
      btc: this.btc,
      spreadBps: dex.spreadBps ?? 0,
      bidDepth: dex.bidDepthQuote,
      askDepth: dex.askDepthQuote,
    });
    const [row] = await db
      .insert(sentinelPredictions)
      .values({
        ts: new Date(now),
        horizonS: cfg.horizonS,
        direction,
        gapBps,
        dexMidAtCall: dexMid,
        features,
        simulated,
      })
      .returning({ id: sentinelPredictions.id });

    let blockedReason: PredictionEvent["blockedReason"] = null;
    if (simulated) blockedReason = "simulated";
    else if (!this.edge.passes) blockedReason = "edge_gate";
    else {
      const alert = await this.hub.notify({
        source: "radar",
        kind: "gap",
        severity: "warn",
        key: "radar:gap",
        cooldownS: cfg.alertCooldownS,
        actionable: true,
        title: `CEX ${gapBps > 0 ? "above" : "below"} DEX by ${Math.abs(gapBps).toFixed(1)} bps`,
        body: `Expect DEX mid to move ${direction > 0 ? "up" : "down"} within ${cfg.horizonS}s. Edge: ${(this.edge.wilsonLow * 100).toFixed(1)}% (Wilson low) vs baseline ${(this.edge.baseline * 100).toFixed(1)}%, n=${this.edge.n}.`,
        meta: { gapBps, direction, predictionId: row.id },
      });
      if (!alert) blockedReason = "cooldown";
    }

    const ev: PredictionEvent = {
      id: row.id,
      ts: now,
      direction,
      gapBps,
      horizonS: cfg.horizonS,
      simulated,
      features,
      cacheAges: { cex: cexAge, dex: dexAge, btc: this.btc.length ? (now - this.btc[this.btc.length - 1].t) / 1000 : null },
      venue: {
        cexSource: cex.source,
        cexLatencyMs: cex.latencyMs,
        dexLatencyMs: dex.latencyMs,
        bidOffers: dex.bidOffers,
        askOffers: dex.askOffers,
        bidDepthQuote: dex.bidDepthQuote,
        askDepthQuote: dex.askDepthQuote,
      },
      blockedReason,
    };
    this.hub.bus.publish("prediction", ev);
  }

  private publish(status: RadarSnapshot["status"]) {
    const now = Date.now();
    const c = this.lastCex;
    const d = this.lastDex;
    const snap: RadarSnapshot = {
      asOf: now,
      status,
      cex: c ? { mid: c.xrp, source: c.source, ageS: (now - c.fetchedAt) / 1000, latencyMs: c.latencyMs } : null,
      dex:
        d && d.mid
          ? {
              mid: d.mid,
              bid: d.bid ?? d.mid,
              ask: d.ask ?? d.mid,
              spreadBps: d.spreadBps ?? 0,
              bidDepthQuote: d.bidDepthQuote,
              askDepthQuote: d.askDepthQuote,
              ageS: (now - d.fetchedAt) / 1000,
            }
          : null,
      gapBps: c && d?.mid ? bps(d.mid, c.xrp) : null,
      btcLeadBps: (windowReturnBps(this.btc, 30_000) ?? 0) * this.betaV,
      lagS: this.lagS,
      edge: this.edge,
      openPredictions: 0,
      breaker: this.cexAgg.status(),
      simulated: getSettings().radar.simulate,
    };
    this.hub.setState("radar", snap);
  }
}
