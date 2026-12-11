/**
 * (DB-free so tests can import it.) Things drizzle-kit cannot express: the append-only trigger on the audit /
 * records table. Idempotent; safe to run on every boot.
 * NOTE: TRUNCATE is not blocked by a row trigger — use a restricted DB role.
 */
export const AUDIT_IMMUTABILITY_SQL = [
  `CREATE OR REPLACE FUNCTION sentinel_trade_log_immutable() RETURNS trigger AS $$
   BEGIN RAISE EXCEPTION 'sentinel_trade_log is append-only'; END; $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS sentinel_trade_log_no_mutate ON sentinel_trade_log`,
  `CREATE TRIGGER sentinel_trade_log_no_mutate BEFORE UPDATE OR DELETE ON sentinel_trade_log
   FOR EACH ROW EXECUTE FUNCTION sentinel_trade_log_immutable()`,
];

