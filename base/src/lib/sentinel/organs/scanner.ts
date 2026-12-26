import { db } from "@/db";
import { scannerObservations } from "@/db/schema";
import { Organ, type Field } from "../organ";
import { ammInfo, bookTop, issuerInfo, XRP, type AmmState, type Asset, type BookTop, type IssuerInfo } from "../feeds/scanner-xrpl";
import { DEFAULTS, getSetting, type ScannerCandidate, type ScannerConfig } from "../settings";
import { detectSpreadFlag, emptyScannerSnapshot, median, scannerBps, scoreCandidate, type SpreadFlag } from "../scanner-math";
import type { ScanRow, ScannerSnapshot } from "../types";

interface Observation {
  t: number;
  spreadBps: number | null;
  depthXrp: number | null;
}

interface CandidateState {
  observations: Observation[];
  last: { book: BookTop | null; amm: AmmState | null; ammTvlXrp: number | null; ammDevBps: number | null; at: number } | null;
  issuer: IssuerInfo | null;
  issuerAt: number;
  flag: SpreadFlag;
  error: string | null;
}

const ISSUER_TTL_MS = 6 * 3_600_000;
const keyOf = (candidate: ScannerCandidate) => `${candidate.currency}:${candidate.issuer}`;
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function normalizeCandidate(value: unknown): ScannerCandidate | null {
  if (!isObject(value)) return null;
  const { currency, issuer, label, verified } = value;
  if (typeof currency !== "string" || !currency.trim() || typeof issuer !== "string" || !issuer.trim()) return null;
  return {
    currency: currency.trim(),
    issuer: issuer.trim(),
    label: typeof label === "string" && label.trim() ? label.trim() : currency.trim(),
    verified: verified === true,
  };
}

function normalizeConfig(value: unknown): ScannerConfig {
  const source = isObject(value) ? value : {};
  const defaults = DEFAULTS.scanner;
  const numberOrDefault = (key: keyof ScannerConfig, fallback: number) =>
    typeof source[key] === "number" && Number.isFinite(source[key]) ? (source[key] as number) : fallback;
  const candidates = Array.isArray(source.candidates)
    ? source.candidates.map(normalizeCandidate).filter((candidate): candidate is ScannerCandidate => candidate !== null)
    : [];
  return {
    enabled: typeof source.enabled === "boolean" ? source.enabled : defaults.enabled,
    staggerS: Math.max(1, numberOrDefault("staggerS", defaults.staggerS)),
    candidates,
    depthBps: Math.max(1, numberOrDefault("depthBps", defaults.depthBps)),
    blowoutMult: Math.max(1, numberOrDefault("blowoutMult", defaults.blowoutMult)),
    blowoutMinAddBps: Math.max(1, numberOrDefault("blowoutMinAddBps", defaults.blowoutMinAddBps)),
    tightenMult: Math.min(1, Math.max(0, numberOrDefault("tightenMult", defaults.tightenMult))),
    historyN: Math.max(8, Math.floor(numberOrDefault("historyN", defaults.historyN))),
    flagCooldownS: Math.max(1, numberOrDefault("flagCooldownS", defaults.flagCooldownS)),
  };
}

function errorMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).slice(0, 300);
}

export class ScannerOrgan extends Organ {
  readonly id = "scanner";
  readonly name = "Scanner (read-only)";
  readonly description =
    "Ranks configured XRPL markets by spread, depth, AMM state, recency and issuer verification. It only reads public XRPL data.";
  readonly configSchema: Field[] = [
    { key: "scanner.staggerS", label: "Seconds between candidates", type: "number", default: 20, min: 1 },
    { key: "scanner.depthBps", label: "Depth window (bps)", type: "number", default: 100, min: 1 },
  ];

  private states = new Map<string, CandidateState>();
  private cursor = 0;
  private lastAlerts = new Map<string, number>();
  private config: ScannerConfig = DEFAULTS.scanner;

