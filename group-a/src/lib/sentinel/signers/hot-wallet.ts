import { Client, Wallet } from "xrpl";
import { buildLadderPlan, cancelOffers, executeLadder, offerCreateTx, signAndSubmit, summarizePlan, TF_IMMEDIATE_OR_CANCEL } from "../ladder";
import { adaptClient, NETWORK_URLS, XrplMarket } from "../market";
import type { Signer } from "../signers";
import { getConfig, type SentinelConfig } from "../settings";
import type { Network, TradeIntent } from "../types";
import type { MarketAccess, WalletLike, XrplClientLike } from "../xrpl-types";

export interface HotWalletOptions {
  wallet: WalletLike;
  network: Network;
  client: XrplClientLike;
  market: MarketAccess & { ensureConnected?: () => Promise<void> };
  getConfig?: () => Promise<SentinelConfig>;
  allowMainnet: boolean;
}

/**
 * Signs with a locally held key. The key is read from the environment ONCE at construction and only
 * the derived Wallet object is retained — never stored in settings, logs or the audit trail.
 * Only the ExecutionGateway may call execute()/cancelAll().
 */
export class HotWalletSigner implements Signer {
  readonly kind = "hot_wallet" as const;
  readonly live = true;
  readonly network: Network;
  readonly market: MarketAccess;
  readonly address: string;
  private wallet: WalletLike;
  private client: XrplClientLike;
  private allowMainnet: boolean;
  private cfg: () => Promise<SentinelConfig>;
  private ensure: () => Promise<void>;

  constructor(o: HotWalletOptions) {
    if (o.network === "mainnet" && !o.allowMainnet) {
      throw new Error("mainnet hot wallet refused: SENTINEL_ALLOW_MAINNET=1 is required");
    }
    this.wallet = o.wallet;
    this.network = o.network;
    this.client = o.client;
    this.market = o.market;
    this.address = o.wallet.address;
    this.allowMainnet = o.allowMainnet;
    this.cfg = o.getConfig ?? getConfig;
    this.ensure = async () => {
      if (!o.client.isConnected()) await o.client.connect();
    };
  }

  private guard(intent: TradeIntent) {
    if (intent.network !== this.network) {
      throw new Error(`intent network ${intent.network} != signer network ${this.network}`);
    }
    if (this.network === "mainnet" && !(this.allowMainnet && intent.confirmMainnet === true)) {
      throw new Error("mainnet requires SENTINEL_ALLOW_MAINNET=1 and intent.confirmMainnet");
    }
  }

  async execute(intent: TradeIntent): Promise<{ txHash?: string; detail: string }> {
    this.guard(intent);
    await this.ensure();
    const conf = await this.cfg();
    const quote = this.market.quote;
    const book = await this.market.bookTop();
    if (book.mid === null) throw new Error("no two-sided DEX book; refusing to price an order");

    if (intent.recipe === "swap") {
      const slip = intent.slippageBps / 1e4;
      const limit = intent.side === "buy" ? book.mid * (1 + slip) : book.mid * (1 - slip);
      const tx = offerCreateTx(this.wallet.address, intent.side, intent.xrp, Math.round(intent.xrp * limit * 1e6) / 1e6, quote, TF_IMMEDIATE_OR_CANCEL);
      const out = await signAndSubmit(this.client, this.wallet, tx, conf.execution.lastLedgerOffset);
      if (out.code === "tecKILLED") throw new Error(`IOC swap not filled within ${intent.slippageBps}bps of mid (tecKILLED)`);
      if (out.code !== "tesSUCCESS") throw new Error(`swap failed: ${out.code}`);
      return {
        txHash: out.hash,
        detail: `swap ${intent.side} ${intent.xrp} XRP, limit ${limit.toFixed(5)} ${quote.currency}, LastLedgerSequence ${out.lastLedgerSequence}`,
      };
    }

    const rungs = intent.rungs ?? 0;
    const [acct, fee, batch] = await Promise.all([this.market.account(), this.market.txFeeXrp(), this.market.batchEnabled()]);
    const plan = buildLadderPlan(
      { side: intent.side, totalXrp: intent.xrp, rungs, mid: book.mid, stepBps: conf.execution.ladderStepBps },
      { reserveIncXrp: acct.reserveIncXrp, feeXrp: fee },
    );
    if (plan.slippageVsMidBps > intent.slippageBps) {
      throw new Error(`ladder avg ${plan.slippageVsMidBps.toFixed(1)}bps worse than mid > ${intent.slippageBps}bps`);
    }
    const res = await executeLadder(this.client, this.wallet, plan, {
      quote,
      batchMode: conf.execution.batchMode,
      lastLedgerOffset: conf.execution.lastLedgerOffset,
      batchAvailable: batch,
    });
    return {
      txHash: res.txHashes[0],
      detail:
        `ladder via ${res.mode}${res.batchMode ? `/${res.batchMode}` : ""}; ${summarizePlan(plan, quote)}; ` +
        `offers [${res.offerSequences.join(",")}]; LastLedgerSequence ${res.lastLedgerSequence}` +
        (res.notice ? `; ${res.notice}` : ""),
    };
  }

  async cancelAll(): Promise<{ cancelled: number; detail: string; txHash?: string }> {
    await this.ensure();
    const conf = await this.cfg();
    const offers = await this.market.openOffers();
    if (!offers.length) return { cancelled: 0, detail: "no open offers" };
    const r = await cancelOffers(this.client, this.wallet, offers.map((o) => o.seq), conf.execution.lastLedgerOffset);
    return {
      cancelled: r.cancelled,
      txHash: r.txHashes[0],
      detail: `cancelled ${r.cancelled}/${offers.length} offers${r.failed.length ? `; FAILED to cancel [${r.failed.join(",")}]` : ""}`,
    };
  }
}

const NETWORKS: Network[] = ["testnet", "devnet", "mainnet"];

export async function createHotWalletSigner(env: NodeJS.ProcessEnv = process.env): Promise<HotWalletSigner> {
  const seed = env.SENTINEL_HOT_WALLET_SEED;
  if (!seed) throw new Error("SENTINEL_HOT_WALLET_SEED is not set");
  const network = (env.SENTINEL_NETWORK ?? "testnet") as Network;
  if (!NETWORKS.includes(network)) throw new Error(`unknown SENTINEL_NETWORK ${network}`);
  const full = Wallet.fromSeed(seed);
  // Retain only {address, sign}: drop the seed the Wallet object keeps, and hide the key behind a closure.
  const wallet: WalletLike = { address: full.address, sign: (tx) => full.sign(tx as never) };
  delete (full as unknown as { seed?: string }).seed;
  const conf = await getConfig();
  const quote = { currency: conf.execution.quote.currency, issuer: conf.execution.quote.issuers[network] };
  const xrplClient = new Client(NETWORK_URLS[network]);
  const client = adaptClient(xrplClient);
  const market = new XrplMarket({ client, network, address: wallet.address, quote, assumedFreeXrp: conf.execution.dryRunAssumedFreeXrp });
  return new HotWalletSigner({
    wallet,
    network,
    client,
    market,
    allowMainnet: env.SENTINEL_ALLOW_MAINNET === "1",
  });
}
