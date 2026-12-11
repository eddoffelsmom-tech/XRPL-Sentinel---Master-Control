/* eslint-disable @typescript-eslint/no-explicit-any */
import type { QuoteAsset, Side } from "./types";
import type { BookOffer, RouteName, RouteQuote, XrplAmount, XrplClientLike } from "./xrpl-types";

/** XRPL currency code: 3-char codes as-is, longer codes as 40-hex (zero padded). */
export function currencyCode(code: string): string {
  if (code.length === 3) return code;
  return Buffer.from(code, "ascii").toString("hex").toUpperCase().padEnd(40, "0");
}

/** Value in whole units (XRP for drops strings, token units for IOUs). */
export function amountValue(a: XrplAmount | undefined): number {
  if (a === undefined || a === null) return NaN;
  return typeof a === "string" ? Number(a) / 1e6 : Number(a.value);
}

export function iouAmount(value: number, q: QuoteAsset): { currency: string; issuer: string; value: string } {
  return { currency: currencyCode(q.currency), issuer: q.issuer, value: value.toFixed(6) };
}

export function xrpDrops(xrp: number): string {
  return Math.round(xrp * 1e6).toString();
}

/**
 * Raw order-book side. `buy` (we buy XRP) consumes ASKS: offers selling XRP for the quote token.
 * `sell` consumes BIDS: offers selling the quote token for XRP.
 */
export async function fetchBookOffers(
  client: XrplClientLike,
  quote: QuoteAsset,
  side: Side,
  limit = 30,
): Promise<BookOffer[]> {
  const xrp = { currency: "XRP" };
  const token = { currency: currencyCode(quote.currency), issuer: quote.issuer };
  const req =
    side === "buy"
      ? { command: "book_offers", taker_gets: xrp, taker_pays: token, limit }
      : { command: "book_offers", taker_gets: token, taker_pays: xrp, limit };
  const res = await client.request(req);
  return (res.result.offers ?? []) as BookOffer[];
}

function offerPrice(o: BookOffer, side: Side): number {
  // quote per XRP
  return side === "buy" ? amountValue(o.TakerPays) / amountValue(o.TakerGets) : amountValue(o.TakerGets) / amountValue(o.TakerPays);
}

export function bestPrice(offers: BookOffer[], side: Side): number | null {
  const prices = offers.map((o) => offerPrice(o, side)).filter((p) => Number.isFinite(p) && p > 0);
  if (!prices.length) return null;
  return side === "buy" ? Math.min(...prices) : Math.max(...prices);
}

/** Walk the book for `xrp` size; returns the volume-weighted effective price or null if too shallow. */
export function walkBook(offers: BookOffer[], side: Side, xrp: number): number | null {
  const rows = offers
    .map((o) => {
      const price = offerPrice(o, side);
      let size: number;
      if (side === "buy") {
        size = o.taker_gets_funded ? amountValue(o.taker_gets_funded) : o.taker_pays_funded ? amountValue(o.taker_pays_funded) / price : amountValue(o.TakerGets);
      } else {
        size = o.taker_pays_funded ? amountValue(o.taker_pays_funded) : o.taker_gets_funded ? amountValue(o.taker_gets_funded) / price : amountValue(o.TakerPays);
      }
      return { price, size };
    })
    .filter((r) => Number.isFinite(r.price) && r.price > 0 && Number.isFinite(r.size) && r.size > 0)
    .sort((a, b) => (side === "buy" ? a.price - b.price : b.price - a.price));

  let remaining = xrp;
  let cost = 0;
  for (const r of rows) {
    const take = Math.min(remaining, r.size);
    cost += take * r.price;
    remaining -= take;
    if (remaining <= 1e-9) return cost / xrp;
  }
  return null;
}

/** Constant-product AMM effective price for `xrp` size (pool fee included). fee in 1/100000 units. */
export function ammPrice(side: Side, xrp: number, poolXrp: number, poolQuote: number, feeUnits: number): number | null {
  const fee = feeUnits / 100_000;
  if (!(poolXrp > 0 && poolQuote > 0 && xrp > 0)) return null;
  if (side === "buy") {
    if (xrp >= poolXrp) return null;
    const quoteIn = ((poolQuote * xrp) / (poolXrp - xrp)) / (1 - fee);
    return quoteIn / xrp;
  }
  const xin = xrp * (1 - fee);
  const out = (poolQuote * xin) / (poolXrp + xin);
  return out / xrp;
}

const TIE_ORDER: Record<RouteName, number> = { clob: 0, amm: 1, path_find: 2 };

/** Cheapest for the taker: lowest price when buying XRP, highest when selling. Ties prefer CLOB. */
export function pickCheapest(quotes: RouteQuote[], side: Side): RouteQuote | null {
  const ok = quotes.filter((q) => q.price !== null && Number.isFinite(q.price) && (q.price as number) > 0);
  if (!ok.length) return null;
  return ok.sort((a, b) => {
    const d = side === "buy" ? (a.price as number) - (b.price as number) : (b.price as number) - (a.price as number);
    return d !== 0 ? d : TIE_ORDER[a.route] - TIE_ORDER[b.route];
  })[0];
}

