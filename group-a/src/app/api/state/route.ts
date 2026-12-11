import { recentTrades } from "@/lib/sentinel/audit";
import { getHub } from "@/lib/sentinel/hub";
import { killState } from "@/lib/sentinel/killswitch";
import { redactDeep } from "@/lib/sentinel/redact";
import { authMode, isAuthorized } from "@/lib/sentinel/web-auth";

export const dynamic = "force-dynamic";

/** Read-only snapshot for the UI: immutable hub states + organ health + recent audit rows. */
export async function GET(req: Request) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const hub = getHub();
  const [kill, trades] = await Promise.all([killState(), recentTrades(15).catch(() => [])]);
  return Response.json(
    redactDeep({
      ts: Date.now(),
      authMode: authMode(),
      kill,
      organs: hub.organs(),
      states: hub.states_(),
      trades,
    }),
    { headers: { "cache-control": "no-store" } },
  );
}
