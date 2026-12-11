import { and, desc, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { alerts, heartbeats, predictions, samples, tradeLog } from "@/db/schema";
import { redactDeep } from "./redact";

/**
 * Store — the only module that touches sentinel tables. Everything written is
 * passed through redaction first. Postgres handles concurrency, so unlike the
 * SQLite design there are no WAL/thread-affinity concerns; the UI never reads
 * the DB directly, only through /api/state snapshots.
 */

export interface AlertInput {
  organ: string;
  kind: string;
  severity?: "info" | "warn" | "critical";
  title: string;
  body?: string;
  actionable?: boolean;
  data?: unknown;
}

export async function insertAlert(a: AlertInput) {
  const r = redactDeep(a);
  const [row] = await db
    .insert(alerts)
    .values({
      organ: r.organ,
      kind: r.kind,
      severity: r.severity ?? "info",
      title: r.title,
      body: r.body ?? "",
      actionable: r.actionable ?? false,
      data: (r.data ?? null) as object | null,
    })
    .returning();
  return row;
}

export async function insertSample(s: typeof samples.$inferInsert) {
  await db.insert(samples).values(s);
}

export async function insertPrediction(p: typeof predictions.$inferInsert) {
  const [row] = await db.insert(predictions).values(p).returning();
  return row;
}

export async function resolvePrediction(id: number, dexMoveBps: number | null, hit: boolean | null) {
  await db
    .update(predictions)
    .set({ resolved: true, resolvedAt: new Date(), dexMoveBps, hit })
    .where(eq(predictions.id, id));
}

export async function recentResolved(limit: number, simulated: boolean) {
  return db
    .select()
    .from(predictions)
    .where(and(eq(predictions.resolved, true), isNotNull(predictions.hit), eq(predictions.simulated, simulated)))
    .orderBy(desc(predictions.id))
    .limit(limit);
}

export async function recentPredictions(limit: number) {
  return db.select().from(predictions).orderBy(desc(predictions.id)).limit(limit);
}

export async function recentAlerts(limit: number) {
  return db.select().from(alerts).orderBy(desc(alerts.id)).limit(limit);
}

export async function recentAudit(limit: number) {
  return db.select().from(tradeLog).orderBy(desc(tradeLog.id)).limit(limit);
}

export async function recentSamples(limit: number) {
  const rows = await db.select().from(samples).orderBy(desc(samples.id)).limit(limit);
  return rows.reverse();
}

export async function appendAudit(e: {
  event: string;
  network: string;
  xrp: number;
  intent?: unknown;
  decision?: unknown;
}) {
  const [row] = await db
    .insert(tradeLog)
    .values({
      event: e.event,
      network: e.network,
      xrp: e.xrp,
      intent: redactDeep(e.intent ?? null) as object | null,
      decision: redactDeep(e.decision ?? null) as object | null,
    })
    .returning();
  return row;
}

/** Usage counters for RiskLedger — derived from the audit log so they survive restarts. */
export async function tradeUsage(now = new Date()) {
  const hourAgo = new Date(now.getTime() - 3600_000);
  const dayAgo = new Date(now.getTime() - 86_400_000);
  const counted = ["executed", "simulated"];
  const [h] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(tradeLog)
    .where(and(inArray(tradeLog.event, counted), gte(tradeLog.ts, hourAgo)));
  const [d] = await db
    .select({ x: sql<number>`coalesce(sum(${tradeLog.xrp}),0)::float8` })
    .from(tradeLog)
    .where(and(inArray(tradeLog.event, counted), gte(tradeLog.ts, dayAgo)));
  return { tradesLastHour: h?.n ?? 0, xrpLast24h: d?.x ?? 0 };
}

export async function upsertHeartbeat(h: { organId: string; status: string; restarts: number; lastError: string | null }) {
  const v = redactDeep(h);
  await db
    .insert(heartbeats)
    .values({ ...v, ts: new Date() })
    .onConflictDoUpdate({
      target: heartbeats.organId,
      set: { ts: new Date(), status: v.status, restarts: v.restarts, lastError: v.lastError },
    });
}

export async function pruneOld(days = 3) {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  await db.delete(samples).where(lt(samples.ts, cutoff));
}
