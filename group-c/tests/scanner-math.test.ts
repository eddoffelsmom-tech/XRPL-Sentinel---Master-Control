import { describe, expect, it } from "vitest";
import { detectSpreadFlag, scoreCandidate, type ScoreInput } from "@/lib/sentinel/scanner-math";
import { summarizeBook, parseOffers } from "@/lib/sentinel/feeds/xrpl";

const good: ScoreInput = {
  hasBook: true,
  spreadBps: 10,
  depthXrp: 50_000,
  amm: { exists: true, tvlXrp: 500_000, devBps: 5 },
  ageS: 10,
  verification: { allowlisted: true, domain: true, frozen: false },
};

describe("scoreCandidate", () => {
  it("prefers tighter spreads, deeper books, healthier AMMs and verified issuers", () => {
    const base = scoreCandidate(good).score;
    expect(scoreCandidate({ ...good, spreadBps: 200 }).score).toBeLessThan(base);
    expect(scoreCandidate({ ...good, depthXrp: 100 }).score).toBeLessThan(base);
    expect(scoreCandidate({ ...good, amm: { exists: true, tvlXrp: 500_000, devBps: 400 } }).score).toBeLessThan(base);
    expect(scoreCandidate({ ...good, amm: { exists: false, tvlXrp: null, devBps: null } }).score).toBeLessThan(base);
    expect(scoreCandidate({ ...good, verification: { allowlisted: false, domain: false, frozen: false } }).score).toBeLessThan(base);
    expect(scoreCandidate({ ...good, ageS: 1000 }).score).toBeLessThan(base);
  });
  it("crushes frozen issuers and empty books", () => {
    expect(scoreCandidate({ ...good, verification: { ...good.verification, frozen: true } }).score).toBeLessThan(0.1);
    expect(scoreCandidate({ ...good, hasBook: false, spreadBps: null, depthXrp: null }).score).toBeLessThan(scoreCandidate(good).score / 2);
  });
  it("cannot chase hype: price/volume momentum inputs have no effect", () => {
    const a = scoreCandidate(good).score;
    const b = scoreCandidate({ ...good, priceChangePct: 900, volumeSurge: 50 } as ScoreInput).score;
    expect(b).toBe(a);
  });
  it("stays within 0..1", () => {
    const s = scoreCandidate({ ...good, spreadBps: 0, depthXrp: 1e12, ageS: 0 }).score;
    expect(s).toBeGreaterThan(0.9);
    expect(s).toBeLessThanOrEqual(1);
  });
});

describe("detectSpreadFlag", () => {
  const prior = [20, 21, 19, 20, 22, 20, 19, 21, 20, 20];
  const cfg = { blowoutMult: 3, blowoutMinAddBps: 30, tightenMult: 0.5 };
  const depth = { now: 1000, priorMedian: 1200 };

  it("flags a confirmed blow-out", () => {
    expect(detectSpreadFlag(prior, [70, 80], depth, cfg)).toBe("blowout");
  });
  it("ignores a single-tick glitch and moderate widening", () => {
    expect(detectSpreadFlag(prior, [70, 22], depth, cfg)).toBeNull();
    expect(detectSpreadFlag(prior, [45, 50], depth, cfg)).toBeNull();
  });
  it("flags tightening only with intact depth and a meaningful baseline", () => {
    expect(detectSpreadFlag(prior, [8, 9], depth, cfg)).toBe("tightening");
    expect(detectSpreadFlag(prior, [8, 9], { now: 100, priorMedian: 1200 }, cfg)).toBeNull();
    expect(detectSpreadFlag(prior, [8, 9], { now: null, priorMedian: null }, cfg)).toBeNull();
    expect(detectSpreadFlag([6, 6, 7, 6, 5, 6, 6, 7, 6], [2, 2], depth, cfg)).toBeNull();
  });
  it("needs enough history", () => {
    expect(detectSpreadFlag([20, 20, 20], [200, 200], depth, cfg)).toBeNull();
  });
});

describe("XRPL book parsing", () => {
  it("computes price, mid, spread and depth from raw offers (XRP drops vs IOU)", () => {
    // asks: sell 1000 XRP for 550 IOU (0.55); sell 1000 XRP for 560 (0.56)
    const asks = parseOffers(
      [
        { taker_gets: "1000000000", taker_pays: { currency: "USD", issuer: "r", value: "550" } },
        { taker_gets: "1000000000", taker_pays: { currency: "USD", issuer: "r", value: "560" } },
      ],
      true,
    );
    // bids: pay 540 IOU for 1000 XRP (0.54)
    const bids = parseOffers([{ taker_gets: { currency: "USD", issuer: "r", value: "540" }, taker_pays: "1000000000" }], false);
    const b = summarizeBook(asks, bids, 100);
    expect(b.ask).toBeCloseTo(0.55);
    expect(b.bid).toBeCloseTo(0.54);
    expect(b.mid).toBeCloseTo(0.545);
    expect(b.spreadBps!).toBeCloseTo((0.01 / 0.545) * 1e4, 1);
    expect(b.crossed).toBe(false);
    expect(b.askDepthQuote).toBeCloseTo(550); // 0.56 is >100bps from mid
    expect(b.bidDepthQuote).toBeCloseTo(540);
  });
  it("accepts the real rippled field spelling (TakerGets/TakerPays)", () => {
    const [l] = parseOffers(
      [{ TakerGets: "960358499", TakerPays: { currency: "524C555344000000000000000000000000000000", issuer: "r", value: "768.4777903755247" } }],
      true,
    );
    expect(l.base).toBeCloseTo(960.358499);
    expect(l.price).toBeCloseTo(0.8002, 3);
  });
  it("handles one-sided and crossed books and prefers funded amounts", () => {
    expect(summarizeBook([], [{ price: 1, base: 1, quote: 1 }], 100).mid).toBeNull();
    expect(summarizeBook([{ price: 1, base: 1, quote: 1 }], [{ price: 1.1, base: 1, quote: 1.1 }], 100).crossed).toBe(true);
    const [l] = parseOffers([{ taker_gets: "2000000", taker_pays: "1000000", taker_gets_funded: "1000000", taker_pays_funded: "500000" }], true);
    expect(l.base).toBe(1);
  });
});
