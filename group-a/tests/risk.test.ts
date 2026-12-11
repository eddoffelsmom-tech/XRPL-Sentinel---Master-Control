import { describe, expect, it } from "vitest";
import { evaluate } from "@/lib/sentinel/risk";
import { intent, LIMITS } from "./helpers";

const usage = { xrpToday: 0, tradesToday: 0 };
const failing = (d: ReturnType<typeof evaluate>) => d.checks.filter((c) => !c.ok).map((c) => c.name);

describe("risk.evaluate", () => {
  it("allows a sane manual swap", () => {
    expect(evaluate(intent(), usage, LIMITS).allow).toBe(true);
  });

  it("blocks oversize, daily cap, trade count, slippage, reserve — and reports ALL reasons", () => {
    const d = evaluate(
      intent({ xrp: 500, slippageBps: 999, freeReserveAfterXrp: 1 }),
      { xrpToday: 100, tradesToday: 20 },
      LIMITS,
    );
    expect(d.allow).toBe(false);
    expect(failing(d)).toEqual(
      expect.arrayContaining(["max_xrp_per_trade", "max_xrp_per_day", "max_trades_per_day", "slippage", "free_reserve"]),
    );
  });

  it("fails closed on unknown / stale quote age", () => {
    expect(failing(evaluate(intent({ quoteAgeS: null }), usage, LIMITS))).toContain("quote_fresh");
    expect(failing(evaluate(intent({ quoteAgeS: 10.1 }), usage, LIMITS))).toContain("quote_fresh");
    expect(failing(evaluate(intent({ quoteAgeS: Number.NaN }), usage, LIMITS))).toContain("quote_fresh");
  });

  it("rejects non-finite / non-positive sizes", () => {
    expect(failing(evaluate(intent({ xrp: Number.NaN }), usage, LIMITS))).toContain("xrp_positive");
    expect(failing(evaluate(intent({ xrp: 0 }), usage, LIMITS))).toContain("xrp_positive");
  });

  it("requires 2–8 rungs for ladders", () => {
    for (const rungs of [undefined, 1, 9, 2.5]) {
      expect(failing(evaluate(intent({ recipe: "ladder", rungs }), usage, LIMITS))).toContain("rung_count");
    }
    expect(evaluate(intent({ recipe: "ladder", rungs: 8 }), usage, LIMITS).allow).toBe(true);
  });

  it("radar/recipe origins need signalActionable === true", () => {
    expect(failing(evaluate(intent({ origin: "radar" }), usage, LIMITS))).toContain("signal_actionable");
    expect(failing(evaluate(intent({ origin: "recipe", signalActionable: false }), usage, LIMITS))).toContain("signal_actionable");
    expect(evaluate(intent({ origin: "radar", signalActionable: true }), usage, LIMITS).allow).toBe(true);
  });

  it("mainnet needs the env gate AND confirmMainnet, and the network must be allowed", () => {
    const m = { ...LIMITS, allowedNetworks: ["testnet", "devnet", "mainnet"] as typeof LIMITS.allowedNetworks };
    expect(evaluate(intent({ network: "mainnet" }), usage, LIMITS).allow).toBe(false);
    expect(failing(evaluate(intent({ network: "mainnet", confirmMainnet: true }), usage, m))).toContain("mainnet_gates");
    expect(failing(evaluate(intent({ network: "mainnet" }), usage, { ...m, allowMainnet: true }))).toContain("mainnet_gates");
    expect(evaluate(intent({ network: "mainnet", confirmMainnet: true }), usage, { ...m, allowMainnet: true }).allow).toBe(true);
  });
});
