import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { settings } from "@/db/schema";
import { DEFAULT_LIMITS, type Network, type RiskLimits } from "./risk";

/** Radar tunables. All stored in `sentinel_settings` under key "radar". */
export interface RadarConfig {
  sampleS: number; // tick interval
  windowS: number; // move window for gap detection
  horizonS: number; // prediction resolution horizon
  maxLagSamples: number;
  cexMoveBps: number; // XRP CEX move that can trigger
  btcMoveBps: number; // BTC move that can trigger
  gapBps: number; // minimum DEX shortfall
  cooldownS: number;
  staleS: number; // feed older than this = not usable
  minResolved: number; // predictions needed before "edge" can be declared
  edgeMargin: number;
  maxJumpPct: number; // glitch filter
}

export interface DexConfig {
  currency: string; // hex or 3-letter code
  issuer: string;
  minOfferXrp: number; // ignore dust offers when picking top of book
  servers: string[];
}

export interface PortfolioConfig {
  pollS: number;
  snapshotEveryS: number;
  rpcTimeoutMs: number;
  stable: { currency: string; issuer: string }[];
  concentrationWarn: number;
  driftWarnPct: number;
}

export interface ScannerCandidate {
  currency: string;
  issuer: string;
  label: string;
  verified: boolean;
}

export interface ScannerConfig {
  enabled: boolean;
  staggerS: number;
  candidates: ScannerCandidate[];
  depthBps: number;
  blowoutMult: number;
  blowoutMinAddBps: number;
  tightenMult: number;
  historyN: number;
  flagCooldownS: number;
}

export interface KillState {
  engaged: boolean;
  reason: string;
  ts: string | null;
}

export interface SettingsShape {
  feed_mode: "live" | "sim";
  network: Network;
  execution_mode: "dry_run";
  limits: RiskLimits;
  radar: RadarConfig;
  portfolio: PortfolioConfig;
  scanner: ScannerConfig;
  dex: DexConfig;
  cex_sources: string[];
  kill_switch: KillState;
}

export const DEFAULTS: SettingsShape = {
  feed_mode: "live",
  network: "testnet",
  execution_mode: "dry_run",
  limits: DEFAULT_LIMITS,
  radar: {
    sampleS: 3,
    windowS: 60,
    horizonS: 60,
    maxLagSamples: 6,
    cexMoveBps: 20,
    btcMoveBps: 30,
    gapBps: 10,
    cooldownS: 120,
    staleS: 15,
    minResolved: 30,
    edgeMargin: 0.02,
    maxJumpPct: 5,
  },
  portfolio: {
    pollS: 60,
    snapshotEveryS: 900,
    rpcTimeoutMs: 8000,
    stable: [{ currency: "RLUSD", issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De" }],
    concentrationWarn: 0.6,
    driftWarnPct: 5,
  },
  scanner: {
    enabled: true,
    staggerS: 20,
    depthBps: 100,
    blowoutMult: 3,
    blowoutMinAddBps: 30,
    tightenMult: 0.5,
    historyN: 60,
    flagCooldownS: 1800,
    candidates: [
      { currency: "524C555344000000000000000000000000000000", issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De", label: "RLUSD", verified: true },
      { currency: "USD", issuer: "rvYAfWj5gh67oV6fW32ZzP3Aw4Eubs59B", label: "USD (Bitstamp)", verified: true },
      { currency: "534F4C4F00000000000000000000000000000000", issuer: "rsoLo2S1kiGeCcn6hCUXVrCpGMWLrRrLZz", label: "SOLO", verified: true },
      { currency: "EUR", issuer: "rhub8VRN55s94qWKDv6jmDy1pUykJzF3wq", label: "EUR (GateHub)", verified: true },
      { currency: "BTC", issuer: "rchGBxcD1A1C2tdxF6papQYZ8kjRKMYcL", label: "BTC (Bitstamp)", verified: true },
    ],
  },
  dex: {
    // RLUSD on the XRPL. Override in settings if you prefer another quote asset.
    currency: "524C555344000000000000000000000000000000",
    issuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De",
    minOfferXrp: 100,
    servers: ["https://s1.ripple.com:51234/", "https://xrplcluster.com/", "https://s2.ripple.com:51234/"],
  },
  cex_sources: ["kraken", "coinbase", "binance"],
  kill_switch: { engaged: false, reason: "", ts: null },
};

type Key = keyof SettingsShape;
const cache = new Map<string, { at: number; value: unknown }>();
const TTL_MS = 2000;

/** Shallow-merge stored value over defaults so new fields never break old rows. */
export async function getSetting<K extends Key>(key: K, fresh = false): Promise<SettingsShape[K]> {
  const hit = cache.get(key);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.value as SettingsShape[K];
  let value: SettingsShape[K] = DEFAULTS[key];
  try {
    const rows = await db.select().from(settings).where(eq(settings.key, key)).limit(1);
    if (rows[0]) {
      const stored = rows[0].value;
      value =
        stored && typeof stored === "object" && !Array.isArray(stored)
          ? ({ ...(DEFAULTS[key] as object), ...(stored as object) } as SettingsShape[K])
          : (stored as SettingsShape[K]);
    }
  } catch {
    // DB hiccup: fall back to the last good value, else defaults (fail-safe for kill switch handled by caller)
    if (hit) return hit.value as SettingsShape[K];
  }
  cache.set(key, { at: Date.now(), value });
  return value;
}

export async function setSetting<K extends Key>(key: K, value: SettingsShape[K]): Promise<void> {
  await db
    .insert(settings)
    .values({ key, value: value as unknown as object })
    .onConflictDoUpdate({
      target: settings.key,
      set: { value: value as unknown as object, version: sqlIncrement(), updatedAt: new Date() },
    });
  cache.delete(key);
}

function sqlIncrement() {
  return sql`${settings.version} + 1`;
}

/** Env wins over stored feed_mode so a host operator can force sim/live. */
export async function feedMode(): Promise<"live" | "sim"> {
  const env = process.env.SENTINEL_FEED_MODE;
  if (env === "sim" || env === "live") return env;
  return getSetting("feed_mode");
}
