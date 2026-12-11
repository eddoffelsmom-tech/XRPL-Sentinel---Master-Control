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

/* ───────────── Contract tables (HANDOFF §2) ───────────── */

export const sentinelSettings = pgTable("sentinel_settings", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  data: jsonb("data").notNull().$type<Record<string, unknown>>(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sentinelSamples = pgTable(
  "sentinel_samples",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    cexMid: doublePrecision("cex_mid"),
    cexSource: text("cex_source"),
    dexMid: doublePrecision("dex_mid"),
    dexBid: doublePrecision("dex_bid"),
    dexAsk: doublePrecision("dex_ask"),
    btcMid: doublePrecision("btc_mid"),
    bidDepthQuote: doublePrecision("bid_depth_quote"),
    askDepthQuote: doublePrecision("ask_depth_quote"),
    simulated: boolean("simulated").notNull().default(false),
  },
  (t) => [index("sentinel_samples_ts_idx").on(t.ts)],
);

export const sentinelAlerts = pgTable(
  "sentinel_alerts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").notNull(),
    kind: text("kind").notNull(),
    severity: text("severity").notNull().default("info"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    actionable: boolean("actionable").notNull().default(false),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
  },
  (t) => [index("sentinel_alerts_ts_idx").on(t.ts)],
);

export const sentinelPredictions = pgTable(
  "sentinel_predictions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    horizonS: integer("horizon_s").notNull(),
    direction: integer("direction").notNull(), // +1 dex mid expected up, -1 down
    gapBps: doublePrecision("gap_bps").notNull(),
    dexMidAtCall: doublePrecision("dex_mid_at_call").notNull(),
    features: jsonb("features").$type<Record<string, unknown>>(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    dexMidAtResolve: doublePrecision("dex_mid_at_resolve"),
    hit: boolean("hit"),
    simulated: boolean("simulated").notNull().default(false),
  },
  (t) => [index("sentinel_predictions_ts_idx").on(t.ts)],
);

/** Append-only (trigger created in hub bootstrap: see `db-extras.ts`). */
export const sentinelTradeLog = pgTable("sentinel_trade_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  intentId: text("intent_id").notNull(),
  origin: text("origin").notNull(),
  recipe: text("recipe").notNull(),
  network: text("network").notNull(),
  side: text("side").notNull(),
  xrp: doublePrecision("xrp").notNull(),
  status: text("status").notNull(),
  decision: jsonb("decision").$type<Record<string, unknown>>(),
  detail: text("detail").notNull().default(""),
  txHash: text("tx_hash"),
});

export const sentinelHeartbeats = pgTable(
  "sentinel_heartbeats",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    organId: text("organ_id").notNull(),
    status: text("status").notNull(),
    detail: text("detail").notNull().default(""),
  },
  (t) => [index("sentinel_heartbeats_organ_ts_idx").on(t.organId, t.ts)],
);

/** Held assets. Owned by Item 5 (portfolio console); the briefing only reads it. */
export const sentinelHoldings = pgTable(
  "sentinel_holdings",
  {
    id: serial("id").primaryKey(),
    currency: text("currency").notNull(),
    issuer: text("issuer").notNull().default(""),
    amount: doublePrecision("amount").notNull().default(0),
    network: text("network").notNull().default("mainnet"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("sentinel_holdings_asset_uq").on(t.network, t.currency, t.issuer)],
);

/* ───────────── Item 7: learner ───────────── */

export const modelVersions = pgTable(
  "model_versions",
  {
    id: serial("id").primaryKey(),
    version: integer("version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    kind: text("kind").notNull().default("logreg"),
    featureNames: jsonb("feature_names").notNull().$type<string[]>(),
    params: jsonb("params").notNull().$type<Record<string, unknown>>(),
    metrics: jsonb("metrics").notNull().$type<Record<string, unknown>>(),
    gatePasses: boolean("gate_passes").notNull().default(false),
    status: text("status").notNull().default("candidate"), // candidate | active | retired | rejected | rolled_back
    parentId: integer("parent_id"),
    note: text("note").notNull().default(""),
  },
  (t) => [uniqueIndex("model_versions_version_uq").on(t.version)],
);

export const featureVectors = pgTable(
  "feature_vectors",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    predictionId: bigint("prediction_id", { mode: "number" }).notNull(),
    features: jsonb("features").notNull().$type<Record<string, number>>(),
    /** Age in seconds of each cached snapshot used to build the vector. */
    cacheAges: jsonb("cache_ages").notNull().$type<Record<string, number | null>>(),
    /** latency, depth counts, source names. */
    venue: jsonb("venue").notNull().$type<Record<string, unknown>>(),
    regime: text("regime").notNull(),
    timeBucket: text("time_bucket").notNull(),
    simulated: boolean("simulated").notNull().default(false),
    label: integer("label"), // 1 hit / 0 miss / null unresolved
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("feature_vectors_prediction_uq").on(t.predictionId),
    index("feature_vectors_ts_idx").on(t.ts),
  ],
);

export const shadowDecisions = pgTable(
  "shadow_decisions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    predictionId: bigint("prediction_id", { mode: "number" }).notNull(),
    modelVersionId: integer("model_version_id"),
    probability: real("probability"),
    decision: text("decision").notNull(), // passed | quiet | blocked
    reason: text("reason").notNull(),
    simulated: boolean("simulated").notNull().default(false),
    outcomeHit: boolean("outcome_hit"),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("shadow_decisions_prediction_uq").on(t.predictionId),
    index("shadow_decisions_decision_idx").on(t.decision),
  ],
);

/* ───────────── Item 8: briefing ───────────── */

export const newsItems = pgTable(
  "news_items",
  {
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
  },
  (t) => [
    uniqueIndex("news_items_url_hash_uq").on(t.urlHash),
    uniqueIndex("news_items_title_hash_uq").on(t.titleHash),
    index("news_items_published_idx").on(t.publishedAt),
  ],
);

export const events = pgTable(
  "events",
  {
    id: serial("id").primaryKey(),
    dedupeKey: text("dedupe_key").notNull(),
    kind: text("kind").notNull(), // calendar | retrain_reminder | backup_reminder
    title: text("title").notNull(),
    dueAt: timestamp("due_at", { withTimezone: true }).notNull(),
    done: boolean("done").notNull().default(false),
    meta: jsonb("meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("events_dedupe_uq").on(t.dedupeKey), index("events_due_idx").on(t.dueAt)],
);

/* ───────────── Item 9: scanner ───────────── */

export const scannerObservations = pgTable(
  "scanner_observations",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    candidateKey: text("candidate_key").notNull(), // CUR:issuer
    spreadBps: doublePrecision("spread_bps"),
    mid: doublePrecision("mid"),
    bidDepthXrp: doublePrecision("bid_depth_xrp"),
    askDepthXrp: doublePrecision("ask_depth_xrp"),
    ammTvlXrp: doublePrecision("amm_tvl_xrp"),
    ammFeeBps: doublePrecision("amm_fee_bps"),
    ammDevBps: doublePrecision("amm_dev_bps"),
    score: doublePrecision("score"),
    flag: text("flag"),
  },
  (t) => [index("scanner_obs_key_ts_idx").on(t.candidateKey, t.ts)],
);