export interface RouteCtx {
  client: XrplClientLike;
  quote: QuoteAsset;
  address: string | null;
}

async function safe(route: RouteName, fn: () => Promise<RouteQuote>): Promise<RouteQuote> {
  try {
    return await fn();
  } catch (e) {
    return { route, price: null, feeBps: 0, note: `error: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Quote CLOB, AMM and ripple_path_find for the same size. Each route fails independently. */
export async function quoteRoutes(ctx: RouteCtx, side: Side, xrp: number, refMid: number): Promise<RouteQuote[]> {
  const { client, quote, address } = ctx;
  const token = { currency: currencyCode(quote.currency), issuer: quote.issuer };

  const clob = safe("clob", async () => {
    const offers = await fetchBookOffers(client, quote, side, 50);
    const price = walkBook(offers, side, xrp);
    return { route: "clob", price, feeBps: 0, note: price === null ? "insufficient depth" : undefined };
  });

  const amm = safe("amm", async () => {
    const res = await client.request({ command: "amm_info", asset: { currency: "XRP" }, asset2: token });
    const a = res.result.amm;
    if (!a) return { route: "amm", price: null, feeBps: 0, note: "no AMM pool" };
    const pools = [a.amount, a.amount2] as XrplAmount[];
    const xrpPool = pools.find((p) => typeof p === "string");
    const tokPool = pools.find((p) => typeof p !== "string");
    const feeUnits = Number(a.trading_fee ?? 0);
    const price = ammPrice(side, xrp, amountValue(xrpPool), amountValue(tokPool), feeUnits);
    return { route: "amm", price, feeBps: feeUnits / 10, note: price === null ? "pool too small" : undefined };
  });

  const path = safe("path_find", async () => {
    if (!address) return { route: "path_find", price: null, feeBps: 0, note: "no account for path_find" };
    const base = { command: "ripple_path_find", source_account: address, destination_account: address };
    if (side === "buy") {
      const res = await client.request({ ...base, destination_amount: xrpDrops(xrp), source_currencies: [token] });
      const alt = res.result.alternatives?.[0];
      if (!alt) return { route: "path_find", price: null, feeBps: 0, note: "no path" };
      return { route: "path_find", price: amountValue(alt.source_amount) / xrp, feeBps: 0 };
    }
    const target = xrp * refMid;
    const res = await client.request({
      ...base,
      destination_amount: { ...token, value: target.toFixed(6) },
      source_currencies: [{ currency: "XRP" }],
    });
    const alt = res.result.alternatives?.[0];
    if (!alt) return { route: "path_find", price: null, feeBps: 0, note: "no path" };
    return { route: "path_find", price: target / amountValue(alt.source_amount), feeBps: 0 };
  });

  return Promise.all([clob, amm, path]);
}

export interface RouteDecision {
  ok: boolean;
  reason: string;
  route?: RouteName;
  /** Cost of the chosen route versus mid, in bps (positive = worse than mid). */
  deviationBps?: number;
  /** Extra venue fee to count in `gap > spread + fees` (AMM pool fee when AMM is the chosen route). */
  routeFeeBps: number;
  quotes: RouteQuote[];
}

/**
 * Fire-time cheapest-route check (pure over the quotes). OfferCreate crosses CLOB+AMM automatically
 * but cannot follow multi-hop paths, so: veto if path_find beats the best executable route by more
 * than `toleranceBps`, or if even the best route is worse than mid by more than `slippageBps`.
 */
export function judgeRoutes(quotes: RouteQuote[], side: Side, refMid: number, slippageBps: number, toleranceBps: number): RouteDecision {
  const fail = (reason: string): RouteDecision => ({ ok: false, reason, routeFeeBps: 0, quotes });
  const best = pickCheapest(quotes, side);
  if (!best) return fail("no route has enough liquidity for this size");
  const exec = pickCheapest(quotes.filter((q) => q.route !== "path_find"), side);
  if (!exec) return fail("only path_find has liquidity; OfferCreate cannot execute multi-hop paths");

  const p = exec.price as number;
  const bp = best.price as number;
  if (best.route === "path_find") {
    const improvement = side === "buy" ? (p / bp - 1) * 1e4 : (bp / p - 1) * 1e4;
    if (improvement > toleranceBps) {
      return fail(`path_find is ${improvement.toFixed(1)}bps cheaper than best executable route (${exec.route}) > ${toleranceBps}bps tolerance`);
    }
  }
  const deviationBps = side === "buy" ? (p / refMid - 1) * 1e4 : (1 - p / refMid) * 1e4;
  if (deviationBps > slippageBps) {
    return fail(`cheapest executable route ${exec.route} is ${deviationBps.toFixed(1)}bps worse than mid > ${slippageBps}bps slippage`);
  }
  return {
    ok: true,
    reason: `route ${exec.route} @ ${p.toFixed(5)} (${deviationBps.toFixed(1)}bps vs mid)`,
    route: exec.route,
    deviationBps,
    routeFeeBps: exec.route === "amm" ? exec.feeBps : 0,
    quotes,
  };
}
