import { desc } from "drizzle-orm";
import { db } from "@/db";
import { sentinelSettings } from "@/db/schema";

export interface Candidate {
  currency: string; // 3-char or 40-hex
  issuer: string;
  label: string;
  /** Operator-curated allowlist flag. On-ledger evidence is added by the scanner. */
  verified: boolean;
}

export interface NewsFeedCfg {
  name: string;
  url: string;
}

export interface Settings {
  radar: {
    enabled: boolean;
    quoteCurrency: string; // XRP/<quote>
    quoteIssuer: string;
    tickS: number;
    horizonS: number;
    minGapBps: number;
    predictionCooldownS: number;
    alertCooldownS: number;
    minEdgeN: number;
    simulate: boolean;
  };
  learner: {
    enabled: boolean;
    retrainEveryS: number;
    minTrainN: number;
    wfMinTrain: number;
    wfStep: number;
    threshold: number;
    l2: number;
    minOosN: number;
    maxSamples: number;
    /** Rollback if the active model's live shadow Wilson-upper bound falls below baseline for ≥ this many decisions. */
    rollbackMinN: number;
  };
  briefing: {
    enabled: boolean;
    refreshS: number;
    feeds: NewsFeedCfg[];
    watch: string[]; // extra assets/keywords when holdings is empty
    retrainReminderDays: number;
    backupReminderDays: number;
    calendar: Array<{ title: string; at: string }>;
    maxItemAgeDays: number;
  };
  scanner: {
    enabled: boolean;
    staggerS: number;
    candidates: Candidate[];
    /** Depth window around mid, in bps. */
    depthBps: number;
    blowoutMult: number;
    blowoutMinAddBps: number;
    tightenMult: number;
    historyN: number;
    flagCooldownS: number;
  };
  retentionDays: number;
}

export const DEFAULT_SETTINGS: Settings = {
  radar: {
    enabled: true,
    quoteCurrency: "524C555344000000000000000000000000000000",
    quoteIssuer: "rMxCKbEDwqr76QuheSUMdEGf4B9xJ8m5De",
    tickS: 3,
    horizonS: 60,
    minGapBps: 12,
    predictionCooldownS: 20,
    alertCooldownS: 120,
    minEdgeN: 30,
    simulate: false,
  },
  learner: {
    enabled: true,
    retrainEveryS: 600,
    minTrainN: 80,
    wfMinTrain: 50,
    wfStep: 20,
    threshold: 0.55,
    l2: 0.05,
    minOosN: 30,
    maxSamples: 5000,
    rollbackMinN: 30,
  },
  briefing: {
    enabled: true,
    refreshS: 600,
    feeds: [
      { name: "CoinDesk", url: "https://www.coindesk.com/arc/outboundfeeds/rss/" },
      { name: "Cointelegraph", url: "https://cointelegraph.com/rss" },
      { name: "Google News", url: "https://news.google.com/rss/search?q=XRP+OR+XRPL+OR+RLUSD+when:7d&hl=en-US&gl=US&ceid=US:en" },
    ],
    watch: ["XRP", "RLUSD"],
    retrainReminderDays: 7,
    backupReminderDays: 7,
    calendar: [],
    maxItemAgeDays: 7,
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
  retentionDays: 14,
};

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** Deep merge: objects merge recursively, arrays/scalars from `over` replace. */
export function deepMerge<T>(base: T, over: unknown): T {
  if (!isObj(base) || !isObj(over)) return (over === undefined ? base : (over as T));
  const out: Json = { ...base };
  for (const [k, v] of Object.entries(over)) {
    out[k] = k in base ? deepMerge((base as Json)[k], v) : v;
  }
  return out as T;
}

let cached: Settings = DEFAULT_SETTINGS;
let cachedVersion = 0;

export async function loadSettings(): Promise<Settings> {
  try {
    const rows = await db.select().from(sentinelSettings).orderBy(desc(sentinelSettings.version)).limit(1);
    if (rows[0]) {
      cached = deepMerge(DEFAULT_SETTINGS, rows[0].data);
      cachedVersion = rows[0].version;
    }
  } catch {
    // keep defaults; DB problems are surfaced by organs/heartbeats
  }
  return cached;
}

export function getSettings(): Settings {
  return cached;
}
export function settingsVersion(): number {
  return cachedVersion;
}

/** Append a new settings version (operator tooling / tests). Not exposed over HTTP. */
export async function saveSettings(patch: unknown): Promise<number> {
  const next = cachedVersion + 1;
  const merged = deepMerge(cached, patch);
  await db.insert(sentinelSettings).values({ version: next, data: merged as unknown as Json });
  cached = merged;
  cachedVersion = next;
  return next;
}
