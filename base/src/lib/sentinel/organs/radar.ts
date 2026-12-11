import { Organ, type Field } from "../organ";
import { CexFeed } from "../feeds/cex";
import { fetchDexQuote } from "../feeds/xrpl";
import { SimFeed } from "../feeds/sim";
import { GlitchFilter } from "../glitch";
import { feedMode, getSetting, type RadarConfig } from "../settings";
import {
  beta,
  bps,
  edgeReport,
  gapSignal,
  leadLag,
  moveOverTime,
  returnsBps,
  unconditionalMoveRates,
  type EdgeReport,
  type ResolvedPrediction,
} from "../radar-math";
import { insertPrediction, insertSample, recentResolved, resolvePrediction } from "../store";
import type { FeedHealth, LagInfo, RadarSignal, RadarSnapshot } from "../types";

interface Latest {
  v: number;
  ts: number;
}
interface Pending {
  id: number;
  dueAt: number;
  entry: number;
  direction: 1 | -1;
  baseline: number;
}

const MAX_SERIES = 600;

const emptyHealth = (mode: "live" | "sim"): FeedHealth => ({
  mode,
  cex: { lastOkAt: null, lastChangeAt: null, lastError: null, source: null, consecutiveErrors: 0 },
  dex: { lastOkAt: null, lastChangeAt: null, ledgerIndex: null, ledgerAdvancedAt: null, lastError: null, server: null, consecutiveErrors: 0 },
  glitchRejected: 0,
});

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

/**
 * Sentinel Radar — cross-market lead-lag.
 *
 * Every tick: sample CEX BTC/XRP + XRPL DEX mid → rolling series → (a) measure
 * how many seconds the DEX trails the CEX (cross-correlation), (b) detect
 * "CEX moved, DEX hasn't yet" gaps, (c) log each gap as a PREDICTION and resolve
 * it only after the horizon has elapsed (walk-forward, no look-ahead), and
 * (d) gate alerts: until the out-of-sample hit-rate beats the unconditional
 * baseline, signals are logged as SHADOW (non-actionable, never pushed).
 */
export class RadarOrgan extends Organ {
  readonly id = "radar";
  readonly name = "Sentinel Radar";
  readonly description = "Cross-market lead-lag: CEX BTC/XRP vs XRPL DEX, with walk-forward self-reporting.";
  readonly configSchema: Field[] = [
    { key: "sampleS", label: "Sample interval (s)", type: "number", default: 3, min: 1, max: 30 },
    { key: "windowS", label: "Move window (s)", type: "number", default: 60, min: 10, max: 600 },
    { key: "cexMoveBps", label: "XRP CEX move trigger (bps)", type: "number", default: 20, min: 1 },
    { key: "btcMoveBps", label: "BTC move trigger (bps)", type: "number", default: 30, min: 1 },
    { key: "gapBps", label: "Min DEX gap (bps)", type: "number", default: 10, min: 1 },
    { key: "cooldownS", label: "Alert cooldown (s)", type: "number", default: 120, min: 10 },
  ];

  private cex = new CexFeed();
  private sim = new SimFeed();
  private mode: "live" | "sim" | null = null;
  private simNow = 0;
  private simTick = 0;
  private glitch: { btc: GlitchFilter; xrp: GlitchFilter; dex: GlitchFilter } | null = null;
  private latest: { btc: Latest | null; xrp: Latest | null; dex: (Latest & { bid: number; ask: number; ledger: number }) | null } = { btc: null, xrp: null, dex: null };
  private series = { t: [] as number[], btc: [] as number[], xrp: [] as number[], dex: [] as number[] };
  private pending: Pending[] = [];
  private resolved: ResolvedPrediction[] = [];
  private lastFire = new Map<string, number>();
  private lastSignal: RadarSignal | null = null;
  private health: FeedHealth = emptyHealth("live");

  protected async onStart() {
    const cfg = await getSetting("radar");
    this.every("sample", () => this.currentIntervalMs(), () => this.tick());
    this.log.info(`radar started (sample ${cfg.sampleS}s)`);
  }

