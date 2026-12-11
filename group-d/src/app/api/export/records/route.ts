import { authorize, denied } from "@/lib/sentinel/auth";
import { logger } from "@/lib/sentinel/logger";
import { exportFilename, parseExportQuery } from "@/lib/sentinel/records-csv";
import { ROW_CAP, countRecords, streamRecords } from "@/lib/sentinel/records-export";

export const dynamic = "force-dynamic";
const log = logger("export");

/** Read-only CSV of the append-only records table. GET only; gated by authorize(). */
export async function GET(req: Request) {
  const auth = await authorize(req);
  if (!auth.ok) return denied(auth);

  let q;
  try {
    q = parseExportQuery(new URL(req.url).searchParams);
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "bad request" }, { status: 400 });
  }

  const n = await countRecords(q);
  if (n > ROW_CAP) {
    return Response.json({ error: `${n} rows exceeds the ${ROW_CAP} row cap; narrow the date range` }, { status: 413 });
  }
  log.info("records export", { via: auth.via, slot: q.slot, kind: q.kind, network: q.network, rows: n });

  return new Response(streamRecords(q), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${exportFilename(q)}"`,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "x-row-count": String(n),
    },
  });
}
