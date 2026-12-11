import { desc } from "drizzle-orm";
import { db } from "@/db";
import { sentinelAlerts } from "@/db/schema";
import { authorize, denied } from "@/lib/sentinel/auth";
import { getHub } from "@/lib/sentinel/hub";
import type { WatchdogSnapshot } from "@/lib/sentinel/organs/watchdog";

export const dynamic = "force-dynamic";

/** Immutable snapshot for the UI. The UI never reads the DB directly. */
export async function GET(req: Request) {
  const auth = await authorize(req);
  if (!auth.ok) return denied(auth);
  const hub = getHub();
  const alerts = await db.select().from(sentinelAlerts).orderBy(desc(sentinelAlerts.id)).limit(25).catch(() => []);
  return Response.json(
    {
      now: Date.now(),
      uptimeS: Math.round((Date.now() - hub.startedAt) / 1000),
      auth: auth.via,
      watchdog: hub.getState<WatchdogSnapshot>("watchdog") ?? null,
      organs: hub.organs(),
      alerts,
    },
    { headers: { "cache-control": "no-store" } },
  );
}
