// Host-only: release the kill switch. Intentionally NOT exposed over HTTP.
// Usage: node scripts/sentinel-release-kill.mjs
import "dotenv/config";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
try {
  await pool.query(
    `insert into sentinel_settings (key, value) values ('kill_switch', $1::jsonb)
     on conflict (key) do update set value = excluded.value, version = sentinel_settings.version + 1, updated_at = now()`,
    [JSON.stringify({ engaged: false, reason: "", ts: new Date().toISOString() })],
  );
  await pool.query(
    `insert into sentinel_trade_log (event, network, xrp, decision) values ('kill_released', '-', 0, $1::jsonb)`,
    [JSON.stringify({ actor: "host-cli" })],
  );
  console.log("Kill switch released (audit entry written).");
} finally {
  await pool.end();
}
