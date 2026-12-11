import { describe, expect, it } from "vitest";
import { aggregate, buildAccountSnapshot, emptyAccountSnapshot, type RawAccount } from "@/lib/sentinel/portfolio-math";
import { decodeCurrency, encodeCurrency, isLpCurrency } from "@/lib/sentinel/xrpl-utils";

const ISS = "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De";
const RLUSD = encodeCurrency("RLUSD");
const prices = { xrpUsd: 2, stable: [{ currency: "RLUSD", issuer: ISS }] };

const base = (over: Partial<RawAccount> = {}): RawAccount => ({
  address: "rA",
  label: "A",
  kind: "slot",
  network: "mainnet",
  targetRatio: null,
  balanceDrops: "100000000", // 100 XRP
  ownerCount: 5,
  lines: [],
  offers: [],
  amm: [],
  reserveBaseXrp: 1,
  reserveIncXrp: 0.2,
  ...over,
});

describe("currency helpers", () => {
  it("round-trips non-standard codes and detects LP tokens", () => {
    expect(RLUSD).toHaveLength(40);
    expect(decodeCurrency(RLUSD)).toBe("RLUSD");
    expect(decodeCurrency("USD")).toBe("USD");
    expect(isLpCurrency("03" + "A".repeat(38))).toBe(true);
    expect(isLpCurrency(RLUSD)).toBe(false);
  });
});

describe("buildAccountSnapshot", () => {
  it("computes reserves, offer-committed and free XRP", () => {
    const s = buildAccountSnapshot(
      base({ offers: [{ takerGets: "20000000", takerPays: { currency: RLUSD, issuer: ISS, value: "40" } }] }),
      prices,
      { fetchedAt: 1 },
    );
    expect(s.reserve.baseXrp).toBe(1);
    expect(s.reserve.ownerXrp).toBeCloseTo(1, 9);
    expect(s.reserve.lockedXrp).toBeCloseTo(2, 9);
    expect(s.offerCommittedXrp).toBe(20);
    expect(s.freeXrp).toBeCloseTo(78, 9);
  });

  it("values RLUSD via CEX price and never guesses unknown tokens", () => {
    const s = buildAccountSnapshot(
      base({
        lines: [
          { currency: RLUSD, issuer: ISS, balance: "50" },
          { currency: "FOO", issuer: "rX", balance: "999" },
          { currency: "BAR", issuer: "rY", balance: "-5" },
        ],
      }),
      prices,
      { fetchedAt: 1 },
    );
    expect(s.totalXrp).toBeCloseTo(100 + 25, 9);
    expect(s.unpricedCount).toBe(1);
    expect(s.liabilityLines).toBe(1);
    expect(s.holdings.find((h) => h.symbol === "RLUSD")?.valueXrp).toBeCloseTo(25, 9);
  });

  it("does not price stablecoins without an XRP/USD price, or from a wrong issuer", () => {
    const noPx = buildAccountSnapshot(base({ lines: [{ currency: RLUSD, issuer: ISS, balance: "50" }] }), { ...prices, xrpUsd: null }, { fetchedAt: 1 });
    expect(noPx.unpricedCount).toBe(1);
    const fake = buildAccountSnapshot(base({ lines: [{ currency: RLUSD, issuer: "rFake", balance: "50" }] }), prices, { fetchedAt: 1 });
    expect(fake.unpricedCount).toBe(1);
  });

  it("splits an AMM position by LP share (and treats LP lines as positions, not tokens)", () => {
    const lp = "03" + "B".repeat(38);
    const s = buildAccountSnapshot(
      base({
        lines: [{ currency: lp, issuer: "rAMM", balance: "10" }],
        amm: [{ lpIssuer: "rAMM", lpBalance: "10", lpTotal: "100", poolAmount: "1000000000", poolAmount2: { currency: RLUSD, issuer: ISS, value: "2000" } }],
      }),
      prices,
      { fetchedAt: 1 },
    );
    const amm = s.holdings.filter((h) => h.location === "amm");
    expect(amm).toHaveLength(2);
    expect(amm[0].amount).toBeCloseTo(100, 9); // 10% of 1000 XRP
    expect(amm[1].amount).toBeCloseTo(200, 9);
    expect(s.ammPositions).toBe(1);
    expect(s.totalXrp).toBeCloseTo(100 + 100 + 100, 9);
  });

  it("flags unresolved LP positions as unpriced", () => {
    const lp = "03" + "C".repeat(38);
    const s = buildAccountSnapshot(base({ lines: [{ currency: lp, issuer: "rZ", balance: "3" }] }), prices, { fetchedAt: 1 });
    expect(s.unpricedCount).toBe(1);
  });

  it("handles unfunded accounts", () => {
    const s = buildAccountSnapshot(base({ balanceDrops: null }), prices, { fetchedAt: 1 });
    expect(s.status).toBe("unfunded");
    expect(s.totalXrp).toBe(0);
    expect(s.reserve.lockedXrp).toBe(0);
  });
});