  private currentIntervalMs(): number {
    // sim runs 10x faster than wall clock (virtual clock advances sampleS per tick)
    return this.mode === "sim" ? 300 : 3000;
  }

  private async reset(mode: "live" | "sim", cfg: RadarConfig) {
    this.mode = mode;
    this.simNow = Date.now();
    this.simTick = 0;
    this.sim = new SimFeed();
    this.glitch = { btc: new GlitchFilter(cfg.maxJumpPct), xrp: new GlitchFilter(cfg.maxJumpPct), dex: new GlitchFilter(cfg.maxJumpPct) };
    this.latest = { btc: null, xrp: null, dex: null };
    this.series = { t: [], btc: [], xrp: [], dex: [] };
    this.pending = [];
    this.lastFire.clear();
    this.lastSignal = null;
    this.health = emptyHealth(mode);
    // walk-forward memory is per-mode: simulated results never feed a live verdict
    const rows = await recentResolved(200, mode === "sim");
    this.resolved = rows
      .reverse()
      .map((r) => ({ direction: (r.direction >= 0 ? 1 : -1) as 1 | -1, hit: r.hit === true, baseline: r.uncondBaseline }));
  }

  private edge(cfg: RadarConfig): EdgeReport {
    return edgeReport(this.resolved, { minN: cfg.minResolved, margin: cfg.edgeMargin });
  }

  private async tick() {
    const cfg = await getSetting("radar");
    const mode = await feedMode();
    if (mode !== this.mode || !this.glitch) await this.reset(mode, cfg);
    const glitch = this.glitch!;
    const real = Date.now();
    let now = real;
    const h = this.health;

    if (mode === "sim") {
      this.simNow += cfg.sampleS * 1000;
      now = this.simNow;
      const s = this.sim.step();
      this.ingestCex({ btc: s.btc, xrp: s.xrp, source: "sim" }, now, real, glitch);
      this.ingestDex(s.dex, now, real, glitch);
    } else {
      const [sources, dexCfg] = await Promise.all([getSetting("cex_sources"), getSetting("dex")]);
      const [c, d] = await Promise.allSettled([this.cex.fetch(sources), fetchDexQuote(dexCfg)]);
      if (c.status === "fulfilled") this.ingestCex(c.value, now, real, glitch);
      else {
        h.cex.lastError = String(c.reason instanceof Error ? c.reason.message : c.reason).slice(0, 300);
        h.cex.consecutiveErrors++;
      }
      if (d.status === "fulfilled") this.ingestDex(d.value, now, real, glitch);
      else {
        h.dex.lastError = String(d.reason instanceof Error ? d.reason.message : d.reason).slice(0, 300);
        h.dex.consecutiveErrors++;
      }
    }
    h.glitchRejected = glitch.btc.rejected + glitch.xrp.rejected + glitch.dex.rejected;

    const fresh = (l: Latest | null) => !!l && now - l.ts <= cfg.staleS * 1000;
    const { btc, xrp, dex } = this.latest;
    if (!fresh(btc) || !fresh(xrp) || !fresh(dex)) {
      const last = this.series.t[this.series.t.length - 1];
      if (last !== undefined && now - last > cfg.sampleS * 3000) this.resetSeries();
      this.publish(cfg, now, "stale");
      return;
    }
    const lastT = this.series.t[this.series.t.length - 1];
    if (lastT !== undefined && now - lastT > cfg.sampleS * 3000) this.resetSeries(); // gap: don't bridge it

    const s = this.series;
    s.t.push(now);
    s.btc.push(btc!.v);
    s.xrp.push(xrp!.v);
    s.dex.push(dex!.v);
    if (s.t.length > MAX_SERIES) for (const k of ["t", "btc", "xrp", "dex"] as const) s[k].shift();

    this.simTick++;
    if (mode === "live" || this.simTick % 10 === 0) {
      await insertSample({
        cexBtc: btc!.v,
        cexXrp: xrp!.v,
        dexMid: dex!.v,
        dexBid: dex!.bid,
        dexAsk: dex!.ask,
        ledgerIndex: dex!.ledger,
        cexSource: h.cex.source,
        simulated: mode === "sim",
      });
    }

    await this.resolveDue(now, dex!.v, cfg, mode === "sim");
    await this.detect(now, cfg, mode === "sim");
    this.publish(cfg, now, "live");
  }

