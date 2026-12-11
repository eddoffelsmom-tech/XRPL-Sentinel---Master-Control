import { db } from "@/db";
import { scannerObservations } from "@/db/schema";
import { currencyLabel } from "../briefing-math";
import { ammInfo, bookTop, issuerInfo, XRP, type AmmState, type Asset, type BookTop, type IssuerInfo } from "../feeds/xrpl";
import { Organ } from "../organ";
import { bps, median } from "../radar-math";
import { detectSpreadFlag, scoreCandidate, type SpreadFlag } from "../scanner-math";
import { getSettings, type Candidate } from "../settings";
import type { ScannerSnapshot, ScanRow } from "../types";

interface Obs {
  t: number;
  spreadBps: number | null;
  depthXrp: number | null;
}
interface CandState {
  obs: Obs[];
  last: { book: BookTop | null; amm: AmmState | null; ammTvlXrp: number | null; ammDevBps: number | null; at: number } | null;
  issuer: IssuerInfo | null;
  issuerAt: number;
  flag: SpreadFlag;
  error: string | null;
}

const keyOf = (c: Candidate) => `${c.currency}:${c.issuer}`;
const ISSUER_TTL_MS = 6 * 3_600_000;

export class ScannerOrgan extends Organ {
  readonly id = "scanner";
  readonly name = "Scanner";
  readonly description =
    "Polls configured currency+issuer candidates against XRP on a staggered schedule. Ranks by spread, depth near mid, AMM state, data recency and issuer verification, and flags spread blow-outs/tightening. Never uses price momentum or volume surges.";
  readonly requires = ["db"];
  readonly configSchema = [
    { key: "scanner.staggerS", label: "Seconds between candidates", type: "number" as const },
    { key: "scanner.depthBps", label: "Depth window (bps)", type: "number" as const },
  ];

  private st = new Map<string, CandState>();
  private cursor = 0;

  protected onStart() {
    this.publish();
    this.every("scan", () => getSettings().scanner.staggerS * 1000, () => this.scanNext(), 2_000);
  }

  private state(key: string): CandState {
    let s = this.st.get(key);
    if (!s) this.st.set(key, (s = { obs: [], last: null, issuer: null, issuerAt: 0, flag: null, error: null }));
    return s;
  }

  private async scanNext() {
    const cfg = getSettings().scanner;
    const list = cfg.candidates;
    if (!list.length) return;
    const c = list[this.cursor % list.length];
    this.cursor++;
    await this.scanOne(c);
    this.publish();
  }

