import type { DexConfig } from "../settings";

/**
 * XRPL DEX top-of-book via public JSON-RPC `book_offers` (read-only, no keys).
 * Two calls (asks: XRP→IOU, bids: IOU→XRP). Dust offers below `minOfferXrp`
 * are skipped so a 1-XRP offer can't fake a mid price.
 *
 * NOTE: CLOB only. AMM pool pricing is not folded in yet (handoff: Item 9/12).
 */

export interface DexQuote {
  bid: number;
  ask: number;
  mid: number;
  ledgerIndex: number;
  server: string;
}

interface Offer {
  TakerGets: string | { value: string };
  TakerPays: string | { value: string };
  taker_gets_funded?: string | { value: string };
  taker_pays_funded?: string | { value: string };
}

const xrpOf = (a: string | { value: string }) => (typeof a === "string" ? parseInt(a, 10) / 1e6 : NaN);
const iouOf = (a: string | { value: string }) => (typeof a === "string" ? NaN : parseFloat(a.value));

async function rpc(server: string, params: Record<string, unknown>) {
  const r = await fetch(server, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method: "book_offers", params: [params] }),
    signal: AbortSignal.timeout(5000),
    cache: "no-store",
  });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(server).host}`);
  const j = (await r.json()) as { result?: { status?: string; error?: string; offers?: Offer[]; ledger_index?: number; ledger_current_index?: number } };
  if (j.result?.status !== "success") throw new Error(`rpc: ${j.result?.error ?? "unknown error"}`);
  return j.result;
}

export function topOfBook(offers: Offer[], side: "ask" | "bid", minXrp: number): number | null {
  for (const o of offers) {
    const gets = o.taker_gets_funded ?? o.TakerGets;
    const pays = o.taker_pays_funded ?? o.TakerPays;
    let xrp: number;
    let iou: number;
    if (side === "ask") {
      xrp = xrpOf(gets);
      iou = iouOf(pays);
    } else {
      xrp = xrpOf(pays);
      iou = iouOf(gets);
    }
    if (!(xrp >= minXrp) || !(iou > 0)) continue;
    return iou / xrp;
  }
  return null;
}

export async function fetchDexQuote(cfg: DexConfig): Promise<DexQuote> {
  const iou = { currency: cfg.currency, issuer: cfg.issuer };
  const xrp = { currency: "XRP" };
  let lastErr = "no servers configured";
  for (const server of cfg.servers) {
    try {
      const [asks, bids] = await Promise.all([
        rpc(server, { taker_gets: xrp, taker_pays: iou, limit: 20, ledger_index: "validated" }),
        rpc(server, { taker_gets: iou, taker_pays: xrp, limit: 20, ledger_index: "validated" }),
      ]);
      const ask = topOfBook(asks.offers ?? [], "ask", cfg.minOfferXrp);
      const bid = topOfBook(bids.offers ?? [], "bid", cfg.minOfferXrp);
      if (ask === null || bid === null) throw new Error("book too thin for configured minOfferXrp");
      const ledgerIndex = asks.ledger_index ?? asks.ledger_current_index ?? 0;
      return { bid, ask, mid: (bid + ask) / 2, ledgerIndex, server: new URL(server).host };
    } catch (e) {
      lastErr = `${new URL(server).host}: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  throw new Error(lastErr);
}
