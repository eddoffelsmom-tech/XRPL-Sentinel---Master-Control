// Read-only web auth. SENTINEL_TOKEN is the shared PIN/token. If it is not configured the web view is
// CLOSED (fail closed): there is no "open mode" because the preview may sit behind a tunnel/proxy.
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "sentinel_session";
const SESSION_TTL_MS = 12 * 3600_000;

export function configuredToken(): string | null {
  const t = process.env.SENTINEL_TOKEN;
  return t && t.length >= 8 ? t : null;
}

const sha = (s: string) => createHash("sha256").update(s).digest();
export const safeEqual = (a: string, b: string) => timingSafeEqual(sha(a), sha(b));

const sign = (payload: string, token: string) => createHmac("sha256", token).update(`session:${payload}`).digest("hex");

export function makeSession(now = Date.now()): string | null {
  const t = configuredToken();
  if (!t) return null;
  const exp = String(now + SESSION_TTL_MS);
  return `${exp}.${sign(exp, t)}`;
}

export function verifySession(value: string | undefined | null, now = Date.now()): boolean {
  const t = configuredToken();
  if (!t || !value) return false;
  const [exp, mac] = value.split(".");
  if (!exp || !mac || !/^\d+$/.test(exp) || Number(exp) < now) return false;
  return safeEqual(mac, sign(exp, t));
}

export function verifyToken(candidate: string | null | undefined): boolean {
  const t = configuredToken();
  return !!t && !!candidate && safeEqual(candidate, t);
}

function cookieValue(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

/** Bearer header, ?token=, or HMAC session cookie. */
export function isAuthorized(req: Request): boolean {
  if (!configuredToken()) return false;
  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  if (verifyToken(bearer)) return true;
  if (verifyToken(new URL(req.url).searchParams.get("token"))) return true;
  return verifySession(cookieValue(req.headers.get("cookie"), SESSION_COOKIE));
}

// In-process login throttle (resets on restart).
const attempts = new Map<string, { n: number; first: number }>();
const WINDOW_MS = 5 * 60_000;
const MAX_FAILS = 5;

export function throttled(key: string, now = Date.now()): boolean {
  const a = attempts.get(key);
  if (!a || now - a.first > WINDOW_MS) return false;
  return a.n >= MAX_FAILS;
}
export function recordFailure(key: string, now = Date.now()): void {
  const a = attempts.get(key);
  if (!a || now - a.first > WINDOW_MS) attempts.set(key, { n: 1, first: now });
  else a.n++;
}
export function clearFailures(key: string): void {
  attempts.delete(key);
}
