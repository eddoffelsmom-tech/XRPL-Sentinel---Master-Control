/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash } from "node:crypto";
import { iouAmount, xrpDrops } from "./routing";
import type { QuoteAsset, Side } from "./types";
import type { WalletLike, XrplClientLike } from "./xrpl-types";

// XRPL transaction flag values (stable protocol constants).
export const TF_IMMEDIATE_OR_CANCEL = 0x00020000;
export const TF_INNER_BATCH_TXN = 0x40000000;
export const BATCH_FLAGS = { allOrNothing: 0x00010000, onlyOne: 0x00020000 } as const;
export type BatchMode = keyof typeof BATCH_FLAGS;

/**
 * The live amendment is BatchV1_1 (XLS-56 redesign). The original `Batch` amendment never activated
 * on mainnet (authorization bug) so an enabled legacy `Batch` is NOT sufficient.
 */
export const BATCH_AMENDMENT_NAME = "BatchV1_1";
export const BATCH_AMENDMENT_ID = createHash("sha512").update(BATCH_AMENDMENT_NAME).digest("hex").slice(0, 64).toUpperCase();
const AMENDMENTS_OBJECT_INDEX = "7DB0788C020F02780A673DC74757F23823FA3014C1866E72CC4CD8B226CD6EF4";

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

export interface LadderRung {
  index: number;
  price: number; // quote per XRP
  xrp: number;
  quote: number;
}

export interface LadderPlan {
  side: Side;
  mid: number;
  rungs: LadderRung[];
  totalXrp: number;
  totalQuote: number;
  avgPrice: number;
  /** Signed distance of avg price from mid in the aggressive direction: >0 worse than mid, <0 price improvement. */
  slippageVsMidBps: number;
  /** Each resting offer locks one owner reserve until filled/cancelled. */
  reserveImpactXrp: number;
  feeXrpBatch: number;
  feeXrpSequential: number;
}

export interface LadderParams {
  side: Side;
  totalXrp: number;
  rungs: number;
  mid: number;
  stepBps: number;
  /** Distance of the first rung from mid (default = stepBps). */
  startOffsetBps?: number;
}

export function buildLadderPlan(p: LadderParams, env: { reserveIncXrp: number; feeXrp: number }): LadderPlan {
  if (!Number.isInteger(p.rungs) || p.rungs < 2 || p.rungs > 8) throw new Error(`ladder needs 2–8 rungs, got ${p.rungs}`);
  if (!(p.totalXrp > 0) || !(p.mid > 0) || !(p.stepBps > 0)) throw new Error("ladder needs positive size, mid and step");

  const per = round6(p.totalXrp / p.rungs);
  const start = p.startOffsetBps ?? p.stepBps;
  const rungs: LadderRung[] = [];
  for (let i = 0; i < p.rungs; i++) {
    const xrp = i < p.rungs - 1 ? per : round6(p.totalXrp - per * (p.rungs - 1));
    const off = (start + p.stepBps * i) / 1e4;
    const price = p.side === "buy" ? p.mid * (1 - off) : p.mid * (1 + off);
    rungs.push({ index: i, price, xrp, quote: round6(xrp * price) });
  }
  const totalQuote = round6(rungs.reduce((s, r) => s + r.quote, 0));
  const avgPrice = totalQuote / p.totalXrp;
  return {
    side: p.side,
    mid: p.mid,
    rungs,
    totalXrp: p.totalXrp,
    totalQuote,
    avgPrice,
    slippageVsMidBps: p.side === "buy" ? (avgPrice / p.mid - 1) * 1e4 : (1 - avgPrice / p.mid) * 1e4,
    reserveImpactXrp: round6(p.rungs * env.reserveIncXrp),
    feeXrpBatch: round6((p.rungs + 2) * env.feeXrp),
    feeXrpSequential: round6(p.rungs * env.feeXrp),
  };
}

export function summarizePlan(plan: LadderPlan, quote: QuoteAsset): string {
  return (
    `${plan.side} ${plan.totalXrp} XRP in ${plan.rungs.length} rungs ` +
    `[${plan.rungs[0].price.toFixed(5)} … ${plan.rungs[plan.rungs.length - 1].price.toFixed(5)} ${quote.currency}], ` +
    `avg ${plan.avgPrice.toFixed(5)} (${plan.slippageVsMidBps >= 0 ? "+" : ""}${plan.slippageVsMidBps.toFixed(1)}bps vs mid ${plan.mid.toFixed(5)}), ` +
    `reserve impact ${plan.reserveImpactXrp} XRP, fee ≈ ${plan.feeXrpBatch} XRP (batch) / ${plan.feeXrpSequential} XRP (sequential)`
  );
}

