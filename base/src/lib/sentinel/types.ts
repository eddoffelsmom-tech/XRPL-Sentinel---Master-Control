import type { EdgeReport } from "./radar-math";
import type { PortfolioAggregate, AccountSnapshot } from "./portfolio-math";

export interface FeedHealth {
  mode: "live" | "sim";
  cex: {
    lastOkAt: number | null;
    lastChangeAt: number | null;
    lastError: string | null;
    source: string | null;
    consecutiveErrors: number;
  };
  dex: {
    lastOkAt: number | null;
    lastChangeAt: number | null;
    ledgerIndex: number | null;
    ledgerAdvancedAt: number | null;
    lastError: string | null;
    server: string | null;
    consecutiveErrors: number;
  };
  glitchRejected: number;
}

export interface LagInfo {
  lagS: number;
  corr: number;
  n: number;
}

export interface RadarSignal {
  ts: number;
  source: "cex_xrp" | "cex_btc";
  direction: 1 | -1;
  leaderMoveBps: number;
  gapBps: number;
  actionable: boolean;
}

export interface RadarSnapshot {
  ts: number;
  mode: "live" | "sim";
  simulated: boolean;
  status: "warming" | "stale" | "live";
  prices: {
    btc: number | null;
    xrp: number | null;
    dex: number | null;
    dexBid: number | null;
    dexAsk: number | null;
    dexSpreadBps: number | null;
  };
  moves: { windowS: number; btcBps: number; xrpBps: number; dexBps: number } | null;
  leadLag: { xrp: LagInfo | null; btc: LagInfo | null };
  edge: EdgeReport;
  pending: number;
  lastSignal: RadarSignal | null;
  spark: { xrp: number[]; dex: number[] };
  health: FeedHealth;
}

export type Level = "ok" | "warn" | "down";

export interface FeedStatus {
  level: Level;
  code: string;
  detail: string;
}

export interface WatchdogSnapshot {
  ts: number;
  overall: Level;
  feeds: { cex: FeedStatus; dex: FeedStatus };
  organs: { id: string; name: string; level: Level; detail: string; restarts: number }[];
  db: Level;
  ops: {
    disks: { label: string; level: Level; freeBytes: number; totalBytes: number; freePct: number; detail: string }[];
    logs: { level: Level; ageS: number | null; detail: string };
    backup: { level: Level; status: "ok" | "due" | "overdue" | "never"; ageDays: number | null; detail: string };
    secrets: { level: Level; backend: string; strength: string };
  };
}

export interface PortfolioSnapshot {
  ts: number;
  xrpUsd: number | null;
  accounts: AccountSnapshot[];
  aggregate: PortfolioAggregate;
  note?: string;
}

export interface ScanRow {
  key: string;
  label: string;
  rank: number;
  score: number;
  components: { spread: number; depth: number; amm: number; recency: number; verify: number };
  spreadBps: number | null;
  medianSpreadBps: number | null;
  depthXrp: number | null;
  amm: { exists: boolean; tvlXrp: number | null; feeBps: number | null; devBps: number | null } | null;
  verification: { allowlisted: boolean; domain: boolean; frozen: boolean };
  ageS: number | null;
  flag: "blowout" | "tightening" | null;
  observations: number;
  error: string | null;
}

export interface ScannerSnapshot {
  asOf: number;
  ranked: ScanRow[];
  nextKey: string | null;
  note: string;
}

export interface ModelSummary {
  id: number;
  version: number;
  createdAt: number;
  status: string;
  gatePasses: boolean;
  trainN: number;
  oosN: number;
  selectedN: number;
  hitRate: number | null;
  wilsonLow: number | null;
  baseline: number | null;
  brier: number | null;
  folds: number;
  note: string;
}

export interface ShadowStat {
  decision: string;
  n: number;
  resolved: number;
  hits: number;
}

export interface LearnerSnapshot {
  asOf: number;
  status: "starting" | "insufficient_data" | "ok" | "error";
  gateOpen: boolean;
  active: ModelSummary | null;
  versions: ModelSummary[];
  data: { labelled: number; unresolved: number; lastTrainAt: number | null; lastTrainNote: string };
  shadow: ShadowStat[];
  latest: { predictionId: number; ts: number; probability: number | null; decision: string; reason: string } | null;
  threshold: number;
}

export interface BriefingSnapshot {
  asOf: number;
  context: { assets: string[]; held: string[] };
  highlights: Array<{ source: string; title: string; detail: string; asOf: number }>;
  sources: Array<{ source: string; asOf: number; status: string }>;
  predictability: {
    state: "ready" | "quiet" | "no_model" | "stale";
    probability: number | null;
    rawProbability: number | null;
    n: number | null;
    wfHitRate: number | null;
    wilsonLow: number | null;
    baseline: number | null;
    modelVersion: number | null;
    signalAgeS: number | null;
    note: string;
  };
  note: string;
}
