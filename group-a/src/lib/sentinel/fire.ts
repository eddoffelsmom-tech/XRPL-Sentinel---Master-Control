import { buildLadderPlan, summarizePlan } from "./ladder";
import { judgeRoutes, type RouteDecision } from "./routing";
import type { SentinelConfig } from "./settings";
import type { Side, SignalPayload } from "./types";
import type { AccountSnapshot, MarketAccess } from "./xrpl-types";

export const sideFromDirection = (d: SignalPayload["direction"]): Side => (d === "up" ? "buy" : "sell");

/** Tx count we pay fees for: a batch costs (n+2)×base, a swap costs 1×. */
export const txCount = (kind: "swap" | "ladder", rungs: number) => (kind === "ladder" ? rungs + 2 : 1);

export function feeBps(txFeeXrp: number, nTx: number, xrp: number): number {
  return ((txFeeXrp * nTx) / xrp) * 1e4;
}

/** Item 4 gate: the measured gap must STRICTLY exceed spread + fees. */
export function netEdge(gapBps: number, spreadBps: number, fees: number, routeFeeBps = 0) {
  const requiredBps = spreadBps + fees + routeFeeBps;
  return { ok: Number.isFinite(gapBps) && gapBps > requiredBps, requiredBps, netBps: gapBps - requiredBps };
}

/** XRP left free after the trade: selling spends XRP; every resting offer locks one owner reserve. */
export function freeReserveAfter(side: Side, xrp: number, kind: "swap" | "ladder", rungs: number, acct: AccountSnapshot): number {
  return acct.freeXrp - (side === "sell" ? xrp : 0) - (kind === "ladder" ? rungs * acct.reserveIncXrp : 0);
}

/** Signal quote age at fire time = age when the alert was made + time since. */
export function ageAtFire(signalQuoteAgeS: number, alertTs: number, now: number): number {
  return signalQuoteAgeS + Math.max(0, now - alertTs) / 1000;
}

export interface FireRequest {
  side: Side;
  kind: "swap" | "ladder";
  xrp: number;
  rungs: number;
  slippageBps: number;
  signal: SignalPayload;
}

export interface FirePrep {
  ok: boolean;
  reason: string;
  freeReserveAfterXrp?: number;
  route?: RouteDecision;
  edge?: { requiredBps: number; netBps: number };
  summary?: string;
}

/**
 * Everything that must be true at FIRE TIME, re-measured fresh (not trusted from the alert):
 * edge not already consumed, gap > spread + fees, cheapest executable route within slippage,
 * reserve impact. Pure over `market`; never signs.
 */
export async function prepareFire(market: MarketAccess, cfg: SentinelConfig, r: FireRequest): Promise<FirePrep> {
  const book = await market.bookTop();
  if (book.mid === null || book.spreadBps === null) return { ok: false, reason: "no two-sided DEX book" };

  const moved = r.signal.direction === "up" ? (book.mid / r.signal.dexMid - 1) * 1e4 : (1 - book.mid / r.signal.dexMid) * 1e4;
  if (moved >= r.signal.gapBps) {
    return { ok: false, reason: `edge already consumed: DEX moved ${moved.toFixed(1)}bps >= gap ${r.signal.gapBps.toFixed(1)}bps` };
  }

  const [fee, routes, acct] = await Promise.all([
    market.txFeeXrp(),
    market.quoteRoutes(r.side, r.xrp, book.mid),
    market.account(),
  ]);

  const route = judgeRoutes(routes, r.side, book.mid, r.slippageBps, cfg.execution.routeToleranceBps);
  if (!route.ok) return { ok: false, reason: `route check: ${route.reason}`, route };

  const fees = feeBps(fee, txCount(r.kind, r.rungs), r.xrp);
  const spread = Math.max(book.spreadBps, r.signal.spreadBps);
  const edge = netEdge(r.signal.gapBps, spread, fees, route.routeFeeBps);
  if (!edge.ok) {
    return {
      ok: false,
      reason: `gap ${r.signal.gapBps.toFixed(1)}bps <= spread ${spread.toFixed(1)} + fees ${(fees + route.routeFeeBps).toFixed(2)}bps`,
      route,
      edge,
    };
  }

  let summary = route.reason;
  if (r.kind === "ladder") {
    const plan = buildLadderPlan(
      { side: r.side, totalXrp: r.xrp, rungs: r.rungs, mid: book.mid, stepBps: cfg.execution.ladderStepBps },
      { reserveIncXrp: acct.reserveIncXrp, feeXrp: fee },
    );
    summary = `${summarizePlan(plan, market.quote)}; ${route.reason}`;
  }
  return {
    ok: true,
    reason: "ok",
    route,
    edge,
    summary,
    freeReserveAfterXrp: freeReserveAfter(r.side, r.xrp, r.kind, r.rungs, acct),
  };
}
