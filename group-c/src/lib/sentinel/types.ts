/** Type-only module: safe to import from UI code. Snapshots are plain JSON. */

export type Severity = "info" | "warn" | "critical";

export interface AlertInput {
  source: string;
  kind: string;
  severity?: Severity;
  title: string;
  body?: string;
  /** Only radar alerts that pass the edge gate may be actionable. */
  actionable?: boolean;
  /** Cooldown bucket. Alerts with the same key inside `cooldownS` are dropped. */
  key?: string;
  cooldownS?: number;
  meta?: Record<string, unknown>;
}
export type Alert = AlertInput & { id: number; ts: number };

export interface Field {
  key: string;
  label: string;
  type: "number" | "boolean" | "text";
  description?: string;
}

export interface TaskInfo {
  name: string;
  lastRunAt: number | null;
  lastOk: boolean | null;
  failures: number;
  lastError: string | null;
}
export interface OrganInfo {
  id: string;
  name: string;
  description: string;
  requires: string[];
  status: "idle" | "running" | "degraded" | "stopped";
  lastBeat: number | null;
  restarts: number;
  tasks: TaskInfo[];
}

export interface EdgeReport {
  n: number;
  hits: number;
  rate: number;
  baseline: number;
  wilsonLow: number;
  wilsonHigh: number;
  edge: number; // wilsonLow - baseline
  minN: number;
  passes: boolean;
  reason: string;
}

/* ── radar ── */
export interface RadarSnapshot {
  asOf: number;
  status: "ok" | "degraded" | "starting" | "simulated";
  cex: { mid: number; source: string; ageS: number; latencyMs: number } | null;
  dex: { mid: number; bid: number; ask: number; spreadBps: number; bidDepthQuote: number; askDepthQuote: number; ageS: number } | null;
  gapBps: number | null;
  btcLeadBps: number | null;
  lagS: number | null;
  edge: EdgeReport;
  openPredictions: number;
  breaker: Record<string, { open: boolean; failures: number }>;
  simulated: boolean;
}

/* ── learner (Item 7) ── */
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
  /** True only when the latest walk-forward passed the edge gate. When false the learner stays quiet. */
  gateOpen: boolean;
  active: ModelSummary | null;
  versions: ModelSummary[];
  data: { labelled: number; unresolved: number; lastTrainAt: number | null; lastTrainNote: string };
  shadow: ShadowStat[];
  latest: { predictionId: number; ts: number; probability: number | null; decision: string; reason: string } | null;
  threshold: number;
}

/* ── briefing (Item 8) ── */
export interface Predictability {
  state: "ready" | "quiet" | "no_model" | "stale";
  /** Present only when state==='ready'. When quiet, no probability is surfaced as a signal. */
  probability: number | null;
  rawProbability: number | null;
  n: number | null;
  wfHitRate: number | null;
  wilsonLow: number | null;
  baseline: number | null;
  modelVersion: number | null;
  signalAgeS: number | null;
  note: string;
}
export interface BriefingSnapshot {
  asOf: number;
  context: { assets: string[]; held: string[]; fromAlerts: string[]; fromAudit: string[] };
  headlines: Array<{
    id: number;
    title: string;
    url: string;
    source: string;
    publishedAt: number | null;
    relevance: number;
    reasons: string[];
  }>;
  events: Array<{ id: number; kind: string; title: string; dueAt: number; overdue: boolean }>;
  predictability: Predictability;
  feeds: Array<{ name: string; ok: boolean; lastFetch: number | null; items: number; error: string | null }>;
  newsTotal: number;
}

/* ── scanner (Item 9) ── */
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
