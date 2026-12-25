export interface Asset {
  currency: string;
  issuer?: string;
}

export const XRP: Asset = { currency: "XRP" };

export interface BookTop {
  bid: number | null;
  ask: number | null;
  mid: number | null;
  spreadBps: number | null;
  bidDepthQuote: number;
  askDepthQuote: number;
}

export interface AmmState {
  exists: boolean;
  amountQuote: number;
  spot: number | null;
  feeBps: number | null;
  frozen: boolean;
}

export interface IssuerInfo {
  domainSet: boolean;
  globalFreeze: boolean;
}

type Amount = string | { currency: string; issuer?: string; value: string };
type RpcMethod = "book_offers" | "amm_info" | "account_info";
type RpcResult = Record<string, unknown> & { status?: string; error?: string };

const ENDPOINTS = ["https://xrplcluster.com", "https://s1.ripple.com:51234", "https://s2.ripple.com:51234"];
let preferredEndpoint = 0;

async function rpc(method: RpcMethod, params: Record<string, unknown>): Promise<RpcResult> {
  let lastError: unknown;
  for (let offset = 0; offset < ENDPOINTS.length; offset++) {
    const endpointIndex = (preferredEndpoint + offset) % ENDPOINTS.length;
    try {
      const response = await fetch(ENDPOINTS[endpointIndex], {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ method, params: [params] }),
        signal: AbortSignal.timeout(7000),
        cache: "no-store",
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const json = (await response.json()) as { result?: RpcResult };
      if (!json.result) throw new Error("Missing XRPL result");
      preferredEndpoint = endpointIndex;
      return json.result;
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`XRPL ${method} failed: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
}

const assetSpec = (asset: Asset) => (asset.currency === "XRP" ? { currency: "XRP" } : { currency: asset.currency, issuer: asset.issuer });
const amountValue = (amount: Amount | undefined): number =>
  amount === undefined ? 0 : typeof amount === "string" ? Number(amount) / 1e6 : Number(amount.value);
const sameAsset = (amount: Amount, asset: Asset): boolean =>
  typeof amount === "string" ? asset.currency === "XRP" : amount.currency === asset.currency && (amount.issuer ?? "") === (asset.issuer ?? "");

interface RawOffer {
  TakerGets?: Amount;
  TakerPays?: Amount;
  taker_gets?: Amount;
  taker_pays?: Amount;
  taker_gets_funded?: Amount;
  taker_pays_funded?: Amount;
}

interface Level {
  price: number;
  quote: number;
}

function parseOffers(offers: RawOffer[], selling: boolean): Level[] {
  const levels: Level[] = [];
  for (const offer of offers) {
    const gets = amountValue(offer.taker_gets_funded ?? offer.TakerGets ?? offer.taker_gets);
    const pays = amountValue(offer.taker_pays_funded ?? offer.TakerPays ?? offer.taker_pays);
    const base = selling ? gets : pays;
    const quote = selling ? pays : gets;
    if (!(base > 0) || !(quote > 0)) continue;
    levels.push({ price: quote / base, quote });
  }
  return levels;
}

export async function bookTop(base: Asset, quote: Asset, depthBps: number): Promise<BookTop> {
  const [asksResult, bidsResult] = await Promise.all([
    rpc("book_offers", { taker_gets: assetSpec(base), taker_pays: assetSpec(quote), limit: 50 }),
    rpc("book_offers", { taker_gets: assetSpec(quote), taker_pays: assetSpec(base), limit: 50 }),
  ]);
  if (asksResult.status === "error" || bidsResult.status === "error") {
    throw new Error(`XRPL book_offers failed: ${asksResult.error ?? bidsResult.error ?? "unknown error"}`);
  }
  const asks = parseOffers((asksResult.offers as RawOffer[] | undefined) ?? [], true);
  const bids = parseOffers((bidsResult.offers as RawOffer[] | undefined) ?? [], false);
  const ask = asks.length ? Math.min(...asks.map((level) => level.price)) : null;
  const bid = bids.length ? Math.max(...bids.map((level) => level.price)) : null;
  if (ask === null || bid === null) {
    return { ask, bid, mid: null, spreadBps: null, bidDepthQuote: 0, askDepthQuote: 0 };
  }
  const mid = (ask + bid) / 2;
  const width = depthBps / 10_000;
  return {
    ask,
    bid,
    mid,
    spreadBps: bid >= ask ? 0 : ((ask - bid) / mid) * 10_000,
    askDepthQuote: asks.filter((level) => level.price <= mid * (1 + width)).reduce((total, level) => total + level.quote, 0),
    bidDepthQuote: bids.filter((level) => level.price >= mid * (1 - width)).reduce((total, level) => total + level.quote, 0),
  };
}

export async function ammInfo(base: Asset, quote: Asset): Promise<AmmState> {
  const result = await rpc("amm_info", { asset: assetSpec(base), asset2: assetSpec(quote) });
  if (result.status === "error") {
    if (result.error === "actNotFound" || result.error === "ammNotFound") {
      return { exists: false, amountQuote: 0, spot: null, feeBps: null, frozen: false };
    }
    throw new Error(`XRPL amm_info failed: ${result.error ?? "unknown error"}`);
  }
  const amm = result.amm as
    | { amount: Amount; amount2: Amount; trading_fee?: number; asset_frozen?: boolean; asset2_frozen?: boolean }
    | undefined;
  if (!amm) return { exists: false, amountQuote: 0, spot: null, feeBps: null, frozen: false };
  const baseFirst = sameAsset(amm.amount, base);
  const amountBase = amountValue(baseFirst ? amm.amount : amm.amount2);
  const amountQuote = amountValue(baseFirst ? amm.amount2 : amm.amount);
  return {
    exists: true,
    amountQuote,
    spot: amountBase > 0 ? amountQuote / amountBase : null,
    feeBps: amm.trading_fee !== undefined ? amm.trading_fee / 10 : null,
    frozen: Boolean(amm.asset_frozen || amm.asset2_frozen),
  };
}

export async function issuerInfo(account: string): Promise<IssuerInfo> {
  const result = await rpc("account_info", { account, ledger_index: "validated" });
  if (result.status === "error") {
    if (result.error === "actNotFound") return { domainSet: false, globalFreeze: false };
    throw new Error(`XRPL account_info failed: ${result.error ?? "unknown error"}`);
  }
  const accountData = result.account_data as { Flags?: number; Domain?: string } | undefined;
  return {
    domainSet: Boolean(accountData?.Domain),
    globalFreeze: ((accountData?.Flags ?? 0) & 0x00400000) !== 0,
  };
}
