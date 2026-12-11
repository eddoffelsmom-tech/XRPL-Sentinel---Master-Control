import { desc } from "drizzle-orm";
import { db } from "@/db";
import { sentinelSettings } from "@/db/schema";
import { logger } from "./logger";

const log = logger("settings");

export interface Settings {
  watchdog: { tickS: number; organStaleS: number };
  disk: { warnFreePct: number; critFreePct: number; warnFreeBytes: number; critFreeBytes: number };
  logs: { stallS: number; heartbeatS: number };
  backup: { intervalDays: number; overdueFactor: number; notifyCooldownH: number };
  retention: { alertsDays: number; heartbeatsDays: number };
  notify: { ntfyTopic: string; ntfyServer: string };
}

const GB = 1024 ** 3;
const MB = 1024 ** 2;

export const DEFAULT_SETTINGS: Settings = {
  watchdog: { tickS: 30, organStaleS: 120 },
  disk: { warnFreePct: 10, critFreePct: 3, warnFreeBytes: 2 * GB, critFreeBytes: 500 * MB },
  logs: { stallS: 300, heartbeatS: 60 },
  backup: { intervalDays: 7, overdueFactor: 2, notifyCooldownH: 24 },
  retention: { alertsDays: 30, heartbeatsDays: 7 },
  notify: { ntfyTopic: "", ntfyServer: "https://ntfy.sh" },
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** Deep merge `over` onto `base`; only keys that exist in base survive (typo guard). */
export function deepMerge<T extends Json>(base: T, over: unknown): T {
  if (!isObj(over)) return base;
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) {
    if (!(k in base)) continue;
    const b = base[k];
    if (isObj(b)) out[k] = deepMerge(b, v);
    else if (typeof v === typeof b) out[k] = v;
  }
  return out as T;
}

let cache: { at: number; value: Settings } | null = null;

export async function getSettings(): Promise<Settings> {
  if (cache && Date.now() - cache.at < 30_000) return cache.value;
  let value = DEFAULT_SETTINGS;
  try {
    const rows = await db.select().from(sentinelSettings).orderBy(desc(sentinelSettings.version)).limit(1);
    if (rows[0]) value = deepMerge(DEFAULT_SETTINGS as unknown as Json, rows[0].data) as unknown as Settings;
  } catch (e) {
    log.warn("settings read failed; using defaults", e);
  }
  cache = { at: Date.now(), value };
  return value;
}

export function invalidateSettingsCache(): void {
  cache = null;
}
