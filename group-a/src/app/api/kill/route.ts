import { engageKill } from "@/lib/sentinel/killswitch";
import { isAuthorized } from "@/lib/sentinel/web-auth";

export const dynamic = "force-dynamic";

/** ENGAGE-ONLY. There is deliberately no release endpoint; release is an operator action (CLI/SQL). */
export async function POST(req: Request) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  let reason = "engaged from web UI";
  try {
    const body = (await req.json()) as { reason?: unknown };
    if (typeof body.reason === "string" && body.reason.trim()) reason = body.reason.trim().slice(0, 200);
  } catch {
    /* no body is fine */
  }
  const state = await engageKill(reason, "web");
  return Response.json({ ok: true, kill: state });
}
