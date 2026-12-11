import type { RiskCheck, RiskDecision, RiskLimits, RiskUsage, TradeIntent } from "./types";

/**
 * LOCKED contract (HANDOFF §2): pure, I/O-free, fail-closed. Every check always runs so the audit
 * trail shows *all* reasons, not just the first.
 */
export function evaluate(intent: TradeIntent, usage: RiskUsage, limits: RiskLimits): RiskDecision {
  const checks: RiskCheck[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);

  add(
    "network_allowed",
    limits.allowedNetworks.includes(intent.network),
    `${intent.network} in [${limits.allowedNetworks.join(",")}]`,
  );

  if (intent.network === "mainnet") {
    add(
      "mainnet_gates",
      limits.allowMainnet && intent.confirmMainnet === true,
      `SENTINEL_ALLOW_MAINNET=${limits.allowMainnet} confirmMainnet=${intent.confirmMainnet === true}`,
    );
  }

  add("xrp_positive", finite(intent.xrp) && intent.xrp > 0, `xrp=${intent.xrp}`);
  add(
    "max_xrp_per_trade",
    finite(intent.xrp) && intent.xrp <= limits.maxXrpPerTrade,
    `${intent.xrp} <= ${limits.maxXrpPerTrade}`,
  );
  add(
    "max_xrp_per_day",
    finite(intent.xrp) && usage.xrpToday + intent.xrp <= limits.maxXrpPerDay,
    `${usage.xrpToday} + ${intent.xrp} <= ${limits.maxXrpPerDay}`,
  );
  add(
    "max_trades_per_day",
    usage.tradesToday + 1 <= limits.maxTradesPerDay,
    `${usage.tradesToday} + 1 <= ${limits.maxTradesPerDay}`,
  );
  add(
    "slippage",
    finite(intent.slippageBps) && intent.slippageBps >= 0 && intent.slippageBps <= limits.maxSlippageBps,
    `${intent.slippageBps}bps <= ${limits.maxSlippageBps}bps`,
  );
  // Unknown quote age is NOT acceptable: fail closed.
  add(
    "quote_fresh",
    intent.quoteAgeS !== null && finite(intent.quoteAgeS) && intent.quoteAgeS <= limits.maxQuoteAgeS,
    `age=${intent.quoteAgeS === null ? "unknown" : intent.quoteAgeS.toFixed(1) + "s"} <= ${limits.maxQuoteAgeS}s`,
  );
  add(
    "free_reserve",
    finite(intent.freeReserveAfterXrp) && intent.freeReserveAfterXrp >= limits.minFreeReserveXrp,
    `${intent.freeReserveAfterXrp} XRP free after >= ${limits.minFreeReserveXrp}`,
  );

  if (intent.recipe === "ladder") {
    const r = intent.rungs;
    add(
      "rung_count",
      Number.isInteger(r) && (r as number) >= limits.minRungs && (r as number) <= limits.maxRungs,
      `rungs=${r} in [${limits.minRungs},${limits.maxRungs}]`,
    );
  }

  // Anything driven by a signal must carry the radar's actionable gate.
  if (intent.origin === "radar" || intent.origin === "recipe") {
    add("signal_actionable", intent.signalActionable === true, `signalActionable=${intent.signalActionable === true}`);
  }

  const reasons = checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
  return { allow: reasons.length === 0, reasons, checks };
}
