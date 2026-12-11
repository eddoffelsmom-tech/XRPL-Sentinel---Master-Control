import { authorize } from "@/lib/sentinel/auth";
import { buildState } from "@/lib/sentinel/snapshot";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const a = authorize(req.headers, new URL(req.url));
  if (!a.ok) return Response.json({ error: a.error }, { status: a.status });
  try {
    return Response.json(await buildState(a.mode), { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "state unavailable" }, { status: 503 });
  }
}
