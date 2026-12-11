import { describe, expect, it } from "vitest";
import { evaluate, type RiskLimits, type RiskUsage, type TradeIntent } from "@/lib/sentinel/risk";
import { DEFAULT_SETTINGS, deepMerge } from "@/lib/sentinel/settings";
import { redact, redactString } from "@/lib/sentinel/redact";
import { EventBus } from "@/lib/sentinel/bus";
import { verifySession, makeSession, throttled, recordFailure, clearFailures } from "@/lib/sentinel/auth";

const limits: RiskLimits = { ...DEFAULT_SETTINGS.limits, makerModeEnabled: false };
const usage: RiskUsage = { dayXrp: 0, dayTrades: 0, makerQuotesLastHour: 0 };
const intent = (o: Partial<TradeIntent> = {}): TradeIntent => ({
  id: "t",
  recipe: "ladder",
  network: "testnet",
  side: "buy",
  xrp: 20,
  rungs: 1,
  slippageBps: 0,
  quoteAgeS: 2,
  freeReserveAfterXrp: 100,
  origin: "maker",
  limitPrice: 0.5,
  ...o,
});

describe("risk.evaluate — maker", () => {
  it("blocks maker intents without an actionable gate or explicit mode", () => {
    const d = evaluate(intent(), usage, limits);
    expect(d.allow).toBe(false);
    expect(d.reasons.join()).toMatch(/maker_gate/);
  });
  it("allows with explicit maker mode OR an actionable signal", () => {
    expect(evaluate(intent(), usage, { ...limits, makerModeEnabled: true }).allow).toBe(true);
    expect(evaluate(intent({ signalActionable: true }), usage, limits).allow).toBe(true);
  });
  it("blocks mainnet without confirmation", () => {
    const l = { ...limits, makerModeEnabled: true };
    expect(evaluate(intent({ network: "mainnet" }), usage, l).allow).toBe(false);
    expect(evaluate(intent({ network: "mainnet", confirmMainnet: true }), usage, l).allow).toBe(true);
  });
  it("enforces the hourly quote budget, freshness, reserve and size", () => {
    const l = { ...limits, makerModeEnabled: true };
    expect(evaluate(intent(), { ...usage, makerQuotesLastHour: l.maxMakerQuotesPerHour }, l).allow).toBe(false);
    expect(evaluate(intent({ quoteAgeS: null }), usage, l).allow).toBe(false);
    expect(evaluate(intent({ quoteAgeS: 99 }), usage, l).allow).toBe(false);
    expect(evaluate(intent({ freeReserveAfterXrp: 1 }), usage, l).allow).toBe(false);
    expect(evaluate(intent({ xrp: 10_000 }), usage, l).allow).toBe(false);
    expect(evaluate(intent({ xrp: NaN }), usage, l).allow).toBe(false);
    expect(evaluate(intent({ limitPrice: undefined }), usage, l).allow).toBe(false);
  });
  it("maker quotes do not consume daily trade volume, other origins do", () => {
    const l = { ...limits, makerModeEnabled: true };
    const full = { ...usage, dayXrp: l.maxDailyXrp, dayTrades: l.maxDailyTrades };
    expect(evaluate(intent(), full, l).allow).toBe(true);
    expect(evaluate(intent({ origin: "manual" }), full, l).allow).toBe(false);
  });
  it("radar-origin trades need an actionable signal", () => {
    expect(evaluate(intent({ origin: "radar" }), usage, limits).allow).toBe(false);
    expect(evaluate(intent({ origin: "radar", signalActionable: true }), usage, limits).allow).toBe(true);
  });
});

describe("settings.deepMerge", () => {
  it("overrides known keys and ignores unknown or mistyped ones", () => {
    const m = deepMerge(DEFAULT_SETTINGS, { maker: { enabled: true, quoteSizeXrp: "lots", nope: 1 }, bogus: 1, limits: { maxXrpPerTrade: NaN } });
    expect(m.maker.enabled).toBe(true);
    expect(m.maker.quoteSizeXrp).toBe(DEFAULT_SETTINGS.maker.quoteSizeXrp);
    expect(m.limits.maxXrpPerTrade).toBe(DEFAULT_SETTINGS.limits.maxXrpPerTrade);
    expect((m as Record<string, unknown>).bogus).toBeUndefined();
  });
  it("keeps maker mode OFF by default", () => {
    expect(DEFAULT_SETTINGS.maker.enabled).toBe(false);
    expect(DEFAULT_SETTINGS.maker.confirmMainnet).toBe(false);
  });
});

describe("redaction", () => {
  it("scrubs seeds, hex keys, bearer tokens and secret-named fields", () => {
    expect(redactString("seed sEdTM1uX8pu2do5XvTnutH6HsouMaM2")).toContain("[REDACTED_SEED]");
    expect(redactString("k=" + "a".repeat(64))).toContain("[REDACTED_HEX64]");
    expect(redactString("Authorization: Bearer abc.def")).not.toContain("abc.def");
    expect(redactString("/api/state?token=hunter22")).not.toContain("hunter22");
    expect(redact({ privateKey: "x", nested: { password: "y", ok: 1 } })).toEqual({ privateKey: "[REDACTED]", nested: { password: "[REDACTED]", ok: 1 } });
  });
});

describe("EventBus", () => {
  it("isolates throwing handlers and supports unsubscribe", () => {
    const bus = new EventBus();
    const seen: number[] = [];
    bus.on("t", () => {
      throw new Error("x");
    });
    const off = bus.on<number>("t", (n) => void seen.push(n));
    bus.emit("t", 1);
    off();
    bus.emit("t", 2);
    expect(seen).toEqual([1]);
    expect(bus.listenerCount("t")).toBe(1);
  });
});

describe("web auth", () => {
  it("fails closed without a token, and verifies/expires sessions", () => {
    delete process.env.SENTINEL_TOKEN;
    expect(makeSession()).toBeNull();
    expect(verifySession("1.abc")).toBe(false);
    process.env.SENTINEL_TOKEN = "correct-horse-battery";
    const s = makeSession(1_000)!;
    expect(verifySession(s, 2_000)).toBe(true);
    expect(verifySession(s, 1_000 + 13 * 3600_000)).toBe(false);
    expect(verifySession(s.slice(0, -2) + "00", 2_000)).toBe(false);
    delete process.env.SENTINEL_TOKEN;
  });
  it("throttles repeated failures", () => {
    clearFailures("ip");
    for (let i = 0; i < 5; i++) recordFailure("ip", 1000);
    expect(throttled("ip", 2000)).toBe(true);
    expect(throttled("ip", 1000 + 6 * 60_000)).toBe(false);
  });
});
