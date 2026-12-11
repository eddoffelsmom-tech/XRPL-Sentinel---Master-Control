// Pure maker math. No I/O. Prices are quote-currency (e.g. RLUSD) per XRP.
import { mean, returnsBps, stddev } from "./radar-math";

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export interface QuoteParams {
  baseHalfSpreadBps: number;
  minHalfSpreadBps: number;
  maxHalfSpreadBps: number;
  volWidenK: number;
  skewBpsAtMax: number;
  maxInventoryXrp: number;
}

/** Per-tick realized volatility in bps (stdev of successive returns, via radar-math.returnsBps). */
export function volatilityBps(mids: number[]): number {
  const r = returnsBps(mids);
  return r.length < 2 ? 0 : stddev(r);
}

export function halfSpreadBps(volBps: number, p: QuoteParams): number {
  return clamp(p.baseHalfSpreadBps + p.volWidenK * volBps, p.minHalfSpreadBps, p.maxHalfSpreadBps);
}

/** Long inventory → negative skew (cheaper asks, lower bids) to shed it; short → the reverse. */
export function inventorySkewBps(netXrp: number, p: QuoteParams): number {
  if (p.maxInventoryXrp <= 0) return 0;
  return -clamp(netXrp / p.maxInventoryXrp, -1, 1) * p.skewBpsAtMax;
}

