import { and, asc, eq, gt, gte, lt, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { sentinelTradeLog } from "@/db/schema";
import { CSV_COLUMNS, csvHeader, csvRow, type ExportQuery, type RecordRow } from "./records-csv";

export const ROW_CAP = 200_000;
const PAGE = 2000;

function conditions(q: ExportQuery): SQL[] {
  const c: SQL[] = [];
  if (q.slot !== "*") c.push(eq(sentinelTradeLog.slot, q.slot));
  if (q.kind === "tax") c.push(eq(sentinelTradeLog.status, "executed"));
  if (q.network !== "any") c.push(eq(sentinelTradeLog.network, q.network));
  if (q.from) c.push(gte(sentinelTradeLog.ts, q.from));
  if (q.to) c.push(lt(sentinelTradeLog.ts, q.to));
  return c;
}

export async function countRecords(q: ExportQuery): Promise<number> {
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(sentinelTradeLog)
    .where(and(...conditions(q)));
  return r?.n ?? 0;
}

/** Read-only, keyset-paginated stream (bounded memory regardless of table size). */
export function streamRecords(q: ExportQuery): ReadableStream<Uint8Array> {
  const enc = new TextEncoder();
  let lastId = 0;
  let sentHeader = false;
  let done = false;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        if (!sentHeader) {
          sentHeader = true;
          controller.enqueue(enc.encode("\uFEFF" + csvHeader()));
          return;
        }
        if (done) {
          controller.close();
          return;
        }
        const rows = (await db
          .select()
          .from(sentinelTradeLog)
          .where(and(...conditions(q), gt(sentinelTradeLog.id, lastId)))
          .orderBy(asc(sentinelTradeLog.id))
          .limit(PAGE)) as RecordRow[];
        if (rows.length === 0) {
          done = true;
          controller.close();
          return;
        }
        lastId = rows[rows.length - 1].id;
        if (rows.length < PAGE) done = true;
        // Chronological within a page is guaranteed by id order (append-only table).
        controller.enqueue(enc.encode(rows.map(csvRow).join("")));
      } catch (e) {
        controller.error(e);
      }
    },
  });
}

export async function listSlots() {
  const rows = await db.execute(sql`
    select slot,
           count(*)::int as records,
           count(*) filter (where status = 'executed')::int as executed,
           min(ts) as first_ts,
           max(ts) as last_ts
    from sentinel_trade_log
    group by slot
    order by slot`);
  return rows.rows as Array<{ slot: string; records: number; executed: number; first_ts: string | null; last_ts: string | null }>;
}

export { CSV_COLUMNS };
