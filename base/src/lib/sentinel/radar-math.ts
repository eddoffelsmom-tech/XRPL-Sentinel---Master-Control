/**
 * Radar math — pure functions, no I/O. Everything here only looks BACKWARD
 * from the index it is given, so callers cannot leak future data into a signal.
 */

/** Log move in basis points between two prices. */
export function bps(from: number, to: number): number {
  if (!(from > 0) || !(to > 0)) return 0;
  return 1e4 * Math.log(to / from);
}

/** Per-step log returns in bps. */
export function returnsBps(series: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < series.length; i++) out.push(bps(series[i - 1], series[i]));
  return out;
}

/** Move over the last `n` steps (null if not enough history). */
export function moveOver(series: readonly number[], n: number): number | null {
  if (n < 1 || series.length <= n) return null;
  return bps(series[series.length - 1 - n], series[series.length - 1]);
}

/**
 * Time-based move over the trailing `windowMs` (robust to irregular sampling).
 * Returns null if history doesn't reach back far enough, or the anchor sample
 * is more than 50% older than the requested window.
 */
export function moveOverTime(ts: readonly number[], vals: readonly number[], windowMs: number): number | null {
  const n = Math.min(ts.length, vals.length);
  if (n < 2) return null;
  const lastT = ts[n - 1];
  const target = lastT - windowMs;
  for (let i = n - 2; i >= 0; i--) {
    if (ts[i] <= target) {
      if (lastT - ts[i] > windowMs * 1.5) return null;
      return bps(vals[i], vals[n - 1]);
    }
  }
  return null;
}

export function pearson(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return 0;
  let ma = 0;
  let mb = 0;
  for (let i = 0; i < n; i++) {
    ma += a[i];
    mb += b[i];
  }
  ma /= n;
  mb /= n;
  let sab = 0;
  let saa = 0;
  let sbb = 0;
  for (let i = 0; i < n; i++) {
    const da = a[i] - ma;
    const db = b[i] - mb;
    sab += da * db;
    saa += da * da;
    sbb += db * db;
  }
  if (saa === 0 || sbb === 0) return 0;
  return sab / Math.sqrt(saa * sbb);
}

/** OLS slope of y on x (0 when x has no variance). */
export function beta(x: readonly number[], y: readonly number[]): number {
  const n = Math.min(x.length, y.length);
  if (n < 3) return 0;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i];
    my += y[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sxx = 0;
  for (let i = 0; i < n; i++) {
    sxy += (x[i] - mx) * (y[i] - my);
    sxx += (x[i] - mx) ** 2;
  }
  return sxx === 0 ? 0 : sxy / sxx;
}

export interface LeadLag {
  /** Positive: `follower` trails `leader` by this many samples. */
  bestLag: number;
  corr: number;
  n: number;
  byLag: { lag: number; corr: number }[];
}

/**
 * Cross-correlation of return series. corr(leader[t], follower[t+lag]).
 * Lag > 0 with a clearly higher correlation than lag 0 means follower lags.
 */
export function leadLag(
  leaderRet: readonly number[],
  followerRet: readonly number[],
  maxLag: number,
): LeadLag {
  const byLag: { lag: number; corr: number }[] = [];
  let best = { lag: 0, corr: -Infinity };
  const len = Math.min(leaderRet.length, followerRet.length);
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    // align tail-to-tail then shift follower by lag
    const a: number[] = [];
    const b: number[] = [];
    for (let t = 0; t < len; t++) {
      const j = t + lag;
      if (j < 0 || j >= len) continue;
      a.push(leaderRet[leaderRet.length - len + t]);
      b.push(followerRet[followerRet.length - len + j]);
    }
    const c = pearson(a, b);
    byLag.push({ lag, corr: c });
    if (c > best.corr) best = { lag, corr: c };
  }
  return { bestLag: best.lag, corr: Number.isFinite(best.corr) ? best.corr : 0, n: len, byLag };
}

