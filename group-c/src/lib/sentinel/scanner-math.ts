/**
 * Pure scanner maths. Ranking is about *tradability and trustworthiness of the market*
 * (spread, depth, AMM health, data freshness, issuer verification).
 * It deliberately takes NO price-change, volume-surge or social inputs: nothing here can chase hype.
 */
import { median } from "./radar-math";

export interface ScoreInput {
  hasBook: boolean;
  spreadBps: number | null;
  /** Two-sided depth near mid, XRP-denominated. */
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

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const logScale = (v: number, ref: number) => clamp01(Math.log10(1 + Math.max(0, v)) / Math.log10(1 + ref));

export interface Components {
  spread: number;
  depth: number;
  amm: number;
  recency: number;
  verify: number;
}

export function scoreCandidate(i: ScoreInput, refs: ScoreRefs = DEFAULT_REFS): { score: number; components: Components } {
  const spread = i.hasBook && i.spreadBps !== null ? 1 / (1 + i.spreadBps / 25) : 0;
  const depth = i.hasBook && i.depthXrp !== null ? logScale(i.depthXrp, refs.depthRefXrp) : 0;
  let amm = 0.2; // no AMM is a mild negative, not a disqualifier
  if (i.amm?.exists) {
    const tvl = i.amm.tvlXrp !== null ? logScale(i.amm.tvlXrp, refs.ammRefXrp) : 0;
    const dev = i.amm.devBps !== null ? 1 / (1 + Math.abs(i.amm.devBps) / 50) : 0.5;
    amm = 0.7 * tvl + 0.3 * dev;
  }
  const recency = i.ageS === null ? 0 : Math.exp(-Math.max(0, i.ageS) / refs.recencyTauS);
  const verify = i.verification.frozen ? 0 : (i.verification.allowlisted ? 0.6 : 0) + (i.verification.domain ? 0.4 : 0);

  let score =
    WEIGHTS.spread * spread + WEIGHTS.depth * depth + WEIGHTS.amm * amm + WEIGHTS.recency * recency + WEIGHTS.verify * verify;
  if (i.verification.frozen) score *= 0.1; // global freeze: not a market to rank
  return { score: Math.round(score * 10_000) / 10_000, components: { spread, depth, amm, recency, verify } };
}

export type SpreadFlag = "blowout" | "tightening" | null;

export interface FlagCfg {
  blowoutMult: number;
  blowoutMinAddBps: number;
  tightenMult: number;
  /** Minimum prior observations before any flag can fire. */
  minHistory?: number;
}

/**
 * Compare the last two observations against a robust baseline built from *earlier* observations.
 *  - blowout: both recent spreads exceed max(median×mult, median+minAdd) (2-tick confirmation kills single-offer glitches).
 *  - tightening: both recent spreads below median×tightenMult, baseline ≥ 10 bps (so 4→2 bps noise is ignored),
 *    and depth has not collapsed (a "tight" spread over a vanished book is not good news).
 * Neither flag is ever actionable.
 */
export function detectSpreadFlag(
  prior: number[],
  recent: number[],
  depth: { now: number | null; priorMedian: number | null },
  cfg: FlagCfg,
): SpreadFlag {
  const minHistory = cfg.minHistory ?? 8;
  if (prior.length < minHistory || recent.length < 2) return null;
  const med = median(prior);
  if (!(med > 0)) return null;
  const hi = Math.max(med * cfg.blowoutMult, med + cfg.blowoutMinAddBps);
  if (recent.every((s) => s >= hi)) return "blowout";
  const lo = med * cfg.tightenMult;
  const depthOk = depth.now !== null && depth.priorMedian !== null && depth.priorMedian > 0 && depth.now >= 0.5 * depth.priorMedian;
  if (med >= 10 && depthOk && recent.every((s) => s <= lo)) return "tightening";
  return null;
}
