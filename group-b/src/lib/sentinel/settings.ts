import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { sentinelSettings } from "@/db/schema";

export const RLUSD_MAINNET_ISSUER = "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De";

export const DEFAULT_SETTINGS = {
  radar: {
    network: "mainnet" as "mainnet" | "testnet" | "devnet",
    pollS: 3,
    quoteCurrency: "RLUSD",
    quoteIssuer: RLUSD_MAINNET_ISSUER,
    rpcTimeoutMs: 5000,
  },
  endpoints: {
    mainnet: "https://xrplcluster.com",
    testnet: "https://s.altnet.rippletest.net:51234",
    devnet: "https://s.devnet.rippletest.net:51234",
  },
  limits: {
    maxXrpPerTrade: 100,
    maxSlippageBps: 50,
    maxQuoteAgeS: 10,
    minFreeReserveXrp: 10,
    maxDailyXrp: 1000,
    maxDailyTrades: 50,
    maxLadderRungs: 10,
    maxMakerQuotesPerHour: 240,
  },
  watchdog: {
    tickS: 5,
    feedStaleS: 20,
    ledgerStallS: 60,
    quietAfterS: 600,
    retentionDays: 30,
  },
  portfolio: {
    pollS: 60,
    snapshotEveryS: 900,
    rpcTimeoutMs: 8000,
    /** Tokens valued 1:1 in USD (needs a CEX XRP/USD price). Anything else is reported as unpriced. */
    stable: [{ currency: "RLUSD", issuer: RLUSD_MAINNET_ISSUER }] as { currency: string; issuer: string }[],
    concentrationWarn: 0.6,
    driftWarnPct: 5,
  },
  maker: {
    /** Explicit user-enabled maker mode. Off by default. Without it, quoting needs a recent actionable radar alert. */
    enabled: false,
    gateTtlS: 300,
    /** Mainnet intents are blocked by risk unless this is true. */
    confirmMainnet: false,
    slotAddress: "" as string,
    tickS: 5,
    maxBookAgeS: 15,
    watchdogMaxAgeS: 30,
    quoteSizeXrp: 25,
    minQuoteXrp: 1,
    maxInventoryXrp: 150,
    baseHalfSpreadBps: 15,
    minHalfSpreadBps: 8,
    maxHalfSpreadBps: 150,
    volWidenK: 1.5,
    volWindow: 60,
    skewBpsAtMax: 20,
    toxicSpreadBps: 100,
    toxicMoveBps: 60,
    resumeDelayS: 30,
    quoteTtlS: 120,
    minRequoteIntervalS: 15,
    requoteThresholdBps: 5,
    feeBps: 0,
    paperStartXrp: 500,
    paperStartQuote: 1000,
    markEveryS: 30,
    walkForwardWindowS: 1800,
    walkForwardMinWindows: 6,
    walkForwardZ: 1.64,
    autoPauseOnNegativeEdge: true,
  },
};

export type SentinelSettings = typeof DEFAULT_SETTINGS;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Deep-merge `patch` over `base`. Unknown keys and type-mismatched values are ignored
 * so a bad row in the DB can never poison a limit with a string/NaN.
 */
export function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObj(patch) || !isObj(base)) return base;
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [k, pv] of Object.entries(patch)) {
    if (!(k in out)) continue;
    const bv = out[k];
    if (isObj(bv)) out[k] = deepMerge(bv, pv);
    else if (Array.isArray(bv)) {
      if (Array.isArray(pv)) out[k] = pv;
    } else if (typeof bv === typeof pv && (typeof pv !== "number" || Number.isFinite(pv))) out[k] = pv;
  }
  return out as T;
}

let cache: { at: number; value: SentinelSettings; version: number } | null = null;
const TTL_MS = 5000;

/** Sync accessor for interval functions. Returns the last loaded value (or defaults). */
export function peekSettings(): SentinelSettings {
  return cache?.value ?? DEFAULT_SETTINGS;
}

export async function getSettings(): Promise<SentinelSettings> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  try {
    const rows = await db.select().from(sentinelSettings).where(eq(sentinelSettings.key, "settings"));
    const row = rows[0];
    const value = deepMerge(DEFAULT_SETTINGS, row?.value);
    cache = { at: Date.now(), value, version: row?.version ?? 0 };
  } catch {
    // DB hiccup: keep the last known settings rather than reverting to defaults silently.
    cache = { at: Date.now(), value: cache?.value ?? DEFAULT_SETTINGS, version: cache?.version ?? 0 };
  }
  return cache.value;
}

/** Operator-side write path (CLI / psql / tests). Deliberately NOT exposed through any route. */
export async function updateSettings(patch: unknown): Promise<void> {
  const rows = await db.select().from(sentinelSettings).where(eq(sentinelSettings.key, "settings"));
  const current = rows[0]?.value ?? {};
  const merged = deepMerge(DEFAULT_SETTINGS, { ...(current as object), ...(patch as object) });
  await db
    .insert(sentinelSettings)
    .values({ key: "settings", value: merged })
    .onConflictDoUpdate({
      target: sentinelSettings.key,
      set: { value: merged, version: sql`${sentinelSettings.version} + 1`, updatedAt: new Date() },
    });
  cache = null;
}
