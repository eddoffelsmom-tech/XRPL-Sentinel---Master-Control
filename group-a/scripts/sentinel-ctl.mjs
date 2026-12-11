#!/usr/bin/env node
// Operator CLI — the ONLY way to arm recipes or release the kill switch (neither is reachable from the web).
//   node scripts/sentinel-ctl.mjs status
//   node scripts/sentinel-ctl.mjs arm '{"id":"r1","name":"BTC lead buy","kind":"swap","sides":"buy","network":"testnet","xrp":10,"rungs":4,"slippageBps":30,"maxLeadBps":80,"maxQuoteAgeS":8,"oneShot":true}'
//   node scripts/sentinel-ctl.mjs disarm r1
//   node scripts/sentinel-ctl.mjs release-kill
//   node scripts/sentinel-ctl.mjs set-config '{"autotrade":{"enabled":true,"network":"testnet","recipe":"swap","xrp":10}}'
import "dotenv/config";
import pg from "pg";

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const [cmd, arg] = process.argv.slice(2);

async function read(key) {
  const r = await pool.query("select value from sentinel_settings where key=$1 order by version desc limit 1", [key]);
  return r.rows[0]?.value;
}
async function write(key, value) {
  await pool.query(
    "insert into sentinel_settings (key, version, value) select $1, coalesce(max(version),0)+1, $2::jsonb from sentinel_settings where key=$1",
    [key, JSON.stringify(value)],
  );
}

try {
  if (cmd === "status") {
    console.log("kill:", JSON.stringify((await read("kill")) ?? { engaged: false }));
    console.log("config overrides:", JSON.stringify((await read("config")) ?? {}));
    console.log("recipes:", JSON.stringify((await read("recipes"))?.items ?? [], null, 2));
  } else if (cmd === "arm") {
    const r = JSON.parse(arg);
    for (const k of ["id", "name", "kind", "network", "xrp", "slippageBps", "maxLeadBps", "maxQuoteAgeS"]) {
      if (r[k] === undefined) throw new Error(`recipe missing "${k}"`);
    }
    const items = ((await read("recipes"))?.items ?? []).filter((x) => x.id !== r.id);
    items.push({ sides: "both", rungs: 4, oneShot: true, ...r, armed: true, disarmedReason: undefined });
    await write("recipes", { items });
    console.log(`armed ${r.id} (the running server picks it up within seconds)`);
  } else if (cmd === "disarm") {
    const items = ((await read("recipes"))?.items ?? []).map((x) => (x.id === arg ? { ...x, armed: false, disarmedReason: "operator" } : x));
    await write("recipes", { items });
    console.log(`disarmed ${arg}`);
  } else if (cmd === "release-kill") {
    await write("kill", { engaged: false, by: "operator-cli", at: new Date().toISOString() });
    console.log("kill switch released in DB. NOTE: a running server keeps an in-memory latch — restart it to clear.");
  } else if (cmd === "set-config") {
    await write("config", { ...((await read("config")) ?? {}), ...JSON.parse(arg) });
    console.log("config override saved (deep-merged over code defaults)");
  } else {
    console.log("usage: status | arm <json> | disarm <id> | release-kill | set-config <json>");
  }
} finally {
  await pool.end();
}
