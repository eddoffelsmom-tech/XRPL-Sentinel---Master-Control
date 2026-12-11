/** Pure, I/O-free radar maths. Test-vector friendly; safe to port 1:1 to other runtimes. */
import type { EdgeReport } from "./types";

export interface Pt {
  t: number; // ms
  v: number;
}

export function bps(from: number, to: number): number {
  if (!(from > 0) || !Number.isFinite(to)) return 0;
  return (to / from - 1) * 1e4;
}

export function mean(xs: number[]): number {
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0;
}

export function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

export function median(xs: number[]): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

/** Wilson score interval for a binomial proportion. */
export function wilson(hits: number, n: number, z = 1.96): { low: number; high: number } {
  if (n <= 0) return { low: 0, high: 1 };
  const p = hits / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const centre = p + z2 / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  return { low: Math.max(0, (centre - margin) / denom), high: Math.min(1, (centre + margin) / denom) };
}

/**
 * Stay-quiet gate. Passes only when the Wilson *lower* bound of the hit rate beats the
 * unconditional baseline (what a naive constant-direction bet would score) and n is sufficient.
 */
export function edgeReport(hits: number, n: number, baseline: number, minN: number): EdgeReport {
  const { low, high } = wilson(hits, n);
  const rate = n > 0 ? hits / n : 0;
  const edge = low - baseline;
  let reason = "edge confirmed";
  let passes = true;
  if (n < minN) {
    passes = false;
    reason = `need n≥${minN} (have ${n})`;
  } else if (edge <= 0) {
    passes = false;
    reason = `Wilson low ${(low * 100).toFixed(1)}% ≤ baseline ${(baseline * 100).toFixed(1)}%`;
  }
  return { n, hits, rate, baseline, wilsonLow: low, wilsonHigh: high, edge, minN, passes, reason };
}

/** Value of the series at or before `t` (series sorted ascending). */
export function valueAtOrBefore(series: Pt[], t: number): Pt | null {
  let lo = 0;
  let hi = series.length - 1;
  let ans: Pt | null = null;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (series[m].t <= t) {
      ans = series[m];
      lo = m + 1;
    } else hi = m - 1;
  }
  return ans;
}

/** Return in bps over the last `windowMs`, or null when the series does not span the window. */
export function windowReturnBps(series: Pt[], windowMs: number): number | null {
  if (series.length < 2) return null;
  const last = series[series.length - 1];
  const start = valueAtOrBefore(series, last.t - windowMs);
  if (!start) return null;
  return bps(start.v, last.v);
}

/**
 * Unconditional directional baseline: over every pair (i, first j with t_j - t_i ≥ horizon),
 * how often does the series go up / down / flat. A constant-direction bet scores max(pUp, pDown).
 */
export function unconditionalBaseline(series: Pt[], horizonMs: number): { pUp: number; pDown: number; pFlat: number; n: number; baseline: number } {
  let up = 0;
  let down = 0;
  let flat = 0;
  let j = 0;
  for (let i = 0; i < series.length; i++) {
    if (j < i) j = i;
    while (j < series.length && series[j].t - series[i].t < horizonMs) j++;
    if (j >= series.length) break;
    const d = series[j].v - series[i].v;
    if (d > 0) up++;
    else if (d < 0) down++;
    else flat++;
  }
  const n = up + down + flat;
  if (n < 50) return { pUp: 0.5, pDown: 0.5, pFlat: 0, n, baseline: 0.5 };
  return { pUp: up / n, pDown: down / n, pFlat: flat / n, n, baseline: Math.max(up, down) / n };
}

/** OLS slope of follower returns on leader returns (beta), clamped to a sane range. */
export function beta(leader: number[], follower: number[]): number {
  const n = Math.min(leader.length, follower.length);
  if (n < 10) return 1;
  const a = leader.slice(-n);
  const b = follower.slice(-n);
  const ma = mean(a);
  const mb = mean(b);
  let cov = 0;
  let varA = 0;
  for (let i = 0; i < n; i++) {
    cov += (a[i] - ma) * (b[i] - mb);
    varA += (a[i] - ma) ** 2;
  }
  if (varA === 0) return 1;
  return Math.max(0, Math.min(3, cov / varA));
}

/** Cross-correlation: lag (in samples ≥0) at which `lead` best predicts `follow`. */
export function crossCorrelationLag(lead: number[], follow: number[], maxLag: number): { lag: number; corr: number } | null {
  const n = Math.min(lead.length, follow.length);
  if (n < maxLag + 20) return null;
  const a = lead.slice(-n);
  const b = follow.slice(-n);
  let best = { lag: 0, corr: -Infinity };
  for (let lag = 0; lag <= maxLag; lag++) {
    const x = a.slice(0, n - lag);
    const y = b.slice(lag);
    const mx = mean(x);
    const my = mean(y);
    let sxy = 0;
    let sxx = 0;
    let syy = 0;
    for (let i = 0; i < x.length; i++) {
      sxy += (x[i] - mx) * (y[i] - my);
      sxx += (x[i] - mx) ** 2;
      syy += (y[i] - my) ** 2;
    }
    const c = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;
    if (c > best.corr) best = { lag, corr: c };
  }
  return best.corr === -Infinity ? null : best;
}

/** Direction-only outcome after the horizon. Flat counts as a miss. */
export function isHit(direction: number, midAtCall: number, midAtResolve: number): boolean {
  const d = Math.sign(midAtResolve - midAtCall);
  return d !== 0 && d === Math.sign(direction);
}
