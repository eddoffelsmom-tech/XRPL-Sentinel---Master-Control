/**
 * Read-only XRPL access over public JSON-RPC (book_offers, amm_info, account_info).
 * No keys, no signing, no xrpl.js: this module can never move funds.
 */
export interface Asset {
  currency: string;
  issuer?: string;
}
export const XRP: Asset = { currency: "XRP" };

const ENDPOINTS = ["https://xrplcluster.com", "https://s1.ripple.com:51234", "https://s2.ripple.com:51234"];
let preferred = 0;

type Rpc = Record<string, unknown> & { status?: string; error?: string };

export async function xrplRpc(method: string, params: Record<string, unknown>, timeoutMs = 7000): Promise<Rpc> {
  let lastErr: unknown;
  for (let k = 0; k < ENDPOINTS.length; k++) {
    const idx = (preferred + k) % ENDPOINTS.length;
    try {
      const res = await fetch(ENDPOINTS[idx], {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, params: [params] }),
        signal: AbortSignal.timeout(timeoutMs),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as { result?: Rpc };
      if (!json.result) throw new Error("no result");
      preferred = idx;
      return json.result;
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`xrpl rpc ${method} failed: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

const spec = (a: Asset) => (a.currency === "XRP" ? { currency: "XRP" } : { currency: a.currency, issuer: a.issuer });

type Amount = string | { currency: string; issuer?: string; value: string };
export function amountValue(a: Amount | undefined): number {
  if (a === undefined) return 0;
  return typeof a === "string" ? Number(a) / 1e6 : Number(a.value);
}

export function sameAsset(a: Amount | undefined, asset: Asset): boolean {
  if (a === undefined) return false;
  if (typeof a === "string") return asset.currency === "XRP";
  return a.currency === asset.currency && (a.issuer ?? "") === (asset.issuer ?? "");
}

/** rippled returns ledger-style `TakerGets/TakerPays` (plus lowercase `*_funded`); accept both spellings. */
interface RawOffer {
  TakerGets?: Amount;
  TakerPays?: Amount;
  taker_gets?: Amount;
  taker_pays?: Amount;
  taker_gets_funded?: Amount;
  taker_pays_funded?: Amount;
}

export interface Level {
  price: number; // quote per base
  base: number;
  quote: number;
}

/** Convert raw offers into price levels. `selling` = true for asks (offers that sell base). */
export function parseOffers(offers: RawOffer[], selling: boolean): Level[] {
  const out: Level[] = [];
  for (const o of offers) {
    const gets = amountValue(o.taker_gets_funded ?? o.TakerGets ?? o.taker_gets);
    const pays = amountValue(o.taker_pays_funded ?? o.TakerPays ?? o.taker_pays);
    const base = selling ? gets : pays;
    const quote = selling ? pays : gets;
    if (!(base > 0) || !(quote > 0)) continue;
    out.push({ price: quote / base, base, quote });
  }
  return out;
}

export interface BookTop {
  bid: number | null;
  ask: number | null;
  mid: number | null;
  spreadBps: number | null;
  crossed: boolean;
  bidDepthQuote: number;
  askDepthQuote: number;
  bidOffers: number;
  askOffers: number;
  latencyMs: number;
  fetchedAt: number;
}

/** Pure: top-of-book + depth within `depthBps` of mid from parsed levels. */
export function summarizeBook(asks: Level[], bids: Level[], depthBps: number): Omit<BookTop, "latencyMs" | "fetchedAt"> {
  const ask = asks.length ? Math.min(...asks.map((l) => l.price)) : null;
  const bid = bids.length ? Math.max(...bids.map((l) => l.price)) : null;
  if (ask === null || bid === null) {
    return { bid, ask, mid: null, spreadBps: null, crossed: false, bidDepthQuote: 0, askDepthQuote: 0, bidOffers: bids.length, askOffers: asks.length };
  }
  const mid = (ask + bid) / 2;
  const crossed = bid >= ask;
  const w = depthBps / 1e4;
  const askDepthQuote = asks.filter((l) => l.price <= mid * (1 + w)).reduce((a, l) => a + l.quote, 0);
  const bidDepthQuote = bids.filter((l) => l.price >= mid * (1 - w)).reduce((a, l) => a + l.quote, 0);
  return {
    bid,
    ask,
    mid,
    spreadBps: crossed ? 0 : ((ask - bid) / mid) * 1e4,
    crossed,
    bidDepthQuote,
    askDepthQuote,
    bidOffers: bids.length,
    askOffers: asks.length,
  };
}

export async function bookTop(base: Asset, quote: Asset, opts: { limit?: number; depthBps?: number } = {}): Promise<BookTop> {
  const limit = opts.limit ?? 50;
  const t0 = Date.now();
  const [asksR, bidsR] = await Promise.all([
    xrplRpc("book_offers", { taker_gets: spec(base), taker_pays: spec(quote), limit }),
    xrplRpc("book_offers", { taker_gets: spec(quote), taker_pays: spec(base), limit }),
  ]);
  if (asksR.status === "error" || bidsR.status === "error") throw new Error(`book_offers error: ${asksR.error ?? bidsR.error}`);
  const asks = parseOffers((asksR.offers as RawOffer[]) ?? [], true);
  const bids = parseOffers((bidsR.offers as RawOffer[]) ?? [], false);
  const now = Date.now();
  return { ...summarizeBook(asks, bids, opts.depthBps ?? 100), latencyMs: now - t0, fetchedAt: now };
}

export interface AmmState {
  exists: boolean;
  amountBase: number;
  amountQuote: number;
  spot: number | null; // quote per base
  feeBps: number | null;
  frozen: boolean;
}

export async function ammInfo(base: Asset, quote: Asset): Promise<AmmState> {
  const r = await xrplRpc("amm_info", { asset: spec(base), asset2: spec(quote) });
  if (r.status === "error") {
    if (r.error === "actNotFound" || r.error === "ammNotFound") {
      return { exists: false, amountBase: 0, amountQuote: 0, spot: null, feeBps: null, frozen: false };
    }
    throw new Error(`amm_info error: ${r.error}`);
  }
  const amm = r.amm as { amount: Amount; amount2: Amount; trading_fee?: number; asset_frozen?: boolean; asset2_frozen?: boolean } | undefined;
  if (!amm) return { exists: false, amountBase: 0, amountQuote: 0, spot: null, feeBps: null, frozen: false };
  // Match by asset rather than trusting field order.
  const baseFirst = sameAsset(amm.amount, base);
  const amountBase = amountValue(baseFirst ? amm.amount : amm.amount2);
  const amountQuote = amountValue(baseFirst ? amm.amount2 : amm.amount);
  return {
    exists: true,
    amountBase,
    amountQuote,
    spot: amountBase > 0 ? amountQuote / amountBase : null,
    feeBps: amm.trading_fee !== undefined ? amm.trading_fee / 10 : null, // trading_fee is 1/100000
    frozen: Boolean(amm.asset_frozen || amm.asset2_frozen),
  };
}

export interface IssuerInfo {
  exists: boolean;
  domainSet: boolean;
  globalFreeze: boolean;
}
const LSF_GLOBAL_FREEZE = 0x00400000;

export async function issuerInfo(account: string): Promise<IssuerInfo> {
  const r = await xrplRpc("account_info", { account, ledger_index: "validated" });
  if (r.status === "error") {
    if (r.error === "actNotFound") return { exists: false, domainSet: false, globalFreeze: false };
    throw new Error(`account_info error: ${r.error}`);
  }
  const d = r.account_data as { Flags?: number; Domain?: string } | undefined;
  return {
    exists: Boolean(d),
    domainSet: Boolean(d?.Domain),
    globalFreeze: ((d?.Flags ?? 0) & LSF_GLOBAL_FREEZE) !== 0,
  };
}
