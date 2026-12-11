import {
  bigserial,
  boolean,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/** Versioned key/value settings (never holds secrets — see lib/sentinel/redact.ts). */
export const settings = pgTable("sentinel_settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  version: integer("version").notNull().default(1),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** One aligned sample per radar tick: CEX BTC, CEX XRP, XRPL DEX mid. */
export const samples = pgTable(
  "sentinel_samples",
  {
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
  },
  (t) => [index("sentinel_samples_ts_idx").on(t.ts)],
);

export const alerts = pgTable(
  "sentinel_alerts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    organ: text("organ").notNull(),
    kind: text("kind").notNull(),
    severity: text("severity").notNull().default("info"),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    /** false = shadow/blocked decision: logged, never pushed, never trade-eligible. */
    actionable: boolean("actionable").notNull().default(false),
    data: jsonb("data"),
  },
  (t) => [index("sentinel_alerts_ts_idx").on(t.ts)],
);

/** Radar predictions, resolved strictly after the horizon (walk-forward ledger). */
export const predictions = pgTable(
  "sentinel_predictions",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").notNull(), // 'cex_xrp' | 'cex_btc'
    direction: integer("direction").notNull(), // +1 / -1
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
    /** Simulated predictions never feed the live walk-forward verdict. */
    simulated: boolean("simulated").notNull().default(false),
  },
  (t) => [index("sentinel_predictions_ts_idx").on(t.ts)],
);

/**
 * Append-only audit trail for every ExecutionGateway decision.
 * UPDATE/DELETE are rejected by a DB trigger (see lib/sentinel/bootstrap.ts).
 */
export const tradeLog = pgTable(
  "sentinel_trade_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    event: text("event").notNull(), // blocked | simulated | executed | failed | kill_engaged | kill_released
    network: text("network").notNull().default("testnet"),
    xrp: doublePrecision("xrp").notNull().default(0),
    intent: jsonb("intent"),
    decision: jsonb("decision"),
  },
  (t) => [index("sentinel_trade_log_ts_idx").on(t.ts)],
);

export const heartbeats = pgTable("sentinel_heartbeats", {
  organId: text("organ_id").primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  status: text("status").notNull(),
  restarts: integer("restarts").notNull().default(0),
  lastError: text("last_error"),
});