  private resetSeries() {
    this.series = { t: [], btc: [], xrp: [], dex: [] };
  }

  private ingestCex(q: { btc: number; xrp: number; source: string }, now: number, real: number, g: NonNullable<RadarOrgan["glitch"]>) {
    const b = g.btc.push(q.btc);
    const x = g.xrp.push(q.xrp);
    const h = this.health.cex;
    h.lastOkAt = real;
    h.source = q.source;
    h.consecutiveErrors = 0;
    h.lastError = null;
    if (b !== null) this.latest.btc = { v: b, ts: now };
    if (x !== null) {
      if (this.latest.xrp === null || x !== this.latest.xrp.v) h.lastChangeAt = real;
      this.latest.xrp = { v: x, ts: now };
    }
    if (h.lastChangeAt === null) h.lastChangeAt = real;
  }

  private ingestDex(q: { bid: number; ask: number; mid: number; ledgerIndex: number; server: string }, now: number, real: number, g: NonNullable<RadarOrgan["glitch"]>) {
    const h = this.health.dex;
    h.lastOkAt = real;
    h.server = q.server;
    h.consecutiveErrors = 0;
    h.lastError = null;
    if (h.ledgerIndex === null || q.ledgerIndex > h.ledgerIndex) h.ledgerAdvancedAt = real;
    h.ledgerIndex = q.ledgerIndex;
    const m = g.dex.push(q.mid);
    if (m === null) return;
    if (this.latest.dex === null || m !== this.latest.dex.v) h.lastChangeAt = real;
    if (h.lastChangeAt === null) h.lastChangeAt = real;
    this.latest.dex = { v: m, ts: now, bid: q.bid, ask: q.ask, ledger: q.ledgerIndex };
  }

  private async resolveDue(now: number, dexMid: number, cfg: RadarConfig, sim: boolean) {
    const keep: Pending[] = [];
    for (const p of this.pending) {
      if (now < p.dueAt) {
        keep.push(p);
        continue;
      }
      // resolved strictly AFTER the horizon, using only the price at/after dueAt
      const move = bps(p.entry, dexMid);
      const hit = p.direction * move > 0;
      this.resolved.push({ direction: p.direction, hit, baseline: p.baseline });
      if (this.resolved.length > 200) this.resolved.shift();
      await resolvePrediction(p.id, move, hit);
    }
    this.pending = keep;
    void cfg;
    void sim;
  }

