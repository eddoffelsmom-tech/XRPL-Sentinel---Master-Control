// Pure risk evaluation. No I/O. Locked contract (additive: limitPrice, maker limits).

export interface TradeIntent {
  id: string;
  recipe: "swap" | "ladder";
  network: "testnet" | "devnet" | "mainnet";
  side: "buy" | "sell";
  xrp: number;
  rungs?: number;
  slippageBps: number;
  quoteAgeS: number | null;
  freeReserveAfterXrp: number;
  origin: "manual" | "radar" | "maker" | "recipe";
  signalActionable?: boolean;
  confirmMainnet?: boolean;
  /** Additive: passive quotes carry their limit price (quote currency per XRP). */
  limitPrice?: number;
}

export interface RiskLimits {
  maxXrpPerTrade: number;
  maxSlippageBps: number;
  maxQuoteAgeS: number;
  minFreeReserveXrp: number;
  maxDailyXrp: number;
  maxDailyTrades: number;
  maxLadderRungs: number;
  maxMakerQuotesPerHour: number;
  /** Explicit user-enabled maker mode (settings.maker.enabled). */
  makerModeEnabled: boolean;
}

export interface RiskUsage {
  dayXrp: number;
  dayTrades: number;
  makerQuotesLastHour: number;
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

export function evaluate(intent: TradeIntent, usage: RiskUsage, limits: RiskLimits): RiskDecision {
  const checks: RiskCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

  add("network", ["testnet", "devnet", "mainnet"].includes(intent.network), `network=${intent.network}`);
  add(
    "mainnet_confirm",
    intent.network !== "mainnet" || intent.confirmMainnet === true,
    intent.network === "mainnet" ? "mainnet requires explicit confirmation" : "not mainnet",
  );
  add("size_valid", finite(intent.xrp) && intent.xrp > 0, `xrp=${intent.xrp}`);
  add("size_cap", finite(intent.xrp) && intent.xrp <= limits.maxXrpPerTrade, `xrp=${intent.xrp} max=${limits.maxXrpPerTrade}`);
  add(
    "slippage",
    finite(intent.slippageBps) && intent.slippageBps >= 0 && intent.slippageBps <= limits.maxSlippageBps,
    `slippage=${intent.slippageBps}bps max=${limits.maxSlippageBps}`,
  );
  add(
    "quote_fresh",
    intent.quoteAgeS !== null && finite(intent.quoteAgeS) && intent.quoteAgeS >= 0 && intent.quoteAgeS <= limits.maxQuoteAgeS,
    intent.quoteAgeS === null ? "no quote age (fail closed)" : `age=${intent.quoteAgeS.toFixed(1)}s max=${limits.maxQuoteAgeS}s`,
  );
  add(
    "reserve",
    finite(intent.freeReserveAfterXrp) && intent.freeReserveAfterXrp >= limits.minFreeReserveXrp,
    `free after=${intent.freeReserveAfterXrp} min=${limits.minFreeReserveXrp}`,
  );
  add("rungs", (intent.rungs ?? 1) >= 1 && (intent.rungs ?? 1) <= limits.maxLadderRungs, `rungs=${intent.rungs ?? 1} max=${limits.maxLadderRungs}`);

  if (intent.origin === "maker") {
    // Maker quotes are not trades: they are budgeted per hour instead of against the daily trade usage.
    add(
      "maker_gate",
      intent.signalActionable === true || limits.makerModeEnabled === true,
      intent.signalActionable === true ? "actionable signal" : limits.makerModeEnabled ? "explicit maker mode" : "no actionable signal and maker mode off",
    );
    add(
      "maker_quote_budget",
      usage.makerQuotesLastHour < limits.maxMakerQuotesPerHour,
      `${usage.makerQuotesLastHour}/${limits.maxMakerQuotesPerHour} quotes in the last hour`,
    );
    add("limit_price", finite(intent.limitPrice) && (intent.limitPrice as number) > 0, `limitPrice=${intent.limitPrice}`);
  } else {
    add(
      "daily_volume",
      usage.dayXrp + (finite(intent.xrp) ? intent.xrp : 0) <= limits.maxDailyXrp,
      `used=${usage.dayXrp.toFixed(2)} +${intent.xrp} max=${limits.maxDailyXrp}`,
    );
    add("daily_trades", usage.dayTrades + 1 <= limits.maxDailyTrades, `trades=${usage.dayTrades} max=${limits.maxDailyTrades}`);
    if (intent.origin === "radar") {
      add("radar_gate", intent.signalActionable === true, "radar-origin trades require an actionable signal");
    }
  }

  const reasons = checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
  return { allow: reasons.length === 0, reasons, checks };
}