describe("aggregate", () => {
  const mk = (label: string, drops: string, target: number | null, kind: "slot" | "watch" = "slot") =>
    buildAccountSnapshot(base({ address: "r" + label, label, kind, targetRatio: target, balanceDrops: drops, ownerCount: 0 }), prices, { fetchedAt: 1 });
  const cfg = { concentrationWarn: 0.6, driftWarnPct: 5 };

  it("computes blended/slot/watch totals", () => {
    const a = aggregate([mk("S1", "100000000", 0.5), mk("S2", "300000000", 0.5), mk("W", "100000000", null, "watch")], 2, cfg);
    expect(a.blended.totalXrp).toBeCloseTo(500, 6);
    expect(a.slots.totalXrp).toBeCloseTo(400, 6);
    expect(a.watch.totalXrp).toBeCloseTo(100, 6);
    expect(a.blended.totalUsd).toBeCloseTo(1000, 6);
  });

  it("computes drift vs normalized targets, excluding accounts without a target", () => {
    const a = aggregate([mk("S1", "100000000", 1), mk("S2", "300000000", 1), mk("W", "999000000", null, "watch")], 2, cfg);
    const s1 = a.drift.find((d) => d.label === "S1")!;
    const s2 = a.drift.find((d) => d.label === "S2")!;
    expect(s1.targetShare).toBeCloseTo(0.5, 9);
    expect(s1.actualShare).toBeCloseTo(0.25, 9);
    expect(s1.driftPct).toBeCloseTo(-25, 6);
    expect(s2.driftXrp).toBeCloseTo(100, 6); // 100 XRP excess to shed
    expect(a.driftWarn).toBe(true);
    expect(a.drift).toHaveLength(2);
  });

  it("measures concentration", () => {
    const a = aggregate([mk("S1", "100000000", null)], 2, cfg);
    expect(a.concentration.topAssetShare).toBeCloseTo(1, 9);
    expect(a.concentration.hhi).toBeCloseTo(1, 9);
    expect(a.concentration.warn).toBe(true);
  });

  it("excludes errored accounts and marks results incomplete/unreliable", () => {
    const err = emptyAccountSnapshot({ address: "rE", label: "E", kind: "slot", network: "mainnet", targetRatio: 1 }, "boom");
    const a = aggregate([mk("S1", "100000000", 1), err], 2, cfg);
    expect(a.blended.complete).toBe(false);
    expect(a.missingAccounts).toEqual(["E"]);
    expect(a.drift.every((d) => !d.reliable)).toBe(true);
    expect(a.driftWarn).toBe(false);
  });

  it("is safe with no accounts", () => {
    const a = aggregate([], null, cfg);
    expect(a.blended.totalXrp).toBe(0);
    expect(a.concentration.topAsset).toBeNull();
    expect(a.blended.totalUsd).toBeNull();
  });
});
