/** Structured feature construction shared by radar (at call time) and learner (scoring/training). Pure. */
import { bps, stdev, windowReturnBps, type Pt } from "./radar-math";

export const FEATURE_NAMES = [
  "absGapBps",
  "dirBtcLeadBps",
  "dirCexMomBps",
  "dirDexMomBps",
  "dexSpreadBps",
  "dirDepthImbalance",
  "volBps",
  "hourSin",
  "hourCos",
] as const;
export type FeatureName = (typeof FEATURE_NAMES)[number];
export type FeatureMap = Record<string, number>;

export interface FeatureInput {
  now: number;
  direction: 1 | -1;
  gapBps: number;
  beta: number;
  cex: Pt[];
  dex: Pt[];
  btc: Pt[];
  spreadBps: number;
  bidDepth: number;
  askDepth: number;
  momentumWindowMs?: number;
}

export function buildFeatures(i: FeatureInput): FeatureMap {
  const w = i.momentumWindowMs ?? 30_000;
  const d = i.direction;
  const btcRet = windowReturnBps(i.btc, w) ?? 0;
  const cexRet = windowReturnBps(i.cex, w) ?? 0;
  const dexRet = windowReturnBps(i.dex, w) ?? 0;
  const rets: number[] = [];
  const tail = i.dex.slice(-61);
  for (let k = 1; k < tail.length; k++) rets.push(bps(tail[k - 1].v, tail[k].v));
  const totalDepth = i.bidDepth + i.askDepth;
  const imbalance = totalDepth > 0 ? (i.bidDepth - i.askDepth) / totalDepth : 0;
  const hour = new Date(i.now).getUTCHours() + new Date(i.now).getUTCMinutes() / 60;
  return {
    absGapBps: Math.abs(i.gapBps),
    dirBtcLeadBps: d * btcRet * i.beta,
    dirCexMomBps: d * cexRet,
    dirDexMomBps: d * dexRet,
    dexSpreadBps: i.spreadBps,
    dirDepthImbalance: d * imbalance,
    volBps: stdev(rets),
    hourSin: Math.sin((2 * Math.PI * hour) / 24),
    hourCos: Math.cos((2 * Math.PI * hour) / 24),
  };
}

export function regimeOf(volBps: number): "calm" | "normal" | "volatile" {
  if (volBps < 0.8) return "calm";
  if (volBps > 3) return "volatile";
  return "normal";
}

export function timeBucketOf(ts: number): "asia" | "eu" | "us" {
  const h = new Date(ts).getUTCHours();
  return h < 8 ? "asia" : h < 16 ? "eu" : "us";
}

/** Vector in canonical order; missing/non-finite values become 0 so scoring never throws. */
export function toVector(f: FeatureMap, names: readonly string[] = FEATURE_NAMES): number[] {
  return names.map((n) => (Number.isFinite(f[n]) ? f[n] : 0));
}