/** `onlyOne` = first rung that fills wins, so try the best price for us first (farthest from mid). */
export function orderedRungs(plan: LadderPlan, mode: BatchMode): LadderRung[] {
  return mode === "onlyOne" ? [...plan.rungs].reverse() : plan.rungs;
}

export function offerCreateTx(
  account: string,
  side: Side,
  xrp: number,
  quoteAmount: number,
  quote: QuoteAsset,
  flags = 0,
): Record<string, any> {
  const x = xrpDrops(xrp);
  const q = iouAmount(quoteAmount, quote);
  // TakerGets = what the offer owner GIVES; TakerPays = what the owner RECEIVES.
  return side === "buy"
    ? { TransactionType: "OfferCreate", Account: account, Flags: flags, TakerGets: q, TakerPays: x }
    : { TransactionType: "OfferCreate", Account: account, Flags: flags, TakerGets: x, TakerPays: q };
}

/**
 * Batch tx for a ladder. `onlyOne` makes every rung IOC (best price first) so "first rung that fills
 * wins"; `allOrNothing` places resting offers that all succeed or none do.
 * Also the documented Xaman fallback: this JSON (plus Sequence) is a valid `txjson` for a Xaman
 * sign request — but Xaman needs the Batch Account + Sequence fixed first and Xaman ≥ 5.4.0.
 */
export function buildBatchTx(
  plan: LadderPlan,
  account: string,
  quote: QuoteAsset,
  mode: BatchMode,
  sequence?: number,
): Record<string, any> {
  const rungFlags = TF_INNER_BATCH_TXN | (mode === "onlyOne" ? TF_IMMEDIATE_OR_CANCEL : 0);
  const rungs = orderedRungs(plan, mode);
  return {
    TransactionType: "Batch",
    Account: account,
    Flags: BATCH_FLAGS[mode],
    ...(sequence !== undefined ? { Sequence: sequence } : {}),
    RawTransactions: rungs.map((r) => ({
      RawTransaction: { ...offerCreateTx(account, plan.side, r.xrp, r.quote, quote, rungFlags), Fee: "0", SigningPubKey: "" },
    })),
  };
}

export async function checkBatchEnabled(client: XrplClientLike): Promise<{ enabled: boolean; detail: string }> {
  try {
    const res = await client.request({ command: "ledger_entry", index: AMENDMENTS_OBJECT_INDEX, ledger_index: "validated" });
    const list: string[] = res.result?.node?.Amendments ?? [];
    const enabled = list.includes(BATCH_AMENDMENT_ID);
    return { enabled, detail: `${BATCH_AMENDMENT_NAME} ${enabled ? "enabled" : "NOT enabled"} (ledger_entry/Amendments)` };
  } catch (e1) {
    try {
      const res = await client.request({ command: "feature", feature: BATCH_AMENDMENT_NAME });
      const entry = res.result?.[BATCH_AMENDMENT_ID] ?? Object.values(res.result ?? {})[0];
      const enabled = (entry as any)?.enabled === true;
      return { enabled, detail: `${BATCH_AMENDMENT_NAME} ${enabled ? "enabled" : "NOT enabled"} (feature rpc)` };
    } catch {
      return { enabled: false, detail: `could not verify ${BATCH_AMENDMENT_NAME}: ${e1 instanceof Error ? e1.message : String(e1)}` };
    }
  }
}

export interface SubmitOutcome {
  hash: string;
  code: string;
  lastLedgerSequence: number;
  prepared: Record<string, any>;
}

/** Autofill, refresh LastLedgerSequence from the CURRENT ledger, sign, submit and wait. */
export async function signAndSubmit(
  client: XrplClientLike,
  wallet: WalletLike,
  tx: Record<string, any>,
  lastLedgerOffset: number,
): Promise<SubmitOutcome> {
  const prepared = await client.autofill(tx);
  const ledger = await client.getLedgerIndex();
  prepared.LastLedgerSequence = ledger + lastLedgerOffset;
  const signed = wallet.sign(prepared);
  const res = await client.submitAndWait(signed.tx_blob);
  const code: string = res.result?.meta?.TransactionResult ?? res.result?.engine_result ?? "unknown";
  return { hash: signed.hash, code, lastLedgerSequence: prepared.LastLedgerSequence, prepared };
}

