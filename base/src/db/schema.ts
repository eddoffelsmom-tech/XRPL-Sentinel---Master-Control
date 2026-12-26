import {
  bigint,
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * Base is canonical for the spine: settings key/value/version (not group-c's
 * id/data); samples aligned CEX/XRPL columns (not group-b source/kind/value or
 * group-c alternate price names); alerts bigint id + organ/kind/data (not
 * group-b text id/source or group-c source/meta); predictions retain base's
 * radar columns and integer direction (not group-b refPrice/text direction or
 * group-c call-price/features); trade_log retains base event/network/xrp and
 * JSON intent/decision (not group-b/c required intentId/origin/phase fields);
 * heartbeats retain base organId primary key (not generated id/organ columns).
 * Group B and C tables below are additive; no group folders are removed.
 */

/** Versioned settings; values must never contain secrets. */
export const settings = pgTable("sentinel_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One aligned sample per radar tick: CEX BTC, CEX XRP, XRPL DEX mid. */
export const samples = pgTable("sentinel_samples", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  cexBtc: doublePrecision("cex_btc"),
  cexXrp: doublePrecision("cex_xrp"),
  dexMid: doublePrecision("dex_mid"),
  dexBid: doublePrecision("dex_bid"),
  dexAsk: doublePrecision("dex_ask"),
  ledgerIndex: integer("ledger_index"),
  cexSource: text("cex_source"),
  simulated: boolean("simulated").notNull().default(false),
}, (t) => [index("sentinel_samples_ts_idx").on(t.ts)]);

export const alerts = pgTable("sentinel_alerts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  organ: text("organ").notNull(),
  kind: text("kind").notNull(),
  severity: text("severity").notNull().default("info"),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  actionable: boolean("actionable").notNull().default(false),
  data: jsonb("data"),
}, (t) => [index("sentinel_alerts_ts_idx").on(t.ts)]);

export const predictions = pgTable("sentinel_predictions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  source: text("source").notNull(),
  direction: integer("direction").notNull(),
  triggerMoveBps: doublePrecision("trigger_move_bps").notNull(),
  gapBps: doublePrecision("gap_bps").notNull(),
  horizonS: integer("horizon_s").notNull(),
  entryDexMid: doublePrecision("entry_dex_mid").notNull(),
  uncondBaseline: doublePrecision("uncond_baseline").notNull().default(0.5),
  resolved: boolean("resolved").notNull().default(false),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  dexMoveBps: doublePrecision("dex_move_bps"),
  hit: boolean("hit"),
  actionable: boolean("actionable").notNull().default(false),
  simulated: boolean("simulated").notNull().default(false),
}, (t) => [index("sentinel_predictions_ts_idx").on(t.ts)]);

/** Append-only: bootstrap/db-init must reject UPDATE and DELETE via DB trigger. */
export const tradeLog = pgTable("sentinel_trade_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  event: text("event").notNull(),
  network: text("network").notNull().default("testnet"),
  xrp: doublePrecision("xrp").notNull().default(0),
  intent: jsonb("intent"),
  decision: jsonb("decision"),
}, (t) => [index("sentinel_trade_log_ts_idx").on(t.ts)]);

export const heartbeats = pgTable("sentinel_heartbeats", {
  organId: text("organ_id").primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  status: text("status").notNull(),
  restarts: integer("restarts").notNull().default(0),
  lastError: text("last_error"),
});

/** Group B: watch-only accounts; never store secret/signing key material. */
export const sentinelAccounts = pgTable("sentinel_accounts", {
  id: serial("id").primaryKey(),
  address: text("address").notNull().unique(),
  label: text("label").notNull(),
  kind: text("kind").notNull().default("watch"),
  targetRatio: doublePrecision("target_ratio"),
  network: text("network").notNull().default("mainnet"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sentinelPortfolioSnapshots = pgTable("sentinel_portfolio_snapshots", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  scope: text("scope").notNull(),
  totalXrp: doublePrecision("total_xrp").notNull(),
  totalUsd: doublePrecision("total_usd"),
  complete: boolean("complete").notNull().default(true),
  payload: jsonb("payload").notNull(),
}, (t) => [index("sentinel_portfolio_snapshots_scope_ts_idx").on(t.scope, t.ts)]);

/** Paper fills and marks only. */
export const sentinelMakerFills = pgTable("sentinel_maker_fills", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  quoteId: text("quote_id").notNull(),
  side: text("side").notNull(),
  price: doublePrecision("price").notNull(),
  xrp: doublePrecision("xrp").notNull(),
  feeQuote: doublePrecision("fee_quote").notNull().default(0),
  midAtFill: doublePrecision("mid_at_fill").notNull(),
  simulated: boolean("simulated").notNull().default(true),
}, (t) => [index("sentinel_maker_fills_ts_idx").on(t.ts)]);

export const sentinelMakerMarks = pgTable("sentinel_maker_marks", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  mid: doublePrecision("mid").notNull(),
  xrp: doublePrecision("xrp").notNull(),
  quote: doublePrecision("quote").notNull(),
  delta: doublePrecision("delta").notNull(),
  simulated: boolean("simulated").notNull().default(true),
}, (t) => [index("sentinel_maker_marks_ts_idx").on(t.ts)]);

