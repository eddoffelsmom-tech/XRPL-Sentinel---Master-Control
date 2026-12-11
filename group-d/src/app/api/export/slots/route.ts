import { authorize, denied } from "@/lib/sentinel/auth";
import { listSlots } from "@/lib/sentinel/records-export";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const auth = await authorize(req);
  if (!auth.ok) return denied(auth);
  return Response.json({ slots: await listSlots() }, { headers: { "cache-control": "no-store" } });
}
