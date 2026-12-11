import { denied, login } from "@/lib/sentinel/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  let secret = "";
  try {
    const body = (await req.json()) as { pin?: unknown };
    secret = typeof body.pin === "string" ? body.pin.slice(0, 256) : "";
  } catch {
    return Response.json({ error: "bad request" }, { status: 400 });
  }
  if (!secret) return Response.json({ error: "pin required" }, { status: 400 });
  const r = await login(req, secret);
  if (!r.ok) return denied(r);
  return Response.json({ ok: true }, { headers: { "set-cookie": r.setCookie, "cache-control": "no-store" } });
}
