/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { ammPrice, currencyCode, judgeRoutes, pickCheapest, quoteRoutes, walkBook } from "@/lib/sentinel/routing";
import type { BookOffer, RouteQuote } from "@/lib/sentinel/xrpl-types";
import { mockClient, QUOTE } from "./helpers";

const iou = (v: number) => ({ currency: "X", issuer: "r", value: String(v) });
const drops = (xrp: number) => String(Math.round(xrp * 1e6));

// Asks: owners give XRP (TakerGets) and want tokens (TakerPays)
const asks: BookOffer[] = [
  { TakerGets: drops(5), TakerPays: iou(10.5) }, // 2.1
  { TakerGets: drops(5), TakerPays: iou(10) }, // 2.0
  { TakerGets: drops(10), TakerPays: iou(22) }, // 2.2
];
// Bids: owners give tokens (TakerGets) and want XRP (TakerPays)
const bids: BookOffer[] = [
  { TakerGets: iou(9.5), TakerPays: drops(5) }, // 1.9
  { TakerGets: iou(10), TakerPays: drops(5) }, // 2.0
];

describe("book walking", () => {
  it("buy: consumes cheapest asks first, volume-weighted", () => {
    expect(walkBook(asks, "buy", 5)).toBeCloseTo(2.0);
    expect(walkBook(asks, "buy", 10)).toBeCloseTo((5 * 2.0 + 5 * 2.1) / 10);
  });
  it("sell: consumes highest bids first", () => {
    expect(walkBook(bids, "sell", 5)).toBeCloseTo(2.0);
    expect(walkBook(bids, "sell", 10)).toBeCloseTo(1.95);
  });
  it("returns null when depth is insufficient", () => {
    expect(walkBook(asks, "buy", 1000)).toBeNull();
    expect(walkBook([], "sell", 1)).toBeNull();
  });
  it("respects funded amounts", () => {
    const funded: BookOffer[] = [{ ...asks[1], taker_gets_funded: drops(1) }];
    expect(walkBook(funded, "buy", 2)).toBeNull();
  });
});

describe("AMM math", () => {
  it("includes the pool fee and price impact", () => {
    const noFee = ammPrice("buy", 10, 1000, 2000, 0) as number;
    const fee = ammPrice("buy", 10, 1000, 2000, 1000) as number; // 1%
    expect(noFee).toBeGreaterThan(2);
    expect(fee).toBeCloseTo(noFee / 0.99, 6);
    const sell = ammPrice("sell", 10, 1000, 2000, 1000) as number;
    expect(sell).toBeLessThan(2);
  });
  it("refuses to drain the pool", () => {
    expect(ammPrice("buy", 1000, 1000, 2000, 0)).toBeNull();
    expect(ammPrice("buy", 1, 0, 2000, 0)).toBeNull();
  });
});

describe("pickCheapest / judgeRoutes", () => {
  const q = (route: RouteQuote["route"], price: number | null, feeBps = 0): RouteQuote => ({ route, price, feeBps });

  it("cheapest = lowest for buy, highest for sell, CLOB wins ties", () => {
    expect(pickCheapest([q("clob", 2.01), q("amm", 2.0)], "buy")?.route).toBe("amm");
    expect(pickCheapest([q("clob", 1.99), q("amm", 2.0)], "sell")?.route).toBe("amm");
    expect(pickCheapest([q("amm", 2.0), q("clob", 2.0)], "buy")?.route).toBe("clob");
    expect(pickCheapest([q("clob", null)], "buy")).toBeNull();
  });

  it("accepts a route within slippage and reports AMM fee for the edge gate", () => {
    const d = judgeRoutes([q("clob", 2.01), q("amm", 2.002, 30)], "buy", 2, 30, 5);
    expect(d.ok).toBe(true);
    expect(d.route).toBe("amm");
    expect(d.routeFeeBps).toBe(30);
  });

  it("vetoes when path_find is materially cheaper than anything OfferCreate can execute", () => {
    const d = judgeRoutes([q("clob", 2.01), q("path_find", 1.99)], "buy", 2, 100, 5);
    expect(d.ok).toBe(false);
    expect(d.reason).toMatch(/path_find/);
  });

  it("tolerates a path_find that is only marginally cheaper", () => {
    expect(judgeRoutes([q("clob", 2.0004), q("path_find", 2.0)], "buy", 2, 100, 5).ok).toBe(true);
  });

  it("vetoes when the best route is worse than mid by more than slippage", () => {
    expect(judgeRoutes([q("clob", 2.1)], "buy", 2, 30, 5).ok).toBe(false);
    expect(judgeRoutes([q("clob", 1.9)], "sell", 2, 30, 5).ok).toBe(false);
  });

  it("vetoes when only path_find has liquidity, or nothing does", () => {
    expect(judgeRoutes([q("clob", null), q("path_find", 2)], "buy", 2, 100, 5).ok).toBe(false);
    expect(judgeRoutes([], "buy", 2, 100, 5).ok).toBe(false);
  });
});

describe("quoteRoutes (mock client)", () => {
  it("queries CLOB, AMM and path_find; one failing route does not sink the others", async () => {
    const { client, requests } = mockClient({
      responses: {
        book_offers: () => ({ offers: asks }),
        amm_info: () => ({ amm: { amount: drops(1000), amount2: iou(2000), trading_fee: 500 } }),
        ripple_path_find: () => {
          throw new Error("no path service");
        },
      },
    });
    const quotes = await quoteRoutes({ client, quote: QUOTE, address: "rWALLET" }, "buy", 5, 2);
    expect(quotes.map((x) => x.route)).toEqual(["clob", "amm", "path_find"]);
    expect(quotes[0].price).toBeCloseTo(2.0);
    expect(quotes[1].price).toBeGreaterThan(2);
    expect(quotes[1].feeBps).toBe(50);
    expect(quotes[2].price).toBeNull();
    expect(quotes[2].note).toMatch(/no path service/);
    const pf = requests.find((r) => r.command === "ripple_path_find");
    expect(pf.destination_amount).toBe(drops(5)); // buying XRP: destination is XRP
  });

  it("uses a hex currency code for RLUSD-style tickers", () => {
    expect(currencyCode("USD")).toBe("USD");
    expect(currencyCode("RLUSD")).toBe("524C555344000000000000000000000000000000");
  });
});
