import { authorize } from "@/lib/sentinel/auth";
import { engageKill } from "@/lib/sentinel/killswitch";

export const dynamic = "force-dynamic";

/**
 * Engage-only kill switch (fail-safe direction). Requires token auth — disabled
 * in open mode. Releasing is host-only (scripts/sentinel-release-kill.mjs).
 * This is NOT a signing endpoint: it can only stop things.
 */
export async function POST(req: Request) {
  const a = authorize(req.headers, new URL(req.url));
  if (!a.ok) return Response.json({ error: a.error }, { status: a.status });
  if (a.mode !== "token") return Response.json({ error: "set SENTINEL_WEB_TOKEN to enable remote kill" }, { status: 403 });
  await engageKill("engaged from web view", "web");
  return Response.json({ ok: true });
}
