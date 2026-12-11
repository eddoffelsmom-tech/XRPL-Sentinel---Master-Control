/**
 * Deterministic market SIMULATOR (SENTINEL_FEED_MODE=sim). Used for demos and
 * offline development. Everything it produces is stamped `simulated=true` in the
 * DB and shown with a banner in the UI — it must never be mistaken for live data.
 *
 * The DEX mid follows the simulated CEX XRP price with a 2-tick lag plus noise,
 * so the radar's lead-lag detector has something real to find.
 */

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimFeed {
  private rnd: () => number;
  private btc = 95_000;
  private xrp = 2.4;
  private hist: number[] = [];
  private ledger = 100_000_000;
  private tickN = 0;

  constructor(seed = 42) {
    this.rnd = mulberry32(seed);
    for (let i = 0; i < 3; i++) this.hist.push(this.xrp);
  }

  private gauss() {
    return (this.rnd() + this.rnd() + this.rnd() + this.rnd() - 2) * 1.7;
  }

  step() {
    this.tickN++;
    // occasional impulse in BTC that XRP follows
    const impulse = this.rnd() < 0.015 ? this.gauss() * 0.004 : 0;
    this.btc *= 1 + this.gauss() * 0.0002 + impulse;
    this.xrp *= 1 + this.gauss() * 0.0003 + impulse * 1.1;
    this.hist.push(this.xrp);
    if (this.hist.length > 5) this.hist.shift();
    const lagged = this.hist[Math.max(0, this.hist.length - 3)];
    const dex = lagged * (1 + this.gauss() * 0.00008);
    if (this.tickN % 1 === 0) this.ledger += 1;
    const half = dex * 0.0006;
    return {
      btc: this.btc,
      xrp: this.xrp,
      dex: { bid: dex - half, ask: dex + half, mid: dex, ledgerIndex: this.ledger, server: "sim" },
    };
  }
}
