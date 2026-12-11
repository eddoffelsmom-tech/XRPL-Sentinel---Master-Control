import { COOKIE, safeEqual, sessionValue, webToken } from "@/lib/sentinel/auth";

export const dynamic = "force-dynamic";

// naive per-process throttle: 8 attempts / 5 min / client
const attempts = new Map<string, number[]>();

export async function POST(req: Request) {
  const token = webToken();
  if (!token) return Response.json({ ok: true, mode: "open" });
  const ip = (req.headers.get("cf-connecting-ip") ?? req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
  const now = Date.now();
  const recent = (attempts.get(ip) ?? []).filter((t) => now - t < 300_000);
  if (recent.length >= 8) return Response.json({ error: "too many attempts" }, { status: 429 });
  recent.push(now);
  attempts.set(ip, recent);

  const body = (await req.json().catch(() => ({}))) as { pin?: unknown };
  if (typeof body.pin !== "string" || !safeEqual(body.pin, token)) {
    return Response.json({ error: "wrong PIN" }, { status: 401 });
  }
  const secure = req.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "";
  return new Response(JSON.stringify({ ok: true }), {
    headers: {
      "content-type": "application/json",
      "set-cookie": `${COOKIE}=${sessionValue(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`,
    },
  });
}
