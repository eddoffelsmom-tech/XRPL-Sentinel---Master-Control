/* eslint-disable @typescript-eslint/no-explicit-any */
import { vi } from "vitest";
import { BATCH_AMENDMENT_ID } from "@/lib/sentinel/ladder";
import type { AlertEvent, RiskLimits, SignalPayload, TradeIntent } from "@/lib/sentinel/types";
import type { MarketAccess, WalletLike, XrplClientLike } from "@/lib/sentinel/xrpl-types";

export const LIMITS: RiskLimits = {
  maxXrpPerTrade: 50,
  maxXrpPerDay: 200,
  maxTradesPerDay: 20,
  maxSlippageBps: 50,
  maxQuoteAgeS: 10,
  minFreeReserveXrp: 10,
  allowedNetworks: ["testnet", "devnet"],
  minRungs: 2,
  maxRungs: 8,
  allowMainnet: false,
};

export function intent(over: Partial<TradeIntent> = {}): TradeIntent {
  return {
    id: `i-${Math.random().toString(36).slice(2)}`,
    recipe: "swap",
    network: "testnet",
    side: "buy",
    xrp: 10,
    slippageBps: 20,
    quoteAgeS: 1,
    freeReserveAfterXrp: 50,
    origin: "manual",
    ...over,
  };
}

export const QUOTE = { currency: "RLUSD", issuer: "rISSUER" };

export function signal(over: Partial<SignalPayload> = {}): SignalPayload {
  return { direction: "up", gapBps: 60, leadBps: 40, dexMid: 2, spreadBps: 10, quoteAgeS: 1, ...over };
}

export function alertEv(over: Partial<AlertEvent> = {}): AlertEvent {
  return { id: 1, ts: Date.now(), kind: "gap", severity: "info", title: "gap", actionable: true, signal: signal(), ...over };
}

/** Tight 10bps book around 2.0 so a 60bps gap clears spread + fees. */
export function fakeMarket(over: Partial<MarketAccess> = {}): MarketAccess {
  return {
    network: "testnet",
    address: "rWALLET",
    quote: QUOTE,
    bookTop: vi.fn(async () => ({ bid: 1.999, ask: 2.001, mid: 2, spreadBps: 10, fetchedAt: Date.now() })),
    account: vi.fn(async () => ({
      balanceXrp: 111, ownerCount: 0, reserveBaseXrp: 1, reserveIncXrp: 0.2, freeXrp: 100, fetchedAt: Date.now(), synthetic: false,
    })),
    txFeeXrp: vi.fn(async () => 0.00001),
    openOffers: vi.fn(async () => []),
    batchEnabled: vi.fn(async () => ({ enabled: true, detail: "BatchV1_1 enabled" })),
    quoteRoutes: vi.fn(async (side) => [
      { route: "clob" as const, price: side === "buy" ? 2.001 : 1.999, feeBps: 0 },
      { route: "amm" as const, price: null, feeBps: 0, note: "no AMM pool" },
      { route: "path_find" as const, price: null, feeBps: 0 },
    ]),
    ...over,
  };
}

export interface MockClientOpts {
  batch?: boolean;
  ledger?: () => number;
  /** Result code per submit, in order; default tesSUCCESS. */
  codes?: string[];
  responses?: Record<string, (req: any) => any>;
  failLedgerEntry?: boolean;
}

export function mockClient(o: MockClientOpts = {}) {
  const requests: any[] = [];
  const signed: any[] = [];
  const blobs = new Map<string, any>();
  let submits = 0;
  let nextSeq = 100;
  const client: XrplClientLike = {
    isConnected: () => true,
    connect: async () => undefined,
    disconnect: async () => undefined,
    getLedgerIndex: async () => (o.ledger ? o.ledger() : 1000),
    request: vi.fn(async (req: any) => {
      requests.push(req);
      const custom = o.responses?.[req.command];
      if (custom) return { result: custom(req) };
      if (req.command === "ledger_entry") {
        if (o.failLedgerEntry) throw new Error("ledger_entry unavailable");
        return { result: { node: { Amendments: o.batch ? [BATCH_AMENDMENT_ID] : ["DEADBEEF"] } } };
      }
      if (req.command === "feature") throw new Error("not admin");
      return { result: {} };
    }) as any,
    autofill: (async (tx: any) => {
      const t = JSON.parse(JSON.stringify(tx));
      t.Fee = t.Fee ?? "12";
      t.Sequence = nextSeq++;
      if (t.TransactionType === "Batch") {
        for (const r of t.RawTransactions) r.RawTransaction.Sequence = nextSeq++;
      }
      return t;
    }) as any,
    submitAndWait: async (blob: string) => {
      const code = o.codes?.[submits] ?? "tesSUCCESS";
      submits++;
      return { result: { meta: { TransactionResult: code }, hash: blobs.get(blob)?.hash } };
    },
  };
  let n = 0;
  const wallet: WalletLike = {
    address: "rWALLET",
    sign: (tx) => {
      const id = ++n;
      const blob = `blob-${id}`;
      const rec = { tx: JSON.parse(JSON.stringify(tx)), hash: `HASH${id}` };
      blobs.set(blob, rec);
      signed.push(rec.tx);
      return { tx_blob: blob, hash: rec.hash };
    },
  };
  return { client, wallet, requests, signed, submitCount: () => submits };
}