  private async detect(now: number, cfg: RadarConfig, sim: boolean) {
    const s = this.series;
    const w = cfg.windowS * 1000;
    const mx = moveOverTime(s.t, s.xrp, w);
    const mb = moveOverTime(s.t, s.btc, w);
    const md = moveOverTime(s.t, s.dex, w);
    if (mx === null || mb === null || md === null) return;

    const tail = (a: number[]) => a.slice(-300);
    const rx = returnsBps(tail(s.xrp));
    const rb = returnsBps(tail(s.btc));
    const betaBtc = rx.length >= 30 ? clamp(beta(rb, rx), 0, 3) : 1;

    const h = Math.max(1, Math.round(cfg.horizonS / cfg.sampleS));
    const uncond = unconditionalMoveRates(s.dex.slice(-400), h);

    const candidates: { source: "cex_xrp" | "cex_btc"; move: number; beta: number; min: number }[] = [
      { source: "cex_xrp", move: mx, beta: 1, min: cfg.cexMoveBps },
      { source: "cex_btc", move: mb, beta: betaBtc, min: cfg.btcMoveBps },
    ];
    for (const c of candidates) {
      // ONE shared cooldown: BTC and XRP usually fire on the same event, and two
      // correlated predictions would inflate n and overstate confidence.
      if (now - (this.lastFire.get("any") ?? -Infinity) < cfg.cooldownS * 1000) break;
      const sig = gapSignal({ leaderMoveBps: c.move, dexMoveBps: md, beta: c.beta, minMoveBps: c.min, minGapBps: cfg.gapBps });
      if (!sig) continue;
      this.lastFire.set("any", now);
      const baseline = uncond.windows >= 20 ? (sig.direction > 0 ? uncond.up : uncond.down) : 0.5;
      const edge = this.edge(cfg);
      // simulated data can never be trade-eligible, even if it "has edge"
      const actionable = edge.verdict === "edge" && !sim;
      const dexNow = s.dex[s.dex.length - 1];
      const row = await insertPrediction({
        source: c.source,
        direction: sig.direction,
        triggerMoveBps: c.move,
        gapBps: sig.gapBps,
        horizonS: cfg.horizonS,
        entryDexMid: dexNow,
        uncondBaseline: baseline,
        actionable,
        simulated: sim,
      });
      this.pending.push({ id: row.id, dueAt: now + cfg.horizonS * 1000, entry: dexNow, direction: sig.direction, baseline });
      this.lastSignal = { ts: now, source: c.source, direction: sig.direction, leaderMoveBps: c.move, gapBps: sig.gapBps, actionable };

      const dir = sig.direction > 0 ? "UP" : "DOWN";
      const label = c.source === "cex_xrp" ? "CEX XRP" : "BTC";
      await this.hub.notify({
        organ: this.id,
        kind: "lead_gap",
        severity: actionable ? "warn" : "info",
        actionable,
        title: `${sim ? "[SIM] " : ""}${actionable ? "" : "[shadow] "}${label} ${c.move >= 0 ? "+" : ""}${c.move.toFixed(0)} bps — DEX ${dir} gap ${Math.abs(sig.gapBps).toFixed(0)} bps`,
        body: `${label} moved ${c.move.toFixed(1)} bps in ${cfg.windowS}s; XRPL DEX moved ${md.toFixed(1)} bps (expected ${sig.expectedDexMoveBps.toFixed(1)}). Verdict: ${edge.verdict} — ${edge.reason}.`,
        data: { source: c.source, beta: c.beta, moveBps: c.move, dexMoveBps: md, gapBps: sig.gapBps, edge, simulated: sim },
      });
    }
  }

  private lag(leader: number[], follower: number[], cfg: RadarConfig): LagInfo | null {
    const a = returnsBps(leader.slice(-300));
    const b = returnsBps(follower.slice(-300));
    if (a.length < 40) return null;
    const r = leadLag(a, b, cfg.maxLagSamples);
    return { lagS: r.bestLag * cfg.sampleS, corr: r.corr, n: r.n };
  }

  private publish(cfg: RadarConfig, now: number, status: "live" | "stale") {
    const s = this.series;
    const { btc, xrp, dex } = this.latest;
    const mx = moveOverTime(s.t, s.xrp, cfg.windowS * 1000);
    const mb = moveOverTime(s.t, s.btc, cfg.windowS * 1000);
    const md = moveOverTime(s.t, s.dex, cfg.windowS * 1000);
    const norm = (a: number[]) => {
      const t = a.slice(-120);
      return t.map((v) => bps(t[0], v));
    };
    const snap: RadarSnapshot = {
      ts: Date.now(),
      mode: this.mode ?? "live",
      simulated: this.mode === "sim",
      status: s.t.length < 10 && status === "live" ? "warming" : status,
      prices: {
        btc: btc?.v ?? null,
        xrp: xrp?.v ?? null,
        dex: dex?.v ?? null,
        dexBid: dex?.bid ?? null,
        dexAsk: dex?.ask ?? null,
        dexSpreadBps: dex ? bps(dex.bid, dex.ask) : null,
      },
      moves: mx !== null && mb !== null && md !== null ? { windowS: cfg.windowS, btcBps: mb, xrpBps: mx, dexBps: md } : null,
      leadLag: { xrp: this.lag(s.xrp, s.dex, cfg), btc: this.lag(s.btc, s.dex, cfg) },
      edge: this.edge(cfg),
      pending: this.pending.length,
      lastSignal: this.lastSignal,
      spark: { xrp: norm(s.xrp), dex: norm(s.dex) },
      health: structuredClone(this.health),
    };
    void now;
    this.hub.setState("radar", snap);
  }
}
