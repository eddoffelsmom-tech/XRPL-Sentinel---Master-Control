import { desc, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { sentinelSettings } from "@/db/schema";
import type { Network, RiskLimits } from "./types";

export interface SentinelConfig {
  limits: Omit<RiskLimits, "allowMainnet">;
  execution: {
    batchMode: "allOrNothing" | "onlyOne";
    /** LastLedgerSequence = current validated ledger + this offset, refreshed at fire time. */
    lastLedgerOffset: number;
    ladderStepBps: number;
    /** path_find must beat the best OfferCreate-executable route by more than this to veto a fire. */
    routeToleranceBps: number;
    /** Used only by the dry-run signer when no watch address is configured. */
    dryRunAssumedFreeXrp: number;
    quote: { currency: string; issuers: Record<Network, string> };
  };
  autotrade: {
    enabled: boolean;
    network: Network;
    recipe: "swap" | "ladder";
    xrp: number;
    rungs: number;
    slippageBps: number;
    cooldownS: number;
    cancelOnKill: boolean;
    confirmMainnet: boolean;
  };
}

export const DEFAULT_CONFIG: SentinelConfig = {
  limits: {
    maxXrpPerTrade: 50,
    maxXrpPerDay: 200,
    maxTradesPerDay: 20,
    maxSlippageBps: 50,
    maxQuoteAgeS: 10,
    minFreeReserveXrp: 10,
    allowedNetworks: ["testnet", "devnet"],
    minRungs: 2,
    maxRungs: 8,
  },
  execution: {
    batchMode: "allOrNothing",
    lastLedgerOffset: 20,
    ladderStepBps: 10,
    routeToleranceBps: 5,
    dryRunAssumedFreeXrp: 100,
    quote: {
      currency: "RLUSD",
      issuers: {
        mainnet: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De",
        // Ripple's published testnet RLUSD issuer. Verify before relying on it; override via settings.
        testnet: "rQhWct2fv4Vc4KRjRgMrxa8xPN9Zx9iLKV",
        devnet: "rQhWct2fv4Vc4KRjRgMrxa8xPN9Zx9iLKV",
      },
    },
  },
  autotrade: {
    enabled: false,
    network: "testnet",
    recipe: "swap",
    xrp: 10,
    rungs: 4,
    slippageBps: 30,
    cooldownS: 120,
    cancelOnKill: true,
    confirmMainnet: false,
  },
};

export interface ArmedRecipe {
  id: string;
  name: string;
  armed: boolean;
  kind: "swap" | "ladder";
  /** Which signal directions this recipe reacts to. */
  sides: "both" | "buy" | "sell";
  network: Network;
  xrp: number;
  rungs: number;
  slippageBps: number;
  /** Refuse to fire if the signal's lead_bps exceeds this (stale/glitch protection). */
  maxLeadBps: number;
  /** Auto-disarm (and refuse) when the quote is older than this. */
  maxQuoteAgeS: number;
  /** Disarm after the first non-blocked attempt. */
  oneShot: boolean;
  /** ISO timestamp; auto-disarm afterwards. */
  expiresAt?: string;
  confirmMainnet?: boolean;
  disarmedReason?: string;
  lastFiredAt?: string;
}

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : (over as T));
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = k in out ? deepMerge(out[k], v) : v;
  return out as T;
}

export async function readSetting<T = unknown>(key: string): Promise<T | undefined> {
  const rows = await db
    .select()
    .from(sentinelSettings)
    .where(eq(sentinelSettings.key, key))
    .orderBy(desc(sentinelSettings.version))
    .limit(1);
  return rows[0]?.value as T | undefined;
}

export async function writeSetting(key: string, value: unknown): Promise<void> {
  await db.execute(sql`
    insert into sentinel_settings (key, version, value)
    select ${key}, coalesce(max(version), 0) + 1, ${JSON.stringify(value)}::jsonb
    from sentinel_settings where key = ${key}`);
}

/** Code defaults deep-merged with the latest stored override. Unreadable DB → safe defaults. */
export async function getConfig(): Promise<SentinelConfig> {
  try {
    return deepMerge(DEFAULT_CONFIG, await readSetting("config"));
  } catch {
    return DEFAULT_CONFIG;
  }
}

export async function getRecipes(): Promise<ArmedRecipe[]> {
  const v = await readSetting<{ items?: ArmedRecipe[] }>("recipes");
  return Array.isArray(v?.items) ? v.items : [];
}

export async function saveRecipes(items: ArmedRecipe[]): Promise<void> {
  await writeSetting("recipes", { items });
}
