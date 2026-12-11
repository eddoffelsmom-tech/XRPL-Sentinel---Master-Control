// MINIMAL radar stand-in: CEX spot (REST fallback chain + circuit breaker) and XRPL top-of-book.
// It publishes the 'radar' snapshot contract but does NOT compute lead/lag, predictions or alerts,
// so it never raises an actionable alert. Replace with the full radar organ when available.
import { db } from "@/db";
import { sentinelSamples } from "@/db/schema";
import { Organ } from "../organ";
import { getSettings, peekSettings, type SentinelSettings } from "../settings";
import { endpointFor, rpc } from "../xrpl-rpc";
import { encodeCurrency } from "../xrpl-utils";
import { topAsk, topBid, type BookOffer } from "../book-math";
import type { RadarSnapshot } from "../types";

interface CexSource {
  name: string;
  url: string;
  parse: (j: unknown) => number;
}

const SOURCES: CexSource[] = [
  {
    name: "kraken",
    url: "https://api.kraken.com/0/public/Ticker?pair=XRPUSD",
    parse: (j) => {
      const r = (j as { result?: Record<string, { c: string[] }> }).result ?? {};
      return Number(Object.values(r)[0]?.c?.[0]);
    },
  },
  { name: "coinbase", url: "https://api.coinbase.com/v2/prices/XRP-USD/spot", parse: (j) => Number((j as { data?: { amount?: string } }).data?.amount) },
  { name: "binance", url: "https://api.binance.com/api/v3/ticker/price?symbol=XRPUSDT", parse: (j) => Number((j as { price?: string }).price) },
];

export class RadarOrgan extends Organ {
  readonly id = "radar";
  readonly name = "Radar (minimal)";
  readonly description = "CEX spot + XRPL top-of-book snapshot. No signals in this stand-in.";
  private breakers = new Map<string, { fails: number; openUntil: number }>();
  private history: { ts: number; mid: number }[] = [];
  private lastSampleTs = 0;

  protected onStart(): void {
    this.every("poll", () => peekSettings().radar.pollS * 1000, () => this.poll());
  }

  private async fetchCex(): Promise<{ price: number; source: string; ts: number }> {
    const errs: string[] = [];
    for (const s of SOURCES) {
      const b = this.breakers.get(s.name) ?? { fails: 0, openUntil: 0 };
      if (Date.now() < b.openUntil) {
        errs.push(`${s.name}: circuit open`);
        continue;
      }
      try {
        const res = await fetch(s.url, { signal: AbortSignal.timeout(4000), cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const price = s.parse(await res.json());
        if (!(price > 0) || !Number.isFinite(price)) throw new Error("bad price");
        this.breakers.set(s.name, { fails: 0, openUntil: 0 });
        return { price, source: s.name, ts: Date.now() };
      } catch (e) {
        b.fails++;
        if (b.fails >= 3) b.openUntil = Date.now() + 60_000;
        this.breakers.set(s.name, b);
        errs.push(`${s.name}: ${e instanceof Error ? e.message : "error"}`);
      }
    }
    throw new Error(errs.join(" | "));
  }

  private async fetchBook(s: SentinelSettings): Promise<NonNullable<RadarSnapshot["dex"]>> {
    const url = endpointFor(s, s.radar.network);
    const quote = { currency: encodeCurrency(s.radar.quoteCurrency), issuer: s.radar.quoteIssuer };
    const t = s.radar.rpcTimeoutMs;
    const [asksR, bidsR] = await Promise.all([
      // owners selling XRP for quote currency
      rpc<{ offers: BookOffer[]; ledger_current_index?: number; ledger_index?: number }>(url, "book_offers", { taker_gets: { currency: "XRP" }, taker_pays: quote, limit: 5 }, t),
      // owners selling quote currency for XRP
      rpc<{ offers: BookOffer[] }>(url, "book_offers", { taker_gets: quote, taker_pays: { currency: "XRP" }, limit: 5 }, t),
    ]);
    const a = topAsk(asksR.offers ?? []);
    const b = topBid(bidsR.offers ?? []);
    const ask = a?.price ?? null;
    const askSize = a?.sizeXrp ?? null;
    const bid = b?.price ?? null;
    const bidSize = b?.sizeXrp ?? null;
    const mid = bid !== null && ask !== null ? (bid + ask) / 2 : null;
    return {
      bid,
      ask,
      mid,
      spreadBps: mid !== null && bid !== null && ask !== null ? ((ask - bid) / mid) * 1e4 : null,
      bidSizeXrp: bidSize,
      askSizeXrp: askSize,
      ledgerIndex: asksR.ledger_current_index ?? asksR.ledger_index ?? null,
      ts: Date.now(),
    };
  }

  private async poll(): Promise<void> {
    const s = await getSettings();
    const [cex, dex] = await Promise.allSettled([this.fetchCex(), this.fetchBook(s)]);
    const errors: string[] = [];
    if (cex.status === "rejected") errors.push(`cex: ${cex.reason instanceof Error ? cex.reason.message : "error"}`);
    if (dex.status === "rejected") errors.push(`dex: ${dex.reason instanceof Error ? dex.reason.message : "error"}`);
    const d = dex.status === "fulfilled" ? dex.value : null;
    const c = cex.status === "fulfilled" ? cex.value : null;
    if (d?.mid) {
      this.history.push({ ts: d.ts, mid: d.mid });
      if (this.history.length > 300) this.history.shift();
    }
    const snap: RadarSnapshot = {
      ts: Date.now(),
      network: s.radar.network,
      pair: `XRP/${s.radar.quoteCurrency}`,
      cex: c,
      dex: d,
      history: this.history,
      errors,
    };
    this.hub.setState("radar", snap);

    if (Date.now() - this.lastSampleTs >= 15_000) {
      this.lastSampleTs = Date.now();
      const rows = [
        ...(d?.mid ? [{ source: "xrpl", kind: "dex_mid", value: d.mid }] : []),
        ...(c ? [{ source: c.source, kind: "cex_price", value: c.price }] : []),
      ];
      if (rows.length) await db.insert(sentinelSamples).values(rows).catch(() => undefined);
    }
  }
}
