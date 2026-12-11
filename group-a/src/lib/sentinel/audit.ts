import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { desc, sql } from "drizzle-orm";
import { db } from "@/db";
import { sentinelTradeLog } from "@/db/schema";
import { logger } from "./logger";
import { redactDeep } from "./redact";
import type { SubmitStatus, TradeIntent } from "./types";

const log = logger("audit");

export interface AuditEntry {
  intent: Pick<TradeIntent, "id" | "origin" | "recipe" | "network"> & Partial<TradeIntent>;
  status: SubmitStatus;
  reasons: string[];
  detail: string;
  txHash?: string;
  payload?: unknown;
}

/** The DB trigger that makes sentinel_trade_log append-only. Idempotent. */
export async function ensureAuditTrigger(): Promise<void> {
  await db.execute(sql`
    create or replace function sentinel_trade_log_immutable() returns trigger as $$
    begin
      raise exception 'sentinel_trade_log is append-only';
    end;
    $$ language plpgsql`);
  await db.execute(sql`drop trigger if exists sentinel_trade_log_no_mutate on sentinel_trade_log`);
  await db.execute(sql`
    create trigger sentinel_trade_log_no_mutate
    before update or delete on sentinel_trade_log
    for each row execute function sentinel_trade_log_immutable()`);
}

function mirrorPath(): string {
  return process.env.SENTINEL_TRADE_LOG_JSONL ?? path.join(process.cwd(), "data", "trade_log.jsonl");
}

/** Append-only DB row + redacted `trade_log.jsonl` mirror. Returns the DB id. Throws if the DB write fails. */
export async function appendAudit(entry: AuditEntry): Promise<number> {
  const safe = redactDeep(entry);
  const i = safe.intent;
  const rows = await db
    .insert(sentinelTradeLog)
    .values({
      intentId: i.id,
      origin: i.origin,
      recipe: i.recipe,
      network: i.network,
      side: i.side ?? null,
      xrp: i.xrp ?? 0,
      status: safe.status,
      reasons: safe.reasons,
      detail: safe.detail,
      txHash: safe.txHash ?? null,
      payload: (safe.payload ?? null) as never,
    })
    .returning({ id: sentinelTradeLog.id });
  const id = rows[0].id;

  // The mirror is best-effort; the DB row is the source of truth.
  try {
    const p = mirrorPath();
    await mkdir(path.dirname(p), { recursive: true });
    await appendFile(p, JSON.stringify({ id, ts: new Date().toISOString(), ...safe }) + "\n");
  } catch (e) {
    log.warn("jsonl mirror write failed", { error: String(e) });
  }
  return id;
}

export async function dailyUsage(): Promise<{ xrpToday: number; tradesToday: number }> {
  const r = await db.execute(sql`
    select coalesce(sum(xrp), 0)::float8 as xrp, count(*)::int as n
    from sentinel_trade_log
    where status in ('executed', 'simulated')
      and origin is not null
      and recipe in ('swap', 'ladder')
      and ts >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`);
  const row = r.rows[0] as { xrp: number; n: number };
  return { xrpToday: Number(row.xrp), tradesToday: Number(row.n) };
}

export async function recentTrades(limit = 15) {
  return db.select().from(sentinelTradeLog).orderBy(desc(sentinelTradeLog.id)).limit(limit);
}