export interface QuoteTargets {
  bid: number | null;
  ask: number | null;
  halfSpreadBps: number;
  skewBps: number;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

export function computeQuotes(
  book: { bid: number; ask: number },
  mid: number,
  volBps: number,
  netXrp: number,
  p: QuoteParams,
): QuoteTargets {
  const h = halfSpreadBps(volBps, p);
  const skew = inventorySkewBps(netXrp, p);
  const center = mid * (1 + skew / 1e4);
  // Passive only: never cross the book.
  let bid: number | null = Math.min(center * (1 - h / 1e4), book.ask * (1 - 0.5e-4));
  let ask: number | null = Math.max(center * (1 + h / 1e4), book.bid * (1 + 0.5e-4));
  if (netXrp >= p.maxInventoryXrp) bid = null; // long limit: stop buying
  if (netXrp <= -p.maxInventoryXrp) ask = null; // short limit: stop selling
  if (bid !== null && ask !== null && bid >= ask) {
    bid = null;
    ask = null;
  }
  return { bid: bid === null ? null : round6(bid), ask: ask === null ? null : round6(ask), halfSpreadBps: h, skewBps: skew };
}

export interface BookHealth {
  ok: boolean;
  reason?: string;
  spreadBps: number | null;
}

export function bookHealth(
  book: { bid: number | null; ask: number | null },
  o: { toxicSpreadBps: number; toxicMoveBps: number; lastMoveBps: number | null },
): BookHealth {
  if (book.bid === null || book.ask === null || !(book.bid > 0) || !(book.ask > 0)) {
    return { ok: false, reason: "book is one-sided or empty", spreadBps: null };
  }
  const mid = (book.bid + book.ask) / 2;
  const spreadBps = ((book.ask - book.bid) / mid) * 1e4;
  if (book.ask <= book.bid) return { ok: false, reason: "crossed/locked book", spreadBps };
  if (spreadBps > o.toxicSpreadBps) return { ok: false, reason: `toxic spread ${spreadBps.toFixed(0)}bps > ${o.toxicSpreadBps}bps`, spreadBps };
  if (o.lastMoveBps !== null && Math.abs(o.lastMoveBps) > o.toxicMoveBps) {
    return { ok: false, reason: `toxic move ${o.lastMoveBps.toFixed(0)}bps in one tick`, spreadBps };
  }
  return { ok: true, spreadBps };
}

/**
 * Conservative paper-fill model: a resting quote fills only when the book trades strictly THROUGH it.
 * Touching our price is assumed to leave us behind the queue (no fill).
 */
export function paperFills(side: "buy" | "sell", price: number, book: { bid: number | null; ask: number | null }): boolean {
  if (side === "buy") return book.ask !== null && book.ask < price;
  return book.bid !== null && book.bid > price;
}

export interface RequoteState {
  price: number;
  placedTs: number;
  expiresTs: number;
}

/** Anti-churn: only re-quote on a meaningful move or expiry, never faster than the minimum interval. */
export function requoteDecision(
  existing: RequoteState | null,
  target: number | null,
  lastPlacedTs: number,
  now: number,
  o: { minIntervalMs: number; thresholdBps: number },
): "place" | "keep" | "cancel" {
  if (target === null) return existing ? "cancel" : "keep";
  if (now - lastPlacedTs < o.minIntervalMs) return "keep";
  if (!existing) return "place";
  const moveBps = (Math.abs(target - existing.price) / existing.price) * 1e4;
  return moveBps >= o.thresholdBps || now >= existing.expiresTs ? "place" : "keep";
}

// ───────────── fills, round trips ─────────────

export interface Fill {
  ts: number;
  side: "buy" | "sell";
  price: number;
  xrp: number;
  feeQuote: number;
}

export interface Trip {
  openTs: number;
  closeTs: number;
  direction: "long" | "short";
  xrp: number;
  entry: number;
  exit: number;
  pnlQuote: number;
}

interface Lot {
  dir: 1 | -1; // +1 long (opened by buy), -1 short (opened by sell)
  qty: number;
  price: number;
  feePerXrp: number;
  ts: number;
}

/** FIFO round-trip matching. Opposite-direction fills close the oldest open lots first. */
export function roundTrips(fills: Fill[]): { trips: Trip[]; realizedQuote: number; openLotXrp: number } {
  const lots: Lot[] = [];
  const trips: Trip[] = [];
  for (const f of fills) {
    const dir: 1 | -1 = f.side === "buy" ? 1 : -1;
    const feePerXrp = f.xrp > 0 ? f.feeQuote / f.xrp : 0;
    let remaining = f.xrp;
    while (remaining > 1e-12 && lots.length && lots[0].dir !== dir) {
      const lot = lots[0];
      const q = Math.min(remaining, lot.qty);
      const buyPx = dir === 1 ? f.price : lot.price;
      const sellPx = dir === 1 ? lot.price : f.price;
      trips.push({
        openTs: lot.ts,
        closeTs: f.ts,
        direction: lot.dir === 1 ? "long" : "short",
        xrp: q,
        entry: lot.price,
        exit: f.price,
        pnlQuote: (sellPx - buyPx) * q - (lot.feePerXrp + feePerXrp) * q,
      });
      lot.qty -= q;
      remaining -= q;
      if (lot.qty <= 1e-12) lots.shift();
    }
    if (remaining > 1e-12) lots.push({ dir, qty: remaining, price: f.price, feePerXrp, ts: f.ts });
  }
  return {
    trips,
    realizedQuote: trips.reduce((s, t) => s + t.pnlQuote, 0),
    openLotXrp: lots.reduce((s, l) => s + l.dir * l.qty, 0),
  };
}

// ───────────── walk-forward vs not quoting ─────────────

export interface DeltaMark {
  ts: number;
  /** maker equity − hold-the-starting-inventory equity, quote currency */
  delta: number;
}

export interface WalkForwardWindow {
  index: number;
  startTs: number;
  endTs: number;
  /** maker advantage over not quoting gained inside this window */
  delta: number;
  /** one-sided lower bound of the mean advantage using ONLY earlier windows (null if too few) */
  priorLowerBound: number | null;
  /** would a "quote only if past evidence is positive" policy have quoted in this window? */
  gated: boolean;
}

export interface WalkForwardResult {
  windows: WalkForwardWindow[];
  n: number;
  meanDelta: number;
  se: number;
  lowerBound: number;
  upperBound: number;
  positiveWindows: number;
  /** Σ window advantage if you always quote (vs 0 for not quoting) */
  alwaysQuote: number;
  /** Σ out-of-sample advantage if quoting were gated on prior-window evidence */
  gatedQuote: number;
  enoughData: boolean;
  /** statistically positive advantage over not quoting (lower bound > 0) */
  beatsHold: boolean;
  /** statistically worse than not quoting (upper bound < 0) */
  worseThanHold: boolean;
}

function meanBounds(xs: number[], z: number) {
  const m = mean(xs);
  const se = xs.length > 1 ? stddev(xs) / Math.sqrt(xs.length) : 0;
  return { m, se, lo: m - z * se, hi: m + z * se };
}

export function walkForward(marks: DeltaMark[], o: { windowMs: number; minWindows: number; z: number }): WalkForwardResult {
  const sorted = [...marks].sort((a, b) => a.ts - b.ts);
  const buckets = new Map<number, DeltaMark[]>();
  if (sorted.length) {
    const t0 = sorted[0].ts;
    for (const m of sorted) {
      const k = Math.floor((m.ts - t0) / o.windowMs);
      (buckets.get(k) ?? buckets.set(k, []).get(k)!).push(m);
    }
  }
  const lastBucket = sorted.length ? Math.max(...buckets.keys()) : -1;
  const windows: WalkForwardWindow[] = [];
  const deltas: number[] = [];
  let prevEnd = 0;
  let gatedQuote = 0;
  for (const k of [...buckets.keys()].sort((a, b) => a - b)) {
    if (k === lastBucket) break; // the in-progress window is never scored
    const ms = buckets.get(k)!;
    const end = ms[ms.length - 1].delta;
    const delta = end - prevEnd;
    prevEnd = end;
    let priorLowerBound: number | null = null;
    let gated = false;
    if (deltas.length >= o.minWindows) {
      priorLowerBound = meanBounds(deltas, o.z).lo;
      gated = priorLowerBound > 0;
    }
    if (gated) gatedQuote += delta;
    deltas.push(delta);
    windows.push({ index: windows.length, startTs: ms[0].ts, endTs: ms[ms.length - 1].ts, delta, priorLowerBound, gated });
  }
  const b = meanBounds(deltas, o.z);
  const enoughData = deltas.length >= o.minWindows;
  return {
    windows,
    n: deltas.length,
    meanDelta: b.m,
    se: b.se,
    lowerBound: b.lo,
    upperBound: b.hi,
    positiveWindows: deltas.filter((d) => d > 0).length,
    alwaysQuote: deltas.reduce((s, d) => s + d, 0),
    gatedQuote,
    enoughData,
    beatsHold: enoughData && b.lo > 0,
    worseThanHold: enoughData && b.hi < 0,
  };
}
