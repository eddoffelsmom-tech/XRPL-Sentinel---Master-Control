import { sql } from "drizzle-orm";
import { db } from "@/db";
import { AUDIT_IMMUTABILITY_SQL } from "./audit-sql";
import { logger } from "./logger";

const log = logger("db-init");

export async function ensureSchemaExtras(): Promise<boolean> {
  try {
    for (const stmt of AUDIT_IMMUTABILITY_SQL) await db.execute(sql.raw(stmt));
    return true;
  } catch (e) {
    log.error("could not install audit immutability trigger (is the schema pushed?)", e);
    return false;
  }
}
