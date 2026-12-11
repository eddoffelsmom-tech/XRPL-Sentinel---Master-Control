/**
 * CEX spot feed (BTC + XRP, USD-ish). Pluggable sources tried in configured
 * order; a failing source is skipped for COOLDOWN_MS (circuit breaker) so a
 * dead venue never adds latency to every tick. Public REST only — no keys.
 *
 * Upgrade path (handoff): swap/add a WebSocket source behind the same
 * `CexSource` signature for sub-second latency.
 */

export interface CexQuote {
  btc: number;
  xrp: number;
  source: string;
}

type CexSource = (signal: AbortSignal) => Promise<{ btc: number; xrp: number }>;

async function getJson(url: string, signal: AbortSignal): Promise<unknown> {
  const r = await fetch(url, { signal, headers: { accept: "application/json" }, cache: "no-store" });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return r.json();
}

const num = (v: unknown): number => {
  const n = typeof v === "string" ? parseFloat(v) : typeof v === "number" ? v : NaN;
  if (!Number.isFinite(n) || n <= 0) throw new Error("bad price");
  return n;
};

export const SOURCES: Record<string, CexSource> = {
  async kraken(signal) {
    const j = (await getJson("https://api.kraken.com/0/public/Ticker?pair=XBTUSD,XRPUSD", signal)) as {
      error?: string[];
      result?: Record<string, { a: string[]; b: string[] }>;
    };
    if (j.error?.length) throw new Error(`kraken: ${j.error[0]}`);
    const res = j.result ?? {};
    const mid = (k: string) => {
      const t = Object.entries(res).find(([name]) => name.includes(k))?.[1];
      if (!t) throw new Error(`kraken: missing ${k}`);
      return (num(t.a[0]) + num(t.b[0])) / 2;
    };
    return { btc: mid("XBT"), xrp: mid("XRP") };
  },
  async coinbase(signal) {
    const one = async (p: string) => {
      const j = (await getJson(`https://api.coinbase.com/v2/prices/${p}/spot`, signal)) as { data?: { amount?: string } };
      return num(j.data?.amount);
    };
    const [btc, xrp] = await Promise.all([one("BTC-USD"), one("XRP-USD")]);
    return { btc, xrp };
  },
  async binance(signal) {
    const syms = encodeURIComponent('["BTCUSDT","XRPUSDT"]');
    const j = (await getJson(`https://api.binance.com/api/v3/ticker/price?symbols=${syms}`, signal)) as {
      symbol: string;
      price: string;
    }[];
    const p = (s: string) => num(j.find((x) => x.symbol === s)?.price);
    return { btc: p("BTCUSDT"), xrp: p("XRPUSDT") };
  },
};

const COOLDOWN_MS = 30_000;
const TIMEOUT_MS = 4000;

export class CexFeed {
  private downUntil = new Map<string, number>();
  lastError: string | null = null;

  async fetch(order: string[]): Promise<CexQuote> {
    const errors: string[] = [];
    const now = Date.now();
    const candidates = order.filter((s) => SOURCES[s] && (this.downUntil.get(s) ?? 0) <= now);
    // if every source is cooling down, try them all rather than going dark
    for (const name of candidates.length ? candidates : order.filter((s) => SOURCES[s])) {
      try {
        const q = await SOURCES[name](AbortSignal.timeout(TIMEOUT_MS));
        this.downUntil.delete(name);
        this.lastError = null;
        return { ...q, source: name };
      } catch (e) {
        this.downUntil.set(name, Date.now() + COOLDOWN_MS);
        errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    this.lastError = errors.join(" | ") || "no CEX sources configured";
    throw new Error(this.lastError);
  }
}
