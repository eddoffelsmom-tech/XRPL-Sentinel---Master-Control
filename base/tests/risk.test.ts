import { describe, expect, it } from "vitest";
import { DEFAULT_LIMITS, evaluate, parseLimits, type RiskUsage, type TradeIntent } from "../src/lib/sentinel/risk";

const intent = (o: Partial<TradeIntent> = {}): TradeIntent => ({
  id: "t1", recipe: "swap", network: "testnet", side: "buy", xrp: 10, slippageBps: 20,
  quoteAgeS: 2, freeReserveAfterXrp: 50, origin: "manual", ...o,
});
const usage = (o: Partial<RiskUsage> = {}): RiskUsage => ({ killSwitch: false, tradesLastHour: 0, xrpLast24h: 0, mainnetEnabledByOperator: false, ...o });
const L = DEFAULT_LIMITS;

describe("RiskLedger.evaluate", () => {
  it("allows a clean testnet trade", () => expect(evaluate(intent(), usage(), L).allow).toBe(true));
  it("kill switch blocks everything", () => expect(evaluate(intent(), usage({ killSwitch: true }), L).allow).toBe(false));
  it("enforces max_trade_xrp", () => expect(evaluate(intent({ xrp: L.maxTradeXrp + 1 }), usage(), L).reasons.join()).toContain("max_trade_xrp"));
  it("enforces trades/hour", () => expect(evaluate(intent(), usage({ tradesLastHour: L.maxTradesPerHour }), L).allow).toBe(false));
  it("enforces daily cap including this trade", () => expect(evaluate(intent({ xrp: 10 }), usage({ xrpLast24h: L.maxDailyXrp - 5 }), L).allow).toBe(false));
  it("enforces min free reserve", () => expect(evaluate(intent({ freeReserveAfterXrp: L.minFreeReserveXrp - 1 }), usage(), L).allow).toBe(false));
  it("blocks stale and unknown-age quotes", () => {
    expect(evaluate(intent({ quoteAgeS: L.maxQuoteAgeS + 1 }), usage(), L).allow).toBe(false);
    expect(evaluate(intent({ quoteAgeS: null }), usage(), L).allow).toBe(false);
  });
  it("enforces slippage guard", () => expect(evaluate(intent({ slippageBps: L.maxSlippageBps + 1 }), usage(), L).allow).toBe(false));
  it("rejects NaN / negative / zero amounts", () => {
    for (const xrp of [NaN, -1, 0, Infinity]) expect(evaluate(intent({ xrp }), usage(), L).allow).toBe(false);
  });
  it("ladders need 2–8 rungs", () => {
    expect(evaluate(intent({ recipe: "ladder", rungs: 1 }), usage(), L).allow).toBe(false);
    expect(evaluate(intent({ recipe: "ladder", rungs: 9 }), usage(), L).allow).toBe(false);
    expect(evaluate(intent({ recipe: "ladder", rungs: 4 }), usage(), L).allow).toBe(true);
  });
  it("mainnet needs per-trade confirm AND host flag", () => {
    const m = intent({ network: "mainnet" });
    expect(evaluate(m, usage(), L).allow).toBe(false);
    expect(evaluate({ ...m, confirmMainnet: true }, usage(), L).allow).toBe(false);
    expect(evaluate(m, usage({ mainnetEnabledByOperator: true }), L).allow).toBe(false);
    expect(evaluate({ ...m, confirmMainnet: true }, usage({ mainnetEnabledByOperator: true }), L).allow).toBe(true);
  });
  it("radar/maker origin needs a verified-edge (actionable) signal", () => {
    expect(evaluate(intent({ origin: "radar" }), usage(), L).allow).toBe(false);
    expect(evaluate(intent({ origin: "radar", signalActionable: true }), usage(), L).allow).toBe(true);
  });
  it("parseLimits ignores junk and falls back to defaults", () => {
    expect(parseLimits({ maxTradeXrp: "lots", maxDailyXrp: -5 })).toEqual(L);
    expect(parseLimits({ maxTradeXrp: 5 }).maxTradeXrp).toBe(5);
  });
});
