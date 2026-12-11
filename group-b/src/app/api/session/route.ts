import { NextResponse } from "next/server";
import { SESSION_COOKIE, clearFailures, configuredToken, makeSession, recordFailure, throttled, verifyToken } from "@/lib/sentinel/auth";

export const dynamic = "force-dynamic";

/** PIN → HMAC session cookie (login only; grants read-only access). */
export async function POST(req: Request) {
  if (!configuredToken()) return NextResponse.json({ error: "SENTINEL_TOKEN is not configured; web view is closed" }, { status: 503 });
  const key = (req.headers.get("x-forwarded-for") ?? "local").split(",")[0].trim();
  if (throttled(key)) return NextResponse.json({ error: "too many attempts, try later" }, { status: 429 });
  let pin = "";
  try {
    pin = String(((await req.json()) as { pin?: unknown }).pin ?? "");
  } catch {
    /* empty */
  }
  if (!verifyToken(pin)) {
    recordFailure(key);
    return NextResponse.json({ error: "invalid PIN" }, { status: 401 });
  }
  clearFailures(key);
  const res = NextResponse.json({ ok: true });
  res.cookies.set(SESSION_COOKIE, makeSession() as string, {
    httpOnly: true,
    sameSite: "strict",
    secure: (req.headers.get("x-forwarded-proto") ?? "http") === "https",
    path: "/",
    maxAge: 12 * 3600,
  });
  return res;
}
