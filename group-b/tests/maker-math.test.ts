import { describe, expect, it } from "vitest";
import {
  bookHealth,
  computeQuotes,
  halfSpreadBps,
  inventorySkewBps,
  paperFills,
  requoteDecision,
  roundTrips,
  volatilityBps,
  walkForward,
  type QuoteParams,
} from "@/lib/sentinel/maker-math";
import { returnsBps } from "@/lib/sentinel/radar-math";

const P: QuoteParams = { baseHalfSpreadBps: 15, minHalfSpreadBps: 8, maxHalfSpreadBps: 150, volWidenK: 1.5, skewBpsAtMax: 20, maxInventoryXrp: 100 };

describe("volatility + spread widening", () => {
  it("uses returnsBps and is 0 on a flat series", () => {
    expect(returnsBps([1, 1.001])[0]).toBeCloseTo(10, 6);
    expect(volatilityBps([2, 2, 2, 2])).toBe(0);
  });
  it("widens with volatility and clamps", () => {
    expect(halfSpreadBps(0, P)).toBe(15);
    expect(halfSpreadBps(10, P)).toBe(30);
    expect(halfSpreadBps(10_000, P)).toBe(150);
    expect(halfSpreadBps(-100, P)).toBe(8);
    const calm = volatilityBps([1, 1.0001, 1, 1.0001, 1]);
    const wild = volatilityBps([1, 1.01, 0.99, 1.02, 0.98]);
    expect(wild).toBeGreaterThan(calm);
  });
});

describe("computeQuotes", () => {
  const book = { bid: 0.5, ask: 0.5005 };
  it("quotes both sides, never crossing the book", () => {
    const q = computeQuotes(book, 0.50025, 0, 0, P);
    expect(q.bid).not.toBeNull();
    expect(q.ask).not.toBeNull();
    expect(q.bid as number).toBeLessThan(book.ask);
    expect(q.ask as number).toBeGreaterThan(book.bid);
    expect(q.bid as number).toBeLessThan(q.ask as number);
  });
  it("skews against inventory", () => {
    expect(inventorySkewBps(100, P)).toBe(-20);
    expect(inventorySkewBps(-100, P)).toBe(20);
    const flat = computeQuotes(book, 0.50025, 0, 0, P);
    const long = computeQuotes(book, 0.50025, 0, 80, P);
    expect(long.ask as number).toBeLessThan(flat.ask as number);
  });
  it("stops quoting the side that would breach the inventory limit", () => {
    expect(computeQuotes(book, 0.50025, 0, 100, P).bid).toBeNull();
    expect(computeQuotes(book, 0.50025, 0, -100, P).ask).toBeNull();
  });
});

describe("bookHealth", () => {
  const o = { toxicSpreadBps: 100, toxicMoveBps: 60, lastMoveBps: 0 };
  it("flags missing, crossed, wide and jumpy books", () => {
    expect(bookHealth({ bid: null, ask: 1 }, o).ok).toBe(false);
    expect(bookHealth({ bid: 1.01, ask: 1 }, o).reason).toMatch(/crossed/);
    expect(bookHealth({ bid: 1, ask: 1.02 }, o).reason).toMatch(/toxic spread/);
    expect(bookHealth({ bid: 1, ask: 1.001 }, { ...o, lastMoveBps: -80 }).reason).toMatch(/toxic move/);
    expect(bookHealth({ bid: 1, ask: 1.001 }, o).ok).toBe(true);
  });
});

describe("paper fill model is conservative", () => {
  it("requires the book to trade strictly through the quote", () => {
    expect(paperFills("buy", 0.5, { bid: 0.49, ask: 0.5 })).toBe(false); // touch only
    expect(paperFills("buy", 0.5, { bid: 0.49, ask: 0.499 })).toBe(true);
    expect(paperFills("sell", 0.5, { bid: 0.5, ask: 0.51 })).toBe(false);
    expect(paperFills("sell", 0.5, { bid: 0.501, ask: 0.51 })).toBe(true);
  });
});

