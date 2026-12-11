/* eslint-disable @typescript-eslint/no-explicit-any */
import type { Network, QuoteAsset, Side } from "./types";

/** Minimal surface of xrpl.Client we depend on — lets tests inject a mock without the network. */
export interface XrplClientLike {
  isConnected(): boolean;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  request(req: Record<string, any>): Promise<{ result: any }>;
  autofill<T extends Record<string, any>>(tx: T): Promise<T>;
  submitAndWait(blob: string): Promise<{ result: any }>;
  getLedgerIndex(): Promise<number>;
}

export interface WalletLike {
  address: string;
  sign(tx: Record<string, any>): { tx_blob: string; hash: string };
}

export type XrplAmount = string | { currency: string; issuer?: string; value: string };

export interface BookOffer {
  TakerGets: XrplAmount;
  TakerPays: XrplAmount;
  taker_gets_funded?: XrplAmount;
  taker_pays_funded?: XrplAmount;
}

export interface BookTop {
  bid: number | null;
  ask: number | null;
  mid: number | null;
  spreadBps: number | null;
  fetchedAt: number;
}

export interface AccountSnapshot {
  balanceXrp: number;
  ownerCount: number;
  reserveBaseXrp: number;
  reserveIncXrp: number;
  freeXrp: number;
  fetchedAt: number;
  /** True when no real account is attached (dry-run assumed values). */
  synthetic: boolean;
}

export interface OpenOffer {
  seq: number;
  takerGets: XrplAmount;
  takerPays: XrplAmount;
}

export type RouteName = "clob" | "amm" | "path_find";

export interface RouteQuote {
  route: RouteName;
  /** Effective quote-per-XRP price for the requested size, or null if unavailable. */
  price: number | null;
  /** Route-specific trading fee in bps (AMM pool fee); already reflected in `price`. */
  feeBps: number;
  note?: string;
}

/** Read-only market/account access shared by signers and organs. No signing capability. */
export interface MarketAccess {
  network: Network;
  address: string | null;
  quote: QuoteAsset;
  bookTop(): Promise<BookTop>;
  account(): Promise<AccountSnapshot>;
  txFeeXrp(): Promise<number>;
  openOffers(): Promise<OpenOffer[]>;
  batchEnabled(): Promise<{ enabled: boolean; detail: string }>;
  quoteRoutes(side: Side, xrp: number, refMid: number): Promise<RouteQuote[]>;
}