  private async scanOne(c: Candidate) {
    const cfg = getSettings().scanner;
    const key = keyOf(c);
    const s = this.state(key);
    const base: Asset = { currency: c.currency, issuer: c.issuer };
    const needIssuer = Date.now() - s.issuerAt > ISSUER_TTL_MS;

    const [b, a, i] = await Promise.allSettled([
      bookTop(base, XRP, { depthBps: cfg.depthBps }),
      ammInfo(base, XRP),
      needIssuer ? issuerInfo(c.issuer) : Promise.resolve(s.issuer),
    ]);
    if (i.status === "fulfilled" && i.value) {
      s.issuer = i.value;
      s.issuerAt = s.issuerAt || Date.now();
      if (needIssuer) s.issuerAt = Date.now();
    }
    if (b.status === "rejected" && a.status === "rejected") {
      s.error = String(b.reason?.message ?? b.reason);
      throw new Error(`scan ${c.label}: ${s.error}`); // lets the supervisor back off if XRPL is unreachable
    }
    s.error = b.status === "rejected" ? String(b.reason?.message ?? b.reason) : null;

    const book = b.status === "fulfilled" ? b.value : null;
    const amm = a.status === "fulfilled" ? a.value : null;
    const mid = book?.mid ?? null;
    const ammTvlXrp = amm?.exists ? amm.amountQuote * 2 : null;
    const ammDevBps = amm?.exists && amm.spot && mid ? bps(mid, amm.spot) : null;
    const twoSided = book && book.bidDepthQuote > 0 && book.askDepthQuote > 0;
    const depthXrp = book && twoSided ? Math.min(book.bidDepthQuote, book.askDepthQuote) * 2 : book ? 0 : null;
    const spreadBps = book?.spreadBps ?? null;
    const now = Date.now();

    s.last = { book, amm, ammTvlXrp, ammDevBps, at: now };
    s.obs.push({ t: now, spreadBps, depthXrp });
    if (s.obs.length > cfg.historyN) s.obs.splice(0, s.obs.length - cfg.historyN);

    const spreads = s.obs.filter((o) => o.spreadBps !== null).map((o) => o.spreadBps as number);
    const depths = s.obs.slice(0, -2).map((o) => o.depthXrp).filter((d): d is number => d !== null);
    const prevFlag = s.flag;
    s.flag = detectSpreadFlag(
      spreads.slice(0, -2),
      spreads.slice(-2),
      { now: depthXrp, priorMedian: depths.length ? median(depths) : null },
      cfg,
    );

    if (s.flag && s.flag !== prevFlag) {
      const label = c.label;
      const med = median(spreads.slice(0, -2));
      await this.hub.notify({
        source: "scanner",
        kind: s.flag === "blowout" ? "spread_blowout" : "spread_tightening",
        severity: s.flag === "blowout" ? "warn" : "info",
        actionable: false, // scanner output is context, never a trade trigger
        key: `scanner:${key}:${s.flag}`,
        cooldownS: cfg.flagCooldownS,
        title: `${label}: spread ${s.flag === "blowout" ? "blow-out" : "tightening"} (${spreadBps?.toFixed(0)} bps vs typical ${med.toFixed(0)})`,
        body:
          s.flag === "blowout"
            ? "Liquidity thinned out. Treat quotes with caution; this is not a buy/sell signal."
            : "Spread narrowed with depth intact. Informational only; no price view implied.",
        meta: { symbol: currencyLabel(c.currency), candidate: key, spreadBps, medianSpreadBps: med },
      });
    }

    await db
      .insert(scannerObservations)
      .values({
        candidateKey: key,
        spreadBps,
        mid,
        bidDepthXrp: book?.bidDepthQuote ?? null,
        askDepthXrp: book?.askDepthQuote ?? null,
        ammTvlXrp,
        ammFeeBps: amm?.feeBps ?? null,
        ammDevBps,
        flag: s.flag,
      })
      .catch((e) => this.log.warn("observation insert failed", e));
  }

  private publish() {
    const cfg = getSettings().scanner;
    const now = Date.now();
    const rows: ScanRow[] = cfg.candidates.map((c) => {
      const key = keyOf(c);
      const s = this.state(key);
      const ageS = s.last ? (now - s.last.at) / 1000 : null;
      const verification = {
        allowlisted: c.verified,
        domain: s.issuer?.domainSet ?? false,
        frozen: Boolean(s.issuer?.globalFreeze || s.last?.amm?.frozen),
      };
      const book = s.last?.book ?? null;
      const spreads = s.obs.map((o) => o.spreadBps).filter((x): x is number => x !== null);
      const depthXrp = s.obs.length ? s.obs[s.obs.length - 1].depthXrp : null;
      const amm = s.last?.amm ?? null;
      const { score, components } = scoreCandidate({
        hasBook: Boolean(book && book.mid),
        spreadBps: book?.spreadBps ?? null,
        depthXrp,
        amm: amm ? { exists: amm.exists, tvlXrp: s.last?.ammTvlXrp ?? null, devBps: s.last?.ammDevBps ?? null } : null,
        ageS,
        verification,
      });
      return {
        key,
        label: c.label,
        rank: 0,
        score: s.last ? score : 0,
        components,
        spreadBps: book?.spreadBps ?? null,
        medianSpreadBps: spreads.length ? median(spreads) : null,
        depthXrp,
        amm: amm ? { exists: amm.exists, tvlXrp: s.last?.ammTvlXrp ?? null, feeBps: amm.feeBps, devBps: s.last?.ammDevBps ?? null } : null,
        verification,
        ageS,
        flag: s.flag,
        observations: s.obs.length,
        error: s.error,
      };
    });
    rows.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
    rows.forEach((r, i) => (r.rank = i + 1));
    const next = cfg.candidates.length ? cfg.candidates[this.cursor % cfg.candidates.length] : null;
    const snap: ScannerSnapshot = {
      asOf: now,
      ranked: rows,
      nextKey: next ? keyOf(next) : null,
      note: "Ranked by spread, depth near mid, AMM state, recency and issuer verification. No momentum or volume inputs.",
    };
    this.hub.setState("scanner", snap);
  }
}
