import { sql } from "drizzle-orm";
import { db } from "@/db";
import { logger } from "./logger";

const log = logger("db-extras");

/** Things drizzle-kit push cannot express: the append-only trigger on sentinel_trade_log. */
export const IMMUTABLE_STATEMENTS = [
  `CREATE OR REPLACE FUNCTION sentinel_trade_log_immutable() RETURNS trigger AS $$
   BEGIN RAISE EXCEPTION 'sentinel_trade_log is append-only'; END; $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS sentinel_trade_log_no_mutate ON sentinel_trade_log`,
  `CREATE TRIGGER sentinel_trade_log_no_mutate BEFORE UPDATE OR DELETE ON sentinel_trade_log
   FOR EACH ROW EXECUTE FUNCTION sentinel_trade_log_immutable()`,
];

export async function ensureDbExtras(): Promise<void> {
  try {
    for (const stmt of IMMUTABLE_STATEMENTS) await db.execute(sql.raw(stmt));
  } catch (e) {
    log.error("could not install audit immutability trigger (tables missing? run drizzle-kit push)", e);
  }
}
