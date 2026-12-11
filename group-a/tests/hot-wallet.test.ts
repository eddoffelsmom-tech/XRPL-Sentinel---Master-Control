/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, expect, it } from "vitest";
import { Wallet } from "xrpl";
import { TF_IMMEDIATE_OR_CANCEL } from "@/lib/sentinel/ladder";
import { DEFAULT_CONFIG } from "@/lib/sentinel/settings";
import { createHotWalletSigner, HotWalletSigner } from "@/lib/sentinel/signers/hot-wallet";
import type { Network } from "@/lib/sentinel/types";
import { fakeMarket, intent, mockClient } from "./helpers";

function make(opts: { network?: Network; allowMainnet?: boolean; batch?: boolean; codes?: string[]; market?: Parameters<typeof fakeMarket>[0]; ledger?: () => number } = {}) {
  const m = mockClient({ batch: opts.batch, codes: opts.codes, ledger: opts.ledger });
  const network = opts.network ?? "testnet";
  const signer = new HotWalletSigner({
    wallet: m.wallet,
    network,
    client: m.client,
    market: fakeMarket({ network, ...(opts.market ?? {}) }),
    allowMainnet: opts.allowMainnet ?? false,
    getConfig: async () => DEFAULT_CONFIG,
  });
  return { signer, m };
}

describe("HotWalletSigner", () => {
  it("refuses to be constructed for mainnet without SENTINEL_ALLOW_MAINNET", () => {
    expect(() => make({ network: "mainnet" })).toThrow(/SENTINEL_ALLOW_MAINNET/);
    expect(() => make({ network: "mainnet", allowMainnet: true })).not.toThrow();
  });

  it("refuses intents for another network", async () => {
    const { signer } = make();
    await expect(signer.execute(intent({ network: "devnet" }))).rejects.toThrow(/network/);
  });

  it("mainnet still needs intent.confirmMainnet", async () => {
    const { signer } = make({ network: "mainnet", allowMainnet: true });
    await expect(signer.execute(intent({ network: "mainnet" }))).rejects.toThrow(/confirmMainnet/);
  });

  it("swap = IOC OfferCreate priced from live mid ± slippage, LastLedgerSequence refreshed", async () => {
    const { signer, m } = make({ ledger: () => 7000 });
    const r = await signer.execute(intent({ side: "buy", xrp: 10, slippageBps: 20 }));
    expect(r.txHash).toBe("HASH1");
    const tx = m.signed[0];
    expect(tx.TransactionType).toBe("OfferCreate");
    expect(tx.Flags & TF_IMMEDIATE_OR_CANCEL).toBe(TF_IMMEDIATE_OR_CANCEL);
    expect(tx.TakerPays).toBe("10000000"); // receive 10 XRP
    expect(Number(tx.TakerGets.value)).toBeCloseTo(10 * 2 * 1.002, 5); // pay at most mid*(1+20bps)
    expect(tx.LastLedgerSequence).toBe(7020);
  });

  it("an unfilled IOC swap is reported as failure", async () => {
    const { signer } = make({ codes: ["tecKILLED"] });
    await expect(signer.execute(intent())).rejects.toThrow(/not filled/);
  });

  it("ladder uses a single Batch when BatchV1_1 is enabled", async () => {
    const { signer, m } = make();
    const r = await signer.execute(intent({ recipe: "ladder", rungs: 4, xrp: 40 }));
    expect(m.signed).toHaveLength(1);
    expect(m.signed[0].TransactionType).toBe("Batch");
    expect(r.detail).toMatch(/ladder via batch\/allOrNothing/);
    expect(r.detail).toMatch(/reserve impact 0.8 XRP/);
    expect(r.detail).not.toMatch(/NOTICE/);
  });

  it("ladder falls back to sequential OfferCreate and says so in the result", async () => {
    const { signer, m } = make({ market: { batchEnabled: async () => ({ enabled: false, detail: "BatchV1_1 NOT enabled" }) } });
    const r = await signer.execute(intent({ recipe: "ladder", rungs: 3, xrp: 30 }));
    expect(m.signed.map((t) => t.TransactionType)).toEqual(["OfferCreate", "OfferCreate", "OfferCreate"]);
    expect(r.detail).toMatch(/NOTICE/);
    expect(r.detail).toMatch(/SEQUENTIALLY/);
  });

  it("cancelAll cancels every open offer (panic path)", async () => {
    const { signer, m } = make({
      market: { openOffers: async () => [1, 2, 3].map((seq) => ({ seq, takerGets: "1", takerPays: "1" })) },
    });
    const r = await signer.cancelAll();
    expect(r.cancelled).toBe(3);
    expect(m.signed.map((t) => t.OfferSequence)).toEqual([1, 2, 3]);
  });

  it("cancelAll with nothing open signs nothing", async () => {
    const { signer, m } = make();
    expect((await signer.cancelAll()).cancelled).toBe(0);
    expect(m.signed).toHaveLength(0);
  });
});

describe("createHotWalletSigner", () => {
  it("needs a seed and a known network", async () => {
    await expect(createHotWalletSigner({} as any)).rejects.toThrow(/SEED/);
    const w = Wallet.generate();
    await expect(createHotWalletSigner({ SENTINEL_HOT_WALLET_SEED: w.seed, SENTINEL_NETWORK: "nope" } as any)).rejects.toThrow(/unknown/);
  });

  it("mainnet is refused without the env gate", async () => {
    const w = Wallet.generate();
    await expect(createHotWalletSigner({ SENTINEL_HOT_WALLET_SEED: w.seed, SENTINEL_NETWORK: "mainnet" } as any)).rejects.toThrow(/SENTINEL_ALLOW_MAINNET/);
  });

  it("never retains the seed or private key in anything serialisable", async () => {
    const w = Wallet.generate();
    const s = await createHotWalletSigner({ SENTINEL_HOT_WALLET_SEED: w.seed } as any);
    const dump = JSON.stringify(s, (_k, v) => (typeof v === "function" ? undefined : v));
    expect(dump).not.toContain(w.seed as string);
    expect(dump).not.toContain(w.privateKey);
    expect(s.address).toBe(w.address);
  });
});
