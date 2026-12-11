export interface CexQuote {
  xrp: number;
  btc: number | null;
  source: string;
  latencyMs: number;
  fetchedAt: number;
}
export interface CexFeed {
  name: string;
  fetch(): Promise<Omit<CexQuote, "source" | "latencyMs" | "fetchedAt">>;
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { signal: AbortSignal.timeout(4000), cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

const mid = (bid: string | number, ask: string | number) => (Number(bid) + Number(ask)) / 2;

export const kraken: CexFeed = {
  name: "kraken",
  async fetch() {
    const j = await getJson<{ error: string[]; result: Record<string, { a: string[]; b: string[] }> }>(
      "https://api.kraken.com/0/public/Ticker?pair=XRPUSD,XBTUSD",
    );
    if (j.error?.length) throw new Error(j.error.join(","));
    const pick = (needle: string) => Object.entries(j.result).find(([k]) => k.includes(needle))?.[1];
    const x = pick("XRP");
    const b = pick("XBT");
    if (!x) throw new Error("no XRP in response");
    return { xrp: mid(x.b[0], x.a[0]), btc: b ? mid(b.b[0], b.a[0]) : null };
  },
};

export const coinbase: CexFeed = {
  name: "coinbase",
  async fetch() {
    const [x, b] = await Promise.all([
      getJson<{ data: { amount: string } }>("https://api.coinbase.com/v2/prices/XRP-USD/spot"),
      getJson<{ data: { amount: string } }>("https://api.coinbase.com/v2/prices/BTC-USD/spot").catch(() => null),
    ]);
    return { xrp: Number(x.data.amount), btc: b ? Number(b.data.amount) : null };
  },
};

export const binance: CexFeed = {
  name: "binance",
  async fetch() {
    const rows = await getJson<Array<{ symbol: string; bidPrice: string; askPrice: string }>>(
      `https://api.binance.com/api/v3/ticker/bookTicker?symbols=${encodeURIComponent('["XRPUSDT","BTCUSDT"]')}`,
    );
    const x = rows.find((r) => r.symbol === "XRPUSDT");
    const b = rows.find((r) => r.symbol === "BTCUSDT");
    if (!x) throw new Error("no XRPUSDT");
    return { xrp: mid(x.bidPrice, x.askPrice), btc: b ? mid(b.bidPrice, b.askPrice) : null };
  },
};

/** Opens after `threshold` consecutive failures; half-opens after an exponentially growing cooldown. */
export class CircuitBreaker {
  failures = 0;
  private openUntil = 0;
  private trips = 0;
  constructor(
    private threshold = 3,
    private baseCooldownMs = 30_000,
    private maxCooldownMs = 300_000,
    private now: () => number = Date.now,
  ) {}
  get open() {
    return this.now() < this.openUntil;
  }
  allow() {
    return !this.open;
  }
  success() {
    this.failures = 0;
    this.trips = 0;
    this.openUntil = 0;
  }
  failure() {
    this.failures++;
    if (this.failures >= this.threshold) {
      this.trips++;
      this.openUntil = this.now() + Math.min(this.maxCooldownMs, this.baseCooldownMs * 2 ** (this.trips - 1));
    }
  }
}

export class CexAggregator {
  readonly breakers = new Map<string, CircuitBreaker>();
  constructor(private feeds: CexFeed[] = [kraken, coinbase, binance]) {
    for (const f of feeds) this.breakers.set(f.name, new CircuitBreaker());
  }
  async fetch(): Promise<CexQuote> {
    const errors: string[] = [];
    for (const f of this.feeds) {
      const br = this.breakers.get(f.name)!;
      if (!br.allow()) continue;
      const t0 = Date.now();
      try {
        const q = await f.fetch();
        if (!(q.xrp > 0) || !Number.isFinite(q.xrp)) throw new Error("bad price");
        br.success();
        const now = Date.now();
        return { ...q, source: f.name, latencyMs: now - t0, fetchedAt: now };
      } catch (e) {
        br.failure();
        errors.push(`${f.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    throw new Error(`all CEX feeds unavailable (${errors.join("; ") || "breakers open"})`);
  }
  status() {
    return Object.fromEntries([...this.breakers].map(([k, b]) => [k, { open: b.open, failures: b.failures }]));
  }
}
