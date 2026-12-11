import { isAuthorized } from "@/lib/sentinel/auth";
import { getHub } from "@/lib/sentinel/hub";
import { status as killStatus } from "@/lib/sentinel/killswitch";

export const dynamic = "force-dynamic";

/** Read-only: immutable hub snapshots only. The UI never touches the database. */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const hub = getHub();
  return Response.json(
    { ts: Date.now(), kill: await killStatus(), organs: hub.organs(), states: hub.allStates() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