  protected async onStart(): Promise<void> {
    this.config = normalizeConfig(await getSetting("scanner"));
    this.publish(Date.now());
    this.every("scan", () => this.config.staggerS * 1000, () => this.scanNext());
  }

  private state(key: string): CandidateState {
    let state = this.states.get(key);
    if (!state) {
      state = { observations: [], last: null, issuer: null, issuerAt: 0, flag: null, error: null };
      this.states.set(key, state);
    }
    return state;
  }

  private async scanNext(): Promise<void> {
    this.config = normalizeConfig(await getSetting("scanner"));
    if (!this.config.enabled || this.config.candidates.length === 0) {
      this.publish(Date.now());
      return;
    }
    const candidate = this.config.candidates[this.cursor % this.config.candidates.length];
    this.cursor++;
    await this.scanOne(candidate, this.config);
    this.publish(Date.now());
  }

  private async scanOne(candidate: ScannerCandidate, config: ScannerConfig): Promise<void> {
    const key = keyOf(candidate);
    const state = this.state(key);
    const base: Asset = { currency: candidate.currency, issuer: candidate.issuer };
    const needIssuer = Date.now() - state.issuerAt > ISSUER_TTL_MS;
    const [bookResult, ammResult, issuerResult] = await Promise.allSettled([
      bookTop(base, XRP, config.depthBps),
      ammInfo(base, XRP),
      needIssuer ? issuerInfo(candidate.issuer) : Promise.resolve(state.issuer),
    ]);

    if (issuerResult.status === "fulfilled" && issuerResult.value) {
      state.issuer = issuerResult.value;
      state.issuerAt = Date.now();
    }

    const book = bookResult.status === "fulfilled" ? bookResult.value : null;
    const amm = ammResult.status === "fulfilled" ? ammResult.value : null;
    state.error =
      bookResult.status === "rejected" && ammResult.status === "rejected"
        ? `${errorMessage(bookResult.reason)}; ${errorMessage(ammResult.reason)}`.slice(0, 300)
        : bookResult.status === "rejected"
          ? errorMessage(bookResult.reason)
          : null;
    if (bookResult.status === "rejected" && ammResult.status === "rejected") {
      this.log.warn(`scanner market data unavailable for ${key}`, state.error);
    }

    const mid = book?.mid ?? null;
    const ammTvlXrp = amm?.exists ? amm.amountQuote * 2 : null;
    const ammDevBps = amm?.exists && amm.spot && mid ? scannerBps(mid, amm.spot) : null;
    const twoSided = book !== null && book.bidDepthQuote > 0 && book.askDepthQuote > 0;
    const depthXrp = book ? (twoSided ? Math.min(book.bidDepthQuote, book.askDepthQuote) * 2 : 0) : null;
    const spreadBps = book?.spreadBps ?? null;
    const now = Date.now();

    state.last = { book, amm, ammTvlXrp, ammDevBps, at: now };
    state.observations.push({ t: now, spreadBps, depthXrp });
    if (state.observations.length > config.historyN) state.observations.splice(0, state.observations.length - config.historyN);

    const spreads = state.observations.filter((observation) => observation.spreadBps !== null).map((observation) => observation.spreadBps as number);
    const depths = state.observations.slice(0, -2).map((observation) => observation.depthXrp).filter((depth): depth is number => depth !== null);
    const previousFlag = state.flag;
    state.flag = detectSpreadFlag(
      spreads.slice(0, -2),
      spreads.slice(-2),
      { now: depthXrp, priorMedian: depths.length ? median(depths) : null },
      config,
    );

    if (state.flag && state.flag !== previousFlag) {
      const alertKey = `${key}:${state.flag}`;
      const lastAlertAt = this.lastAlerts.get(alertKey) ?? -Infinity;
      const typicalSpread = median(spreads.slice(0, -2));
      if (now - lastAlertAt >= config.flagCooldownS * 1000) {
        this.lastAlerts.set(alertKey, now);
        try {
          await this.hub.notify({
            organ: this.id,
            kind: state.flag === "blowout" ? "spread_blowout" : "spread_tightening",
            severity: state.flag === "blowout" ? "warn" : "info",
            actionable: false,
            title: `${candidate.label}: spread ${state.flag === "blowout" ? "blow-out" : "tightening"} (${spreadBps?.toFixed(0)} bps vs typical ${typicalSpread.toFixed(0)})`,
            body:
              state.flag === "blowout"
                ? "Liquidity thinned out. Treat quotes with caution; this is not a buy/sell signal."
                : "Spread narrowed with depth intact. Informational only; no price view implied.",
            data: { candidate: key, spreadBps, medianSpreadBps: typicalSpread },
          });
        } catch (error) {
          this.log.warn("scanner alert could not be stored", error);
        }
      }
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
        flag: state.flag,
      })
      .catch((error) => this.log.warn("scanner observation could not be stored", error));
  }

  private publish(asOf: number): void {
    if (!this.config.enabled) {
      this.publishSnapshot(emptyScannerSnapshot(asOf, "Scanner is disabled; the read-only snapshot is empty."));
      return;
    }
    if (this.config.candidates.length === 0) {
      this.publishSnapshot(emptyScannerSnapshot(asOf, "No scanner candidates are configured; the read-only snapshot is empty."));
      return;
    }

    const rows: ScanRow[] = this.config.candidates.flatMap((candidate) => {
      const key = keyOf(candidate);
      const state = this.states.get(key);
      if (!state?.last || (!state.last.book?.mid && !state.last.amm?.exists)) return [];
      const ageS = state.last ? (asOf - state.last.at) / 1000 : null;
      const verification = {
        allowlisted: candidate.verified,
        domain: state.issuer?.domainSet ?? false,
        frozen: Boolean(state.issuer?.globalFreeze || state.last?.amm?.frozen),
      };
      const book = state.last?.book ?? null;
      const spreads = state.observations.map((observation) => observation.spreadBps).filter((spread): spread is number => spread !== null);
      const depthXrp = state.observations.length ? state.observations[state.observations.length - 1].depthXrp : null;
      const amm = state.last?.amm ?? null;
      const { score, components } = scoreCandidate({
        hasBook: Boolean(book?.mid),
        spreadBps: book?.spreadBps ?? null,
        depthXrp,
        amm: amm ? { exists: amm.exists, tvlXrp: state.last?.ammTvlXrp ?? null, devBps: state.last?.ammDevBps ?? null } : null,
        ageS,
        verification,
      });
      return {
        key,
        label: candidate.label,
        rank: 0,
        score: state.last ? score : 0,
        components,
        spreadBps: book?.spreadBps ?? null,
        medianSpreadBps: spreads.length ? median(spreads) : null,
        depthXrp,
        amm: amm ? { exists: amm.exists, tvlXrp: state.last?.ammTvlXrp ?? null, feeBps: amm.feeBps, devBps: state.last?.ammDevBps ?? null } : null,
        verification,
        ageS,
        flag: state.flag,
        observations: state.observations.length,
        error: state.error,
      };
    });
    if (rows.length === 0) {
      this.publishSnapshot(emptyScannerSnapshot(asOf, "No scanner market data is available; the read-only snapshot is empty."));
      return;
    }
    rows.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
    rows.forEach((row, index) => (row.rank = index + 1));
    const next = this.config.candidates.length ? this.config.candidates[this.cursor % this.config.candidates.length] : null;
    this.publishSnapshot({
      asOf,
      ranked: rows,
      nextKey: next ? keyOf(next) : null,
      note: "Read-only ranking by spread, depth, AMM state, recency and issuer verification; no momentum or volume inputs.",
    });
  }

  private publishSnapshot(snapshot: ScannerSnapshot): void {
    this.hub.setState("organ:scanner", snapshot);
    this.hub.bus.publish("scanner:snapshot", snapshot);
  }
}