/** Wilson score lower bound for a binomial proportion (z=1.64 ≈ 95% one-sided). */
export function wilsonLower(hits: number, n: number, z = 1.64): number {
  if (n <= 0) return 0;
  const p = hits / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return (centre - margin) / denom;
}

/**
 * Unconditional chance the series moves strictly up / down over `h` steps,
 * measured over every trailing window. This is the BASELINE a predictor must beat.
 */
export function unconditionalMoveRates(series: readonly number[], h: number): { up: number; down: number; windows: number } {
  let up = 0;
  let down = 0;
  let w = 0;
  for (let i = h; i < series.length; i++) {
    const m = series[i] - series[i - h];
    w++;
    if (m > 0) up++;
    else if (m < 0) down++;
  }
  return w === 0 ? { up: 0.5, down: 0.5, windows: 0 } : { up: up / w, down: down / w, windows: w };
}

export interface ResolvedPrediction {
  direction: 1 | -1;
  hit: boolean;
  baseline: number; // unconditional prob. of the same-direction move when it was made
}

export type Verdict = "calibrating" | "edge" | "no_edge";

export interface EdgeReport {
  verdict: Verdict;
  n: number;
  hits: number;
  hitRate: number;
  baseline: number;
  wilsonLower: number;
  reason: string;
}

export interface EdgeOptions {
  minN: number;
  margin: number;
}

/**
 * Honest edge gate: only "edge" when the Wilson lower bound of the out-of-sample
 * hit-rate beats BOTH 50% and the mean unconditional baseline by `margin`.
 * Everything else is "stay quiet".
 */
export function edgeReport(preds: readonly ResolvedPrediction[], opts: EdgeOptions): EdgeReport {
  const n = preds.length;
  const hits = preds.filter((p) => p.hit).length;
  const hitRate = n ? hits / n : 0;
  const baseline = n ? preds.reduce((s, p) => s + p.baseline, 0) / n : 0.5;
  const wl = wilsonLower(hits, n);
  if (n < opts.minN) {
    return { verdict: "calibrating", n, hits, hitRate, baseline, wilsonLower: wl, reason: `need ${opts.minN} resolved predictions (have ${n})` };
  }
  const bar = Math.max(0.5, baseline) + opts.margin;
  if (wl > bar) {
    return { verdict: "edge", n, hits, hitRate, baseline, wilsonLower: wl, reason: `lower bound ${(wl * 100).toFixed(1)}% > bar ${(bar * 100).toFixed(1)}%` };
  }
  return { verdict: "no_edge", n, hits, hitRate, baseline, wilsonLower: wl, reason: `lower bound ${(wl * 100).toFixed(1)}% ≤ bar ${(bar * 100).toFixed(1)}% — staying quiet` };
}

export interface GapInput {
  /** Leader's move over the window, bps. */
  leaderMoveBps: number;
  /** Follower's (DEX) move over the same window, bps. */
  dexMoveBps: number;
  /** Expected pass-through (1 for same asset; regression beta for BTC). */
  beta: number;
  minMoveBps: number;
  minGapBps: number;
}

export interface GapSignal {
  direction: 1 | -1;
  gapBps: number;
  expectedDexMoveBps: number;
}

/** DEX hasn't caught up: leader moved ≥ minMove and DEX is ≥ minGap short of the expected move. */
export function gapSignal(i: GapInput): GapSignal | null {
  if (Math.abs(i.leaderMoveBps) < i.minMoveBps) return null;
  const expected = i.beta * i.leaderMoveBps;
  const gap = expected - i.dexMoveBps;
  if (Math.sign(gap) !== Math.sign(i.leaderMoveBps)) return null;
  if (Math.abs(gap) < i.minGapBps) return null;
  return { direction: gap > 0 ? 1 : -1, gapBps: gap, expectedDexMoveBps: expected };
}
