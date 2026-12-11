import { authorize } from "@/lib/sentinel/auth";
import { getHub } from "@/lib/sentinel/hub";

export const dynamic = "force-dynamic";

/** Read-only immutable snapshot of every organ. The UI never touches the database. */
export async function GET(req: Request) {
  const auth = authorize(req);
  if (!auth.ok) return Response.json({ error: auth.reason }, { status: auth.status });
  try {
    const hub = await getHub();
    return Response.json(
      {
        now: Date.now(),
        mode: auth.mode,
        meta: hub.meta(),
        organs: hub.organs(),
        state: hub.allState(),
        alerts: hub.alerts().slice(0, 20),
      },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return Response.json({ error: "hub unavailable" }, { status: 503 });
  }
}
