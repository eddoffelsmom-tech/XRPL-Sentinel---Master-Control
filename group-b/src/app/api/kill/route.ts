import { isAuthorized } from "@/lib/sentinel/auth";
import { engage, status } from "@/lib/sentinel/killswitch";

export const dynamic = "force-dynamic";

/** ENGAGE-ONLY. Releasing the kill switch is an operator action outside the web surface. */
export async function POST(req: Request) {
  if (!isAuthorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  await engage("engaged from web view");
  return Response.json(await status());
}