export interface LadderResult {
  mode: "batch" | "sequential";
  batchMode?: BatchMode;
  /** User-visible notice when something other than the ideal path was taken. */
  notice?: string;
  txHashes: string[];
  offerSequences: number[];
  lastLedgerSequence: number | null;
  rolledBack?: boolean;
}

export async function executeLadder(
  client: XrplClientLike,
  wallet: WalletLike,
  plan: LadderPlan,
  opts: { quote: QuoteAsset; batchMode: BatchMode; lastLedgerOffset: number; batchAvailable: { enabled: boolean; detail: string } },
): Promise<LadderResult> {
  if (opts.batchAvailable.enabled) {
    const tx = buildBatchTx(plan, wallet.address, opts.quote, opts.batchMode);
    const out = await signAndSubmit(client, wallet, tx, opts.lastLedgerOffset);
    if (out.code !== "tesSUCCESS") throw new Error(`Batch failed: ${out.code}`);
    const seqs = (out.prepared.RawTransactions as any[]).map((r) => r.RawTransaction.Sequence as number);
    return {
      mode: "batch",
      batchMode: opts.batchMode,
      txHashes: [out.hash],
      offerSequences: seqs,
      lastLedgerSequence: out.lastLedgerSequence,
    };
  }

  const notice =
    `NOTICE: ${opts.batchAvailable.detail}. Placing ${plan.rungs.length} offers SEQUENTIALLY — this is NOT atomic. ` +
    `If a rung fails, already-placed rungs are cancelled (rollback).`;
  const hashes: string[] = [];
  const seqs: number[] = [];
  let lastLL: number | null = null;
  const flags = opts.batchMode === "onlyOne" ? TF_IMMEDIATE_OR_CANCEL : 0;
  for (const r of orderedRungs(plan, opts.batchMode)) {
    try {
      const out = await signAndSubmit(client, wallet, offerCreateTx(wallet.address, plan.side, r.xrp, r.quote, opts.quote, flags), opts.lastLedgerOffset);
      lastLL = out.lastLedgerSequence;
      if (out.code === "tecKILLED" && opts.batchMode === "onlyOne") continue; // IOC rung found nothing; try next
      if (out.code !== "tesSUCCESS") throw new Error(`rung ${r.index + 1} failed: ${out.code}`);
      hashes.push(out.hash);
      seqs.push(out.prepared.Sequence);
      if (opts.batchMode === "onlyOne") break;
    } catch (e) {
      if (seqs.length) {
        const c = await cancelOffers(client, wallet, seqs, opts.lastLedgerOffset);
        throw new Error(`${e instanceof Error ? e.message : String(e)}; rolled back ${c.cancelled}/${seqs.length} offers. ${notice}`);
      }
      throw new Error(`${e instanceof Error ? e.message : String(e)}. ${notice}`);
    }
  }
  if (opts.batchMode === "onlyOne" && !hashes.length) throw new Error(`no rung filled (IOC). ${notice}`);
  return { mode: "sequential", batchMode: opts.batchMode, notice, txHashes: hashes, offerSequences: seqs, lastLedgerSequence: lastLL };
}

/** Independent OfferCancels (one failure never blocks the rest — this is also the panic path). */
export async function cancelOffers(
  client: XrplClientLike,
  wallet: WalletLike,
  sequences: number[],
  lastLedgerOffset: number,
): Promise<{ cancelled: number; failed: number[]; txHashes: string[] }> {
  let cancelled = 0;
  const failed: number[] = [];
  const txHashes: string[] = [];
  for (const seq of sequences) {
    try {
      const out = await signAndSubmit(
        client,
        wallet,
        { TransactionType: "OfferCancel", Account: wallet.address, OfferSequence: seq },
        lastLedgerOffset,
      );
      // tecNO_ENTRY = already gone (filled/cancelled): the goal state is reached.
      if (out.code === "tesSUCCESS" || out.code === "tecNO_ENTRY") {
        cancelled++;
        txHashes.push(out.hash);
      } else failed.push(seq);
    } catch {
      failed.push(seq);
    }
  }
  return { cancelled, failed, txHashes };
}
