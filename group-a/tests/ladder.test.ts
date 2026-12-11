/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import {
  BATCH_AMENDMENT_ID,
  BATCH_FLAGS,
  buildBatchTx,
  buildLadderPlan,
  cancelOffers,
  checkBatchEnabled,
  executeLadder,
  offerCreateTx,
  TF_IMMEDIATE_OR_CANCEL,
  TF_INNER_BATCH_TXN,
} from "@/lib/sentinel/ladder";
import { mockClient, QUOTE } from "./helpers";

const env = { reserveIncXrp: 0.2, feeXrp: 0.00001 };
const plan = (over = {}) => buildLadderPlan({ side: "buy", totalXrp: 40, rungs: 4, mid: 2, stepBps: 10, ...over }, env);

describe("ladder plan", () => {
  it("splits size exactly and walks away from mid", () => {
    const p = plan();
    expect(p.rungs.map((r) => r.xrp)).toEqual([10, 10, 10, 10]);
    expect(p.rungs[0].price).toBeCloseTo(2 * (1 - 0.001));
    expect(p.rungs[3].price).toBeCloseTo(2 * (1 - 0.004));
    const s = plan({ side: "sell" });
    expect(s.rungs[0].price).toBeGreaterThan(2);
    expect(s.rungs[3].price).toBeGreaterThan(s.rungs[0].price);
  });

  it("remainder lands on the last rung (no dust lost)", () => {
    const p = plan({ totalXrp: 10, rungs: 3 });
    expect(p.rungs.reduce((s, r) => s + r.xrp, 0)).toBeCloseTo(10, 6);
  });

  it("pre-flight summary: avg price, slippage vs mid (sign), reserve impact, fees", () => {
    const b = plan();
    expect(b.avgPrice).toBeCloseTo(b.totalQuote / 40);
    expect(b.slippageVsMidBps).toBeLessThan(0); // passive buys below mid = price improvement
    expect(plan({ side: "sell" }).slippageVsMidBps).toBeLessThan(0);
    expect(b.reserveImpactXrp).toBeCloseTo(0.8);
    expect(b.feeXrpBatch).toBeCloseTo(6 * 0.00001, 8);
    expect(b.feeXrpSequential).toBeCloseTo(4 * 0.00001, 8);
  });

  it("rejects 1 or 9 rungs and non-positive inputs", () => {
    expect(() => plan({ rungs: 1 })).toThrow();
    expect(() => plan({ rungs: 9 })).toThrow();
    expect(() => plan({ mid: 0 })).toThrow();
  });
});

describe("OfferCreate / Batch construction", () => {
  it("buy gives tokens and receives XRP; sell is the mirror", () => {
    const b = offerCreateTx("rA", "buy", 5, 10, QUOTE);
    expect(b.TakerPays).toBe("5000000");
    expect(b.TakerGets).toMatchObject({ issuer: "rISSUER", value: "10.000000" });
    const s = offerCreateTx("rA", "sell", 5, 10, QUOTE);
    expect(s.TakerGets).toBe("5000000");
    expect(s.TakerPays).toMatchObject({ value: "10.000000" });
  });

  it("inner txs have Fee 0, empty SigningPubKey, tfInnerBatchTxn; outer carries the mode flag", () => {
    const tx = buildBatchTx(plan(), "rA", QUOTE, "allOrNothing");
    expect(tx.TransactionType).toBe("Batch");
    expect(tx.Flags).toBe(BATCH_FLAGS.allOrNothing);
    expect(tx.RawTransactions).toHaveLength(4);
    for (const r of tx.RawTransactions) {
      expect(r.RawTransaction.Fee).toBe("0");
      expect(r.RawTransaction.SigningPubKey).toBe("");
      expect(r.RawTransaction.Flags & TF_INNER_BATCH_TXN).toBe(TF_INNER_BATCH_TXN);
      expect(r.RawTransaction.Flags & TF_IMMEDIATE_OR_CANCEL).toBe(0);
    }
  });

  it("onlyOne makes rungs IOC and tries the best price first", () => {
    const p = plan();
    const tx = buildBatchTx(p, "rA", QUOTE, "onlyOne");
    expect(tx.Flags).toBe(BATCH_FLAGS.onlyOne);
    expect(tx.RawTransactions[0].RawTransaction.Flags & TF_IMMEDIATE_OR_CANCEL).toBe(TF_IMMEDIATE_OR_CANCEL);
    // buy: best price = lowest = farthest rung, listed first
    expect(Number(tx.RawTransactions[0].RawTransaction.TakerGets.value)).toBeCloseTo(p.rungs[3].quote);
  });

  it("amendment id is the live BatchV1_1 id (verified against testnet/devnet)", () => {
    expect(BATCH_AMENDMENT_ID).toBe("9F287AED3CDB50A7BD1ACEC24296A30C9B5230CCD136219317AC790E3B884377");
  });
});

