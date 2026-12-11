import { sql } from "drizzle-orm";
import { db } from "@/db";

/**
 * Idempotent DB hardening that drizzle-kit cannot express:
 * the audit log is append-only — UPDATE and DELETE raise an exception.
 * (TRUNCATE is not covered; the app role should not be granted it in production.)
 */
export async function ensureAuditAppendOnly(): Promise<void> {
  await db.execute(sql`
    CREATE OR REPLACE FUNCTION sentinel_trade_log_immutable() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'sentinel_trade_log is append-only';
    END;
    $$ LANGUAGE plpgsql;
  `);
  await db.execute(sql`DROP TRIGGER IF EXISTS sentinel_trade_log_no_mutate ON sentinel_trade_log;`);
  await db.execute(sql`
    CREATE TRIGGER sentinel_trade_log_no_mutate
    BEFORE UPDATE OR DELETE ON sentinel_trade_log
    FOR EACH ROW EXECUTE FUNCTION sentinel_trade_log_immutable();
  `);
}
