/* eslint-disable @typescript-eslint/no-explicit-any */
import { Client } from "xrpl";
import { checkBatchEnabled } from "./ladder";
import { bestPrice, fetchBookOffers, quoteRoutes } from "./routing";
import type { Network, QuoteAsset, Side } from "./types";
import type { AccountSnapshot, BookTop, MarketAccess, OpenOffer, RouteQuote, XrplClientLike } from "./xrpl-types";

export const NETWORK_URLS: Record<Network, string> = {
  testnet: "wss://s.altnet.rippletest.net:51233",
  devnet: "wss://s.devnet.rippletest.net:51233",
  mainnet: "wss://xrplcluster.com",
};

export function adaptClient(c: Client): XrplClientLike {
  return {
    isConnected: () => c.isConnected(),
    connect: () => c.connect(),
    disconnect: () => c.disconnect(),
    request: (r) => c.request(r as any) as any,
    autofill: (tx) => c.autofill(tx as any) as any,
    submitAndWait: (b) => c.submitAndWait(b) as any,
    getLedgerIndex: () => c.getLedgerIndex(),
  };
}

export interface MarketOptions {
  client: XrplClientLike;
  network: Network;
  /** Account to read reserves/offers for. Null → synthetic (dry-run) account numbers. */
  address: string | null;
  quote: QuoteAsset;
  assumedFreeXrp?: number;
  now?: () => number;
}

/** Read-only market/account access over an XRPL client. Never signs. */
export class XrplMarket implements MarketAccess {
  readonly network: Network;
  readonly address: string | null;
  readonly quote: QuoteAsset;
  private client: XrplClientLike;
  private assumedFree: number;
  private now: () => number;
  private batchCache: { at: number; v: { enabled: boolean; detail: string } } | null = null;

  constructor(o: MarketOptions) {
    this.client = o.client;
    this.network = o.network;
    this.address = o.address;
    this.quote = o.quote;
    this.assumedFree = o.assumedFreeXrp ?? 100;
    this.now = o.now ?? Date.now;
  }

  async ensureConnected(): Promise<void> {
    if (!this.client.isConnected()) await this.client.connect();
  }

  async bookTop(): Promise<BookTop> {
    await this.ensureConnected();
    const [asks, bids] = await Promise.all([
      fetchBookOffers(this.client, this.quote, "buy", 20),
      fetchBookOffers(this.client, this.quote, "sell", 20),
    ]);
    const ask = bestPrice(asks, "buy");
    const bid = bestPrice(bids, "sell");
    const mid = ask !== null && bid !== null ? (ask + bid) / 2 : null;
    const spreadBps = ask !== null && bid !== null && mid ? ((ask - bid) / mid) * 1e4 : null;
    return { bid, ask, mid, spreadBps, fetchedAt: this.now() };
  }

  async account(): Promise<AccountSnapshot> {
    const fetchedAt = this.now();
    if (!this.address) {
      return {
        balanceXrp: this.assumedFree + 1,
        ownerCount: 0,
        reserveBaseXrp: 1,
        reserveIncXrp: 0.2,
        freeXrp: this.assumedFree,
        fetchedAt,
        synthetic: true,
      };
    }
    await this.ensureConnected();
    const [acct, srv] = await Promise.all([
      this.client.request({ command: "account_info", account: this.address, ledger_index: "current" }),
      this.client.request({ command: "server_info" }),
    ]);
    const balanceXrp = Number(acct.result.account_data.Balance) / 1e6;
    const ownerCount = Number(acct.result.account_data.OwnerCount ?? 0);
    const vl = srv.result?.info?.validated_ledger ?? {};
    const reserveBaseXrp = Number(vl.reserve_base_xrp ?? 1);
    const reserveIncXrp = Number(vl.reserve_inc_xrp ?? 0.2);
    return {
      balanceXrp,
      ownerCount,
      reserveBaseXrp,
      reserveIncXrp,
      freeXrp: balanceXrp - reserveBaseXrp - ownerCount * reserveIncXrp,
      fetchedAt,
      synthetic: false,
    };
  }

  async txFeeXrp(): Promise<number> {
    await this.ensureConnected();
    const r = await this.client.request({ command: "fee" });
    const d = r.result?.drops ?? {};
    return Math.max(Number(d.open_ledger_fee ?? 10), Number(d.base_fee ?? 10)) / 1e6;
  }

  async openOffers(): Promise<OpenOffer[]> {
    if (!this.address) return [];
    await this.ensureConnected();
    const out: OpenOffer[] = [];
    let marker: unknown;
    for (let page = 0; page < 10; page++) {
      const r = await this.client.request({ command: "account_offers", account: this.address, limit: 200, ...(marker ? { marker } : {}) });
      for (const o of r.result.offers ?? []) out.push({ seq: o.seq, takerGets: o.taker_gets, takerPays: o.taker_pays });
      marker = r.result.marker;
      if (!marker) break;
    }
    return out;
  }

  async batchEnabled() {
    const t = this.now();
    if (this.batchCache && t - this.batchCache.at < 5 * 60_000) return this.batchCache.v;
    await this.ensureConnected();
    const v = await checkBatchEnabled(this.client);
    // Only cache positive answers for long; a failed check is retried soon.
    this.batchCache = { at: v.enabled ? t : t - 4.5 * 60_000, v };
    return v;
  }

  async quoteRoutes(side: Side, xrp: number, refMid: number): Promise<RouteQuote[]> {
    await this.ensureConnected();
    return quoteRoutes({ client: this.client, quote: this.quote, address: this.address }, side, xrp, refMid);
  }
}

export function createXrplMarket(opts: {
  network: Network;
  address: string | null;
  quote: QuoteAsset;
  assumedFreeXrp?: number;
}): { market: XrplMarket; client: XrplClientLike } {
  const client = adaptClient(new Client(NETWORK_URLS[opts.network]));
  return { market: new XrplMarket({ ...opts, client }), client };
}
