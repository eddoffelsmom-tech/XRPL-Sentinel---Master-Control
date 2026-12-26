import type { ScannerSnapshot } from "./types";

export interface ScoreInput {
  hasBook: boolean;
  spreadBps: number | null;
  depthXrp: number | null;
  amm: { exists: boolean; tvlXrp: number | null; devBps: number | null } | null;
  ageS: number | null;
  verification: { allowlisted: boolean; domain: boolean; frozen: boolean };
}

export interface ScoreRefs {
  depthRefXrp: number;
  ammRefXrp: number;
  recencyTauS: number;
}

export const DEFAULT_REFS: ScoreRefs = { depthRefXrp: 20_000, ammRefXrp: 200_000, recencyTauS: 300 };
export const WEIGHTS = { spread: 0.3, depth: 0.3, amm: 0.15, recency: 0.1, verify: 0.15 } as const;

const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
const logScale = (value: number, ref: number) => clamp01(Math.log10(1 + Math.max(0, value)) / Math.log10(1 + ref));

export interface Components {
  spread: number;
  depth: number;
  amm: number;
  recency: number;
  verify: number;
}

export function scannerBps(from: number, to: number): number {
  if (!(from > 0) || !Number.isFinite(to)) return 0;
  return (to / from - 1) * 10_000;
}

export function median(values: number[]): number {
  if (!values.length) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function scoreCandidate(i: ScoreInput, refs: ScoreRefs = DEFAULT_REFS): { score: number; components: Components } {
  const spread = i.hasBook && i.spreadBps !== null ? 1 / (1 + i.spreadBps / 25) : 0;
  const depth = i.hasBook && i.depthXrp !== null ? logScale(i.depthXrp, refs.depthRefXrp) : 0;
  let amm = 0.2;
  if (i.amm?.exists) {
    const tvl = i.amm.tvlXrp !== null ? logScale(i.amm.tvlXrp, refs.ammRefXrp) : 0;
    const dev = i.amm.devBps !== null ? 1 / (1 + Math.abs(i.amm.devBps) / 50) : 0.5;
    amm = 0.7 * tvl + 0.3 * dev;
  }
  const recency = i.ageS === null ? 0 : Math.exp(-Math.max(0, i.ageS) / refs.recencyTauS);
  const verify = i.verification.frozen ? 0 : (i.verification.allowlisted ? 0.6 : 0) + (i.verification.domain ? 0.4 : 0);

  let score =
    WEIGHTS.spread * spread + WEIGHTS.depth * depth + WEIGHTS.amm * amm + WEIGHTS.recency * recency + WEIGHTS.verify * verify;
  if (i.verification.frozen) score *= 0.1;
  return { score: Math.round(score * 10_000) / 10_000, components: { spread, depth, amm, recency, verify } };
}

export type SpreadFlag = "blowout" | "tightening" | null;

export interface FlagCfg {
  blowoutMult: number;
  blowoutMinAddBps: number;
  tightenMult: number;
  minHistory?: number;
}

export function detectSpreadFlag(
  prior: number[],
  recent: number[],
  depth: { now: number | null; priorMedian: number | null },
  cfg: FlagCfg,
): SpreadFlag {
  const minHistory = cfg.minHistory ?? 8;
  if (prior.length < minHistory || recent.length < 2) return null;
  const typicalSpread = median(prior);
  if (!(typicalSpread > 0)) return null;
  const blowoutThreshold = Math.max(typicalSpread * cfg.blowoutMult, typicalSpread + cfg.blowoutMinAddBps);
  if (recent.every((spread) => spread >= blowoutThreshold)) return "blowout";
  const tighteningThreshold = typicalSpread * cfg.tightenMult;
  const depthIntact =
    depth.now !== null && depth.priorMedian !== null && depth.priorMedian > 0 && depth.now >= 0.5 * depth.priorMedian;
  if (typicalSpread >= 10 && depthIntact && recent.every((spread) => spread <= tighteningThreshold)) return "tightening";
  return null;
}

export function emptyScannerSnapshot(asOf: number, note: string): ScannerSnapshot {
  return { asOf, ranked: [], nextKey: null, note };
}
