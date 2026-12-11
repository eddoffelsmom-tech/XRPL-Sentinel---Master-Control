import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "sentinel_session";

function secret(): string | null {
  return process.env.SENTINEL_TOKEN || process.env.SENTINEL_PIN || null;
}

function safeEq(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function sessionValue(s: string): string {
  return createHmac("sha256", s).update("sentinel-session-v1").digest("hex");
}

function cookieOf(req: Request, name: string): string | null {
  const raw = req.headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

const LOOPBACK = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

/** True when the request arrived via a proxy/tunnel or a non-loopback host. */
export function looksTunneled(req: Request): boolean {
  const host = req.headers.get("host") ?? "";
  return Boolean(req.headers.get("x-forwarded-for") || req.headers.get("x-forwarded-host")) || !LOOPBACK.test(host);
}

export type AuthResult = { ok: true; mode: "token" | "open" } | { ok: false; status: number; reason: string };

/** Read-only access control. Bearer, ?token=, or HMAC session cookie. Open mode never serves tunneled requests unless explicitly allowed. */
export function authorize(req: Request): AuthResult {
  const s = secret();
  if (!s) {
    if (looksTunneled(req) && process.env.SENTINEL_ALLOW_OPEN_REMOTE !== "1") {
      return { ok: false, status: 403, reason: "open mode refuses non-local requests: set SENTINEL_TOKEN" };
    }
    return { ok: true, mode: "open" };
  }
  const bearer = req.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const q = new URL(req.url).searchParams.get("token");
  const cookie = cookieOf(req, SESSION_COOKIE);
  if ((bearer && safeEq(bearer, s)) || (q && safeEq(q, s)) || (cookie && safeEq(cookie, sessionValue(s)))) {
    return { ok: true, mode: "token" };
  }
  return { ok: false, status: 401, reason: "unauthorized" };
}

/* ── login throttle (in-memory; resets on restart) ── */
const fails = new Map<string, { n: number; first: number }>();
const WINDOW_MS = 10 * 60_000;
const MAX_FAILS = 5;

export function throttled(ip: string, now = Date.now()): boolean {
  const f = fails.get(ip);
  if (!f) return false;
  if (now - f.first > WINDOW_MS) {
    fails.delete(ip);
    return false;
  }
  return f.n >= MAX_FAILS;
}
export function recordFailure(ip: string, now = Date.now()) {
  const f = fails.get(ip);
  if (!f || now - f.first > WINDOW_MS) fails.set(ip, { n: 1, first: now });
  else f.n++;
}
export function clearFailures(ip: string) {
  fails.delete(ip);
}

export function checkPin(pin: string): boolean {
  const s = secret();
  return Boolean(s) && safeEq(pin, s!);
}
