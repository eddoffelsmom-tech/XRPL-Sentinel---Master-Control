import {
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" }).notNull().defaultNow();

// ───────────────────────── Locked contract tables ─────────────────────────

/** Key/value settings. key='settings' holds the (versioned) patch merged over code defaults. */
export const sentinelSettings = pgTable("sentinel_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: ts("updated_at"),
});

export const sentinelSamples = pgTable(
  "sentinel_samples",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: ts("ts"),
    source: text("source").notNull(),
    kind: text("kind").notNull(),
    value: doublePrecision("value").notNull(),
    simulated: boolean("simulated").notNull().default(false),
    meta: jsonb("meta"),
  },
  (t) => [index("sentinel_samples_ts_idx").on(t.ts)],
);

export const sentinelAlerts = pgTable(
  "sentinel_alerts",
  {
    id: text("id").primaryKey(),
    ts: ts("ts"),
    severity: text("severity").notNull(),
    source: text("source").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    actionable: boolean("actionable").notNull().default(false),
    simulated: boolean("simulated").notNull().default(false),
  },
  (t) => [index("sentinel_alerts_ts_idx").on(t.ts)],
);

export const sentinelPredictions = pgTable("sentinel_predictions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: ts("ts"),
  horizonS: integer("horizon_s").notNull(),
  direction: text("direction").notNull(),
  refPrice: doublePrecision("ref_price").notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true, mode: "date" }),
  outcomePrice: doublePrecision("outcome_price"),
  hit: boolean("hit"),
  simulated: boolean("simulated").notNull().default(false),
});

/** APPEND-ONLY (DB trigger installed by db-extras.ts). */
export const sentinelTradeLog = pgTable(
  "sentinel_trade_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: ts("ts"),
    intentId: text("intent_id").notNull(),
    origin: text("origin").notNull(),
    network: text("network").notNull(),
    phase: text("phase").notNull(), // blocked | attempt | simulated | executed | failed
    simulated: boolean("simulated").notNull().default(true),
    intent: jsonb("intent").notNull(),
    decision: jsonb("decision").notNull(),
    detail: text("detail"),
    txHash: text("tx_hash"),
  },
  (t) => [index("sentinel_trade_log_ts_idx").on(t.ts), index("sentinel_trade_log_origin_idx").on(t.origin, t.ts)],
);

export const sentinelHeartbeats = pgTable(
  "sentinel_heartbeats",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: ts("ts"),
    organ: text("organ").notNull(),
    status: text("status").notNull(),
    restarts: integer("restarts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("sentinel_heartbeats_ts_idx").on(t.ts)],
);

// ───────────────────────── Group B: portfolio ─────────────────────────

/** Watch-only addresses. NO key material, ever. */
export const sentinelAccounts = pgTable("sentinel_accounts", {
  id: serial("id").primaryKey(),
  address: text("address").notNull().unique(),
  label: text("label").notNull(),
  kind: text("kind").notNull().default("watch"), // 'watch' | 'slot'
  targetRatio: doublePrecision("target_ratio"), // share of blended value, nullable (no target)
  network: text("network").notNull().default("mainnet"), // additive to the brief; defaults keep it compatible
  createdAt: ts("created_at"),
});

export const sentinelPortfolioSnapshots = pgTable(
  "sentinel_portfolio_snapshots",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: ts("ts"),
    scope: text("scope").notNull(), // 'blended' | 'slots' | 'watch' | <address>
    totalXrp: doublePrecision("total_xrp").notNull(),
    totalUsd: doublePrecision("total_usd"),
    complete: boolean("complete").notNull().default(true),
    payload: jsonb("payload").notNull(),
  },
  (t) => [index("sentinel_portfolio_snapshots_scope_ts_idx").on(t.scope, t.ts)],
);

// ───────────────────────── Group B: maker (paper fills) ─────────────────────────

export const sentinelMakerFills = pgTable(
  "sentinel_maker_fills",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: ts("ts"),
    quoteId: text("quote_id").notNull(),
    side: text("side").notNull(),
    price: doublePrecision("price").notNull(),
    xrp: doublePrecision("xrp").notNull(),
    feeQuote: doublePrecision("fee_quote").notNull().default(0),
    midAtFill: doublePrecision("mid_at_fill").notNull(),
    simulated: boolean("simulated").notNull().default(true),
  },
  (t) => [index("sentinel_maker_fills_ts_idx").on(t.ts)],
);

/** Equity marks: delta = (maker equity) − (hold-the-starting-inventory equity), in quote currency. */
export const sentinelMakerMarks = pgTable(
  "sentinel_maker_marks",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: ts("ts"),
    mid: doublePrecision("mid").notNull(),
    xrp: doublePrecision("xrp").notNull(),
    quote: doublePrecision("quote").notNull(),
    delta: doublePrecision("delta").notNull(),
    simulated: boolean("simulated").notNull().default(true),
  },
  (t) => [index("sentinel_maker_marks_ts_idx").on(t.ts)],
);
