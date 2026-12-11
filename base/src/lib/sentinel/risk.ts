/**
 * RiskLedger — PURE policy evaluation. No I/O, no signing, no clock access
 * (time and usage are injected), so every cap is unit-testable and nothing can
 * "forget" to check one: ExecutionGateway is the only caller that matters.
 */

export type Network = "testnet" | "devnet" | "mainnet";

export interface RiskLimits {
  maxTradeXrp: number;
  maxTradesPerHour: number;
  maxDailyXrp: number;
  minFreeReserveXrp: number;
  maxSlippageBps: number;
  /** Quote older than this blocks execution (seconds). */
  maxQuoteAgeS: number;
}

export const DEFAULT_LIMITS: RiskLimits = {
  maxTradeXrp: 25,
  maxTradesPerHour: 6,
  maxDailyXrp: 100,
  minFreeReserveXrp: 15,
  maxSlippageBps: 50,
  maxQuoteAgeS: 10,
};

export interface TradeIntent {
  id: string;
  recipe: "swap" | "ladder";
  network: Network;
  side: "buy" | "sell";
  /** Notional in XRP (sum of rungs for ladders). */
  xrp: number;
  rungs?: number;
  slippageBps: number;
  /** Age of the quote the decision was based on; null = unknown (blocked). */
  quoteAgeS: number | null;
  /** Free (non-reserve) XRP expected to remain after the trade. */
  freeReserveAfterXrp: number;
  origin: "manual" | "radar" | "maker" | "recipe";
  /** Radar/learning signals must be actionable (edge verified) to be trade-eligible. */
  signalActionable?: boolean;
  /** Mainnet requires this flag AND SENTINEL_ALLOW_MAINNET=1. */
  confirmMainnet?: boolean;
}

export interface RiskUsage {
  killSwitch: boolean;
  tradesLastHour: number;
  xrpLast24h: number;
  mainnetEnabledByOperator: boolean;
}

export interface RiskDecision {
  allow: boolean;
  reasons: string[];
  checks: { name: string; ok: boolean; detail: string }[];
}

export function evaluate(intent: TradeIntent, usage: RiskUsage, limits: RiskLimits): RiskDecision {
  const checks: RiskDecision["checks"] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  add("kill_switch", !usage.killSwitch, usage.killSwitch ? "kill switch is ENGAGED" : "off");

  const finite = Number.isFinite(intent.xrp) && intent.xrp > 0;
  add("amount_valid", finite, finite ? `${intent.xrp} XRP` : "amount must be a positive finite number");

  if (intent.recipe === "ladder") {
    const r = intent.rungs ?? 0;
    add("ladder_rungs", Number.isInteger(r) && r >= 2 && r <= 8, `${r} rungs (allowed 2–8)`);
  }

  add(
    "max_trade_xrp",
    intent.xrp <= limits.maxTradeXrp,
    `${intent.xrp} ≤ ${limits.maxTradeXrp} XRP per trade`,
  );
  add(
    "max_trades_per_hour",
    usage.tradesLastHour < limits.maxTradesPerHour,
    `${usage.tradesLastHour} used of ${limits.maxTradesPerHour} this hour`,
  );
  add(
    "max_daily_xrp",
    usage.xrpLast24h + intent.xrp <= limits.maxDailyXrp,
    `${(usage.xrpLast24h + intent.xrp).toFixed(2)} ≤ ${limits.maxDailyXrp} XRP / 24h`,
  );
  add(
    "min_free_reserve",
    intent.freeReserveAfterXrp >= limits.minFreeReserveXrp,
    `${intent.freeReserveAfterXrp} free after trade, need ≥ ${limits.minFreeReserveXrp}`,
  );
  add(
    "slippage_guard",
    intent.slippageBps >= 0 && intent.slippageBps <= limits.maxSlippageBps,
    `${intent.slippageBps} bps ≤ ${limits.maxSlippageBps} bps`,
  );

  const fresh = intent.quoteAgeS !== null && intent.quoteAgeS >= 0 && intent.quoteAgeS <= limits.maxQuoteAgeS;
  add(
    "quote_fresh",
    fresh,
    intent.quoteAgeS === null ? "quote age unknown — blocked" : `${intent.quoteAgeS.toFixed(1)}s ≤ ${limits.maxQuoteAgeS}s`,
  );

  if (intent.origin === "radar" || intent.origin === "maker") {
    add(
      "signal_actionable",
      intent.signalActionable === true,
      intent.signalActionable ? "walk-forward edge verified" : "no verified edge — shadow only",
    );
  }

  if (intent.network === "mainnet") {
    add(
      "mainnet_confirmed",
      intent.confirmMainnet === true && usage.mainnetEnabledByOperator,
      intent.confirmMainnet === true
        ? usage.mainnetEnabledByOperator
          ? "explicit confirmation + operator flag"
          : "SENTINEL_ALLOW_MAINNET=1 not set on the host"
        : "mainnet requires explicit per-trade confirmation",
    );
  }

  const failed = checks.filter((c) => !c.ok);
  return { allow: failed.length === 0, reasons: failed.map((c) => `${c.name}: ${c.detail}`), checks };
}

export function parseLimits(raw: unknown): RiskLimits {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof RiskLimits, unknown>>;
  const out = { ...DEFAULT_LIMITS };
  for (const k of Object.keys(DEFAULT_LIMITS) as (keyof RiskLimits)[]) {
    const v = r[k];
    if (typeof v === "number" && Number.isFinite(v) && v >= 0) out[k] = v;
  }
  return out;
}