/** Group C holdings table, uniquely identified by network/currency/issuer. */
export const sentinelHoldings = pgTable("sentinel_holdings", {
  id: serial("id").primaryKey(),
  currency: text("currency").notNull(),
  issuer: text("issuer").notNull().default(""),
  amount: doublePrecision("amount").notNull().default(0),
  network: text("network").notNull().default("mainnet"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("sentinel_holdings_asset_uq").on(t.network, t.currency, t.issuer)]);

export const modelVersions = pgTable("model_versions", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  kind: text("kind").notNull().default("logreg"),
  featureNames: jsonb("feature_names").notNull().$type<string[]>(),
  params: jsonb("params").notNull().$type<Record<string, unknown>>(),
  metrics: jsonb("metrics").notNull().$type<Record<string, unknown>>(),
  gatePasses: boolean("gate_passes").notNull().default(false),
  status: text("status").notNull().default("candidate"),
  parentId: integer("parent_id"),
  note: text("note").notNull().default(""),
}, (t) => [uniqueIndex("model_versions_version_uq").on(t.version)]);

export const featureVectors = pgTable("feature_vectors", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  predictionId: bigint("prediction_id", { mode: "number" }).notNull(),
  features: jsonb("features").notNull().$type<Record<string, number>>(),
  cacheAges: jsonb("cache_ages").notNull().$type<Record<string, number | null>>(),
  venue: jsonb("venue").notNull().$type<Record<string, unknown>>(),
  regime: text("regime").notNull(),
  timeBucket: text("time_bucket").notNull(),
  simulated: boolean("simulated").notNull().default(false),
  label: integer("label"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (t) => [uniqueIndex("feature_vectors_prediction_uq").on(t.predictionId), index("feature_vectors_ts_idx").on(t.ts)]);

export const shadowDecisions = pgTable("shadow_decisions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  predictionId: bigint("prediction_id", { mode: "number" }).notNull(),
  modelVersionId: integer("model_version_id"),
  probability: real("probability"),
  decision: text("decision").notNull(),
  reason: text("reason").notNull(),
  simulated: boolean("simulated").notNull().default(false),
  outcomeHit: boolean("outcome_hit"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
}, (t) => [uniqueIndex("shadow_decisions_prediction_uq").on(t.predictionId), index("shadow_decisions_decision_idx").on(t.decision)]);

export const newsItems = pgTable("news_items", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  urlHash: text("url_hash").notNull(),
  titleHash: text("title_hash").notNull(),
  title: text("title").notNull(),
  url: text("url").notNull(),
  source: text("source").notNull(),
  summary: text("summary").notNull().default(""),
  publishedAt: timestamp("published_at", { withTimezone: true }),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  relevance: real("relevance").notNull().default(0),
  reasons: jsonb("reasons").$type<string[]>(),
}, (t) => [uniqueIndex("news_items_url_hash_uq").on(t.urlHash), uniqueIndex("news_items_title_hash_uq").on(t.titleHash), index("news_items_published_idx").on(t.publishedAt)]);

export const events = pgTable("events", {
  id: serial("id").primaryKey(),
  dedupeKey: text("dedupe_key").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
  done: boolean("done").notNull().default(false),
  meta: jsonb("meta").$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [uniqueIndex("events_dedupe_uq").on(t.dedupeKey), index("events_due_idx").on(t.dueAt)]);

export const scannerObservations = pgTable("scanner_observations", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  candidateKey: text("candidate_key").notNull(),
  spreadBps: doublePrecision("spread_bps"),
  mid: doublePrecision("mid"),
  bidDepthXrp: doublePrecision("bid_depth_xrp"),
  askDepthXrp: doublePrecision("ask_depth_xrp"),
  ammTvlXrp: doublePrecision("amm_tvl_xrp"),
  ammFeeBps: doublePrecision("amm_fee_bps"),
  ammDevBps: doublePrecision("amm_dev_bps"),
  score: doublePrecision("score"),
  flag: text("flag"),
}, (t) => [index("scanner_obs_key_ts_idx").on(t.candidateKey, t.ts)]);