describe("checkBatchEnabled", () => {
  it("true only when BatchV1_1 is in the ledger's Amendments object", async () => {
    expect((await checkBatchEnabled(mockClient({ batch: true }).client)).enabled).toBe(true);
    expect((await checkBatchEnabled(mockClient({ batch: false }).client)).enabled).toBe(false);
  });
  it("falls back to the feature RPC, then fails closed with an explanation", async () => {
    const viaFeature = mockClient({
      failLedgerEntry: true,
      responses: { feature: () => ({ [BATCH_AMENDMENT_ID]: { enabled: true, name: "BatchV1_1" } }) },
    });
    expect((await checkBatchEnabled(viaFeature.client)).enabled).toBe(true);
    const none = await checkBatchEnabled(mockClient({ failLedgerEntry: true }).client);
    expect(none.enabled).toBe(false);
    expect(none.detail).toMatch(/could not verify/);
  });
});

describe("executeLadder", () => {
  const avail = (enabled: boolean) => ({ enabled, detail: enabled ? "BatchV1_1 enabled" : "BatchV1_1 NOT enabled" });
  const opts = (enabled: boolean, extra = {}) => ({ quote: QUOTE, batchMode: "allOrNothing" as const, lastLedgerOffset: 20, batchAvailable: avail(enabled), ...extra });

  it("batch path: ONE submit, LastLedgerSequence refreshed from the current ledger", async () => {
    let ledger = 5000;
    const m = mockClient({ ledger: () => ledger });
    ledger = 5123; // moved since planning
    const r = await executeLadder(m.client, m.wallet, plan(), opts(true));
    expect(r.mode).toBe("batch");
    expect(r.notice).toBeUndefined();
    expect(m.submitCount()).toBe(1);
    expect(m.signed[0].TransactionType).toBe("Batch");
    expect(m.signed[0].LastLedgerSequence).toBe(5143);
    expect(r.lastLedgerSequence).toBe(5143);
    expect(r.offerSequences).toHaveLength(4);
  });

  it("falls back to sequential with an explicit user-visible notice", async () => {
    const m = mockClient();
    const r = await executeLadder(m.client, m.wallet, plan(), opts(false));
    expect(r.mode).toBe("sequential");
    expect(r.notice).toMatch(/SEQUENTIALLY/);
    expect(r.notice).toMatch(/NOT atomic/);
    expect(m.submitCount()).toBe(4);
    expect(m.signed.every((t) => t.TransactionType === "OfferCreate")).toBe(true);
  });

  it("sequential failure rolls back already-placed rungs with OfferCancel", async () => {
    const m = mockClient({ codes: ["tesSUCCESS", "tesSUCCESS", "tecUNFUNDED_OFFER"] });
    await expect(executeLadder(m.client, m.wallet, plan(), opts(false))).rejects.toThrow(/rolled back 2\/2/);
    const cancels = m.signed.filter((t) => t.TransactionType === "OfferCancel");
    expect(cancels).toHaveLength(2);
    expect(cancels.map((c) => c.OfferSequence)).toEqual([100, 101]);
  });

  it("a failed Batch throws (nothing assumed placed)", async () => {
    const m = mockClient({ codes: ["tecUNFUNDED_OFFER"] });
    await expect(executeLadder(m.client, m.wallet, plan(), opts(true))).rejects.toThrow(/Batch failed: tecUNFUNDED_OFFER/);
  });
});

describe("cancelOffers", () => {
  it("is independent per offer; tecNO_ENTRY counts as done; failures are reported", async () => {
    const m = mockClient({ codes: ["tesSUCCESS", "tecNO_ENTRY", "tecINTERNAL", "tesSUCCESS"] });
    const r = await cancelOffers(m.client, m.wallet, [1, 2, 3, 4], 20);
    expect(r.cancelled).toBe(3);
    expect(r.failed).toEqual([3]);
    expect(m.signed.map((t) => t.OfferSequence)).toEqual([1, 2, 3, 4]);
  });
});
