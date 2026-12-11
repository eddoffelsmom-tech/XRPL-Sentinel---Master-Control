import { checkPin, clearFailures, recordFailure, SESSION_COOKIE, sessionValue, throttled } from "@/lib/sentinel/auth";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "local";
  if (throttled(ip)) return Response.json({ error: "too many attempts, try later" }, { status: 429 });
  let pin = "";
  try {
    pin = String(((await req.json()) as { pin?: unknown }).pin ?? "");
  } catch {
    /* empty body */
  }
  if (!checkPin(pin)) {
    recordFailure(ip);
    return Response.json({ error: "invalid" }, { status: 401 });
  }
  clearFailures(ip);
  const secure = req.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "";
  const value = sessionValue(process.env.SENTINEL_TOKEN || process.env.SENTINEL_PIN || "");
  return Response.json(
    { ok: true },
    { headers: { "set-cookie": `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure}` } },
  );
}
