export type Network = "testnet" | "devnet" | "mainnet";
export type Side = "buy" | "sell";

/** LOCKED contract (HANDOFF §2). */
export interface TradeIntent {
  id: string;
  recipe: "swap" | "ladder";
  network: Network;
  side: Side;
  xrp: number;
  rungs?: number;
  slippageBps: number;
  quoteAgeS: number | null;
  freeReserveAfterXrp: number;
  origin: "manual" | "radar" | "maker" | "recipe";
  signalActionable?: boolean;
  confirmMainnet?: boolean;
}

export interface RiskLimits {
  maxXrpPerTrade: number;
  maxXrpPerDay: number;
  maxTradesPerDay: number;
  maxSlippageBps: number;
  maxQuoteAgeS: number;
  minFreeReserveXrp: number;
  allowedNetworks: Network[];
  minRungs: number;
  maxRungs: number;
  /** From env SENTINEL_ALLOW_MAINNET; mainnet additionally needs intent.confirmMainnet. */
  allowMainnet: boolean;
}

export interface RiskUsage {
  xrpToday: number;
  tradesToday: number;
}

export interface RiskCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface RiskDecision {
  allow: boolean;
  reasons: string[];
  checks: RiskCheck[];
}

/**
 * What a radar alert says about the market. `direction: "up"` = DEX expected to rise (→ buy XRP).
 * gapBps  = measured CEX-implied vs DEX-mid gap.
 * leadBps = beta-adjusted BTC lead not yet reflected on the DEX.
 */
export interface SignalPayload {
  direction: "up" | "down";
  gapBps: number;
  leadBps: number;
  dexMid: number;
  spreadBps: number;
  /** Age of the DEX quote the signal was computed from, at alert time. */
  quoteAgeS: number;
}

export interface AlertInput {
  kind: string;
  severity: "info" | "warn" | "critical";
  title: string;
  body?: string;
  /** Radar-gated: true only when the signal passed the Wilson-bound edge gate on LIVE data. */
  actionable?: boolean;
  /** Simulated data is never actionable and never enters live statistics. */
  simulated?: boolean;
  signal?: SignalPayload;
}

/** Bus topic 'alert'. */
export type AlertEvent = AlertInput & { id: number; ts: number };

export interface QuoteAsset {
  currency: string;
  issuer: string;
}

export type SubmitStatus = "blocked" | "simulated" | "executed" | "failed";

export interface SubmitResult {
  status: SubmitStatus;
  decision: RiskDecision;
  auditId: number | null;
  detail: string;
  txHash?: string;
}
