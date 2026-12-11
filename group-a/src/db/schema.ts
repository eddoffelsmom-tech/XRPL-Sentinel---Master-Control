import {
  bigserial,
  boolean,
  doublePrecision,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  unique,
} from "drizzle-orm/pg-core";

/** Versioned key/value settings. The latest `version` per `key` wins; older rows are history. */
export const sentinelSettings = pgTable(
  "sentinel_settings",
  {
    id: serial("id").primaryKey(),
    key: text("key").notNull(),
    version: integer("version").notNull(),
    value: jsonb("value").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique("sentinel_settings_key_version").on(t.key, t.version)],
);

export const sentinelSamples = pgTable("sentinel_samples", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  source: text("source").notNull(),
  mid: doublePrecision("mid"),
  payload: jsonb("payload"),
});

export const sentinelAlerts = pgTable("sentinel_alerts", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  kind: text("kind").notNull(),
  severity: text("severity").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  actionable: boolean("actionable").notNull().default(false),
  simulated: boolean("simulated").notNull().default(false),
  data: jsonb("data"),
});

export const sentinelPredictions = pgTable("sentinel_predictions", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  horizonS: integer("horizon_s").notNull(),
  direction: text("direction").notNull(),
  entryMid: doublePrecision("entry_mid").notNull(),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  hit: boolean("hit"),
  simulated: boolean("simulated").notNull().default(false),
});

/** APPEND-ONLY audit log. A DB trigger (see lib/sentinel/audit.ts) rejects UPDATE/DELETE. */
export const sentinelTradeLog = pgTable("sentinel_trade_log", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  intentId: text("intent_id").notNull(),
  origin: text("origin").notNull(),
  recipe: text("recipe").notNull(),
  network: text("network").notNull(),
  side: text("side"),
  xrp: doublePrecision("xrp").notNull().default(0),
  status: text("status").notNull(),
  reasons: jsonb("reasons"),
  detail: text("detail"),
  txHash: text("tx_hash"),
  payload: jsonb("payload"),
});

export const sentinelHeartbeats = pgTable("sentinel_heartbeats", {
  organId: text("organ_id").primaryKey(),
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  status: text("status").notNull(),
  detail: text("detail"),
});
