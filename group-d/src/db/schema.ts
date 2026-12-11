import {
  bigserial,
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/** Versioned settings; latest row is deep-merged over code defaults. */
export const sentinelSettings = pgTable("sentinel_settings", {
  id: serial("id").primaryKey(),
  version: integer("version").notNull(),
  data: jsonb("data").$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sentinelAlerts = pgTable(
  "sentinel_alerts",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    source: text("source").notNull(),
    severity: text("severity").notNull(), // info | warn | crit
    key: text("key").notNull(),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    actionable: boolean("actionable").notNull().default(false),
  },
  (t) => [index("sentinel_alerts_ts_idx").on(t.ts)],
);

export const sentinelHeartbeats = pgTable("sentinel_heartbeats", {
  organId: text("organ_id").primaryKey(),
  state: text("state").notNull(),
  lastBeat: timestamp("last_beat", { withTimezone: true }).notNull(),
  detail: text("detail").notNull().default(""),
});

/**
 * Append-only audit / records log (immutability trigger installed by
 * `db-init.ts`). `slot` labels the wallet / account slot a record belongs to
 * and is the unit of the per-slot CSV export.
 */
export const sentinelTradeLog = pgTable(
  "sentinel_trade_log",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
    slot: text("slot").notNull().default("default"),
    network: text("network").notNull(), // testnet | devnet | mainnet
    recipe: text("recipe").notNull(), // swap | ladder
    side: text("side").notNull(), // buy | sell
    origin: text("origin").notNull(), // manual | radar | maker | recipe
    status: text("status").notNull(), // blocked | simulated | executed | failed
    xrp: numeric("xrp", { precision: 20, scale: 6 }).notNull(),
    quoteAmount: numeric("quote_amount", { precision: 24, scale: 8 }),
    quoteAsset: text("quote_asset"),
    price: numeric("price", { precision: 24, scale: 8 }),
    feeXrp: numeric("fee_xrp", { precision: 20, scale: 6 }),
    txHash: text("tx_hash"),
    detail: text("detail").notNull().default(""),
    intent: jsonb("intent").$type<Record<string, unknown>>().notNull().default({}),
    decision: jsonb("decision").$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index("sentinel_trade_log_slot_ts_idx").on(t.slot, t.ts)],
);