describe("requoteDecision (anti-churn)", () => {
  const ex = { price: 1, placedTs: 0, expiresTs: 100_000 };
  const o = { minIntervalMs: 15_000, thresholdBps: 5 };
  it("respects the minimum interval", () => {
    expect(requoteDecision(null, 1, 10_000, 20_000, o)).toBe("keep");
    expect(requoteDecision(null, 1, 0, 20_000, o)).toBe("place");
  });
  it("only moves on threshold or expiry", () => {
    expect(requoteDecision(ex, 1.0002, 0, 20_000, o)).toBe("keep"); // 2bps
    expect(requoteDecision(ex, 1.001, 0, 20_000, o)).toBe("place"); // 10bps
    expect(requoteDecision(ex, 1.0001, 0, 120_000, o)).toBe("place"); // expired
  });
  it("cancels when there is no target", () => {
    expect(requoteDecision(ex, null, 0, 20_000, o)).toBe("cancel");
    expect(requoteDecision(null, null, 0, 20_000, o)).toBe("keep");
  });
});

describe("roundTrips (FIFO)", () => {
  it("matches buy→sell and sell→buy round trips with fees", () => {
    const r = roundTrips([
      { ts: 1, side: "buy", price: 0.5, xrp: 10, feeQuote: 0 },
      { ts: 2, side: "sell", price: 0.51, xrp: 10, feeQuote: 0 },
      { ts: 3, side: "sell", price: 0.52, xrp: 5, feeQuote: 0.01 },
      { ts: 4, side: "buy", price: 0.5, xrp: 5, feeQuote: 0.01 },
    ]);
    expect(r.trips).toHaveLength(2);
    expect(r.trips[0].direction).toBe("long");
    expect(r.trips[0].pnlQuote).toBeCloseTo(0.1, 9);
    expect(r.trips[1].direction).toBe("short");
    expect(r.trips[1].pnlQuote).toBeCloseTo(0.1 - 0.02, 9);
    expect(r.openLotXrp).toBeCloseTo(0, 9);
  });
  it("splits partial closes and leaves an open lot", () => {
    const r = roundTrips([
      { ts: 1, side: "buy", price: 1, xrp: 10, feeQuote: 0 },
      { ts: 2, side: "sell", price: 1.1, xrp: 4, feeQuote: 0 },
    ]);
    expect(r.trips).toHaveLength(1);
    expect(r.trips[0].xrp).toBe(4);
    expect(r.openLotXrp).toBeCloseTo(6, 9);
  });
});

describe("walkForward", () => {
  const W = 1000;
  const series = (perWindow: number[]) =>
    perWindow.flatMap((_, k) => {
      const end = perWindow.slice(0, k + 1).reduce((a, b) => a + b, 0);
      return [{ ts: k * W + 10, delta: end }];
    });
  const o = { windowMs: W, minWindows: 4, z: 1.64 };

  it("never scores the in-progress window", () => {
    const r = walkForward(series([1, 1, 1]), o);
    expect(r.n).toBe(2);
  });
  it("detects a consistently positive edge and gates on prior evidence only", () => {
    const r = walkForward(series([1, 1.2, 0.9, 1.1, 1, 1.05, 0.95, 1, 1]), o);
    expect(r.enoughData).toBe(true);
    expect(r.beatsHold).toBe(true);
    expect(r.worseThanHold).toBe(false);
    expect(r.windows[3].gated).toBe(false); // < minWindows of history
    expect(r.windows[4].gated).toBe(true);
    expect(r.gatedQuote).toBeLessThan(r.alwaysQuote);
  });
  it("detects a consistently negative edge", () => {
    const r = walkForward(series([-1, -1.1, -0.9, -1, -1.05, -0.95, -1, -1]), o);
    expect(r.worseThanHold).toBe(true);
    expect(r.beatsHold).toBe(false);
  });
  it("is inconclusive on noise and with too little data", () => {
    const noisy = walkForward(series([3, -3, 2, -2, 3, -3, 2, -2, 1]), o);
    expect(noisy.beatsHold).toBe(false);
    expect(noisy.worseThanHold).toBe(false);
    const few = walkForward(series([5, 5, 5]), o);
    expect(few.enoughData).toBe(false);
    expect(few.beatsHold).toBe(false);
  });
});
