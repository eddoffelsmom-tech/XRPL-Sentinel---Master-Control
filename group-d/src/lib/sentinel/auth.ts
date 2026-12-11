import crypto from "node:crypto";
import { getSecret } from "./secrets";
import { logger } from "./logger";

/**
 * Single gate for every authenticated route: `authorize(req)`.
 *
 * Credentials (secret store → env): SENTINEL_TOKEN (API/bearer) and/or
 * SENTINEL_PIN (typed on a phone; exchanged for a session cookie).
 *
 * Accepted: `Authorization: Bearer <token>`, `?token=<token>` (convenient for
 * download links, but lands in history/proxy logs — the redactor scrubs our
 * own logs), or the HMAC session cookie issued by /api/login.
 *
 * Open mode (no credentials configured) is allowed ONLY for direct loopback
 * requests; anything that looks tunnelled / proxied / non-local is refused.
 */

const log = logger("auth");

export const COOKIE = "sentinel_session";
const SESSION_S = 12 * 3600;
const MAX_FAILS = 5;
// Client keys come from x-forwarded-for, which a remote caller can spoof to dodge the
// per-client limit — so there is also a global bucket (a deliberate DoS-vs-bruteforce trade-off).
const MAX_GLOBAL_FAILS = 30;
const GLOBAL = "*global*";
const WINDOW_MS = 15 * 60_000;

export type AuthResult =
  | { ok: true; via: "bearer" | "query" | "cookie" | "open" }
  | { ok: false; status: 401 | 403 | 429; reason: string; retryAfterS?: number };

interface Creds {
  token: string | null;
  pin: string | null;
}
let credCache: { at: number; v: Creds } | null = null;

async function creds(): Promise<Creds> {
  if (credCache && Date.now() - credCache.at < 60_000) return credCache.v;
  const v = { token: await getSecret("SENTINEL_TOKEN"), pin: await getSecret("SENTINEL_PIN") };
  credCache = { at: Date.now(), v };
  return v;
}
export function resetAuthCache(): void {
  credCache = null;
  fails.clear();
}

const sha = (s: string) => crypto.createHash("sha256").update(s).digest();
export function safeEqual(a: string, b: string): boolean {
  return crypto.timingSafeEqual(sha(a), sha(b));
}

// ── throttle (in-process; resets on restart — documented limitation) ───────
const fails = new Map<string, { n: number; first: number }>();

export function clientKey(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  return (xff?.split(",")[0]?.trim() || req.headers.get("x-real-ip") || "direct").slice(0, 64);
}
function bucketWait(key: string, max: number, now: number): number {
  const f = fails.get(key);
  if (!f) return 0;
  if (now - f.first > WINDOW_MS) {
    fails.delete(key);
    return 0;
  }
  return f.n >= max ? Math.ceil((f.first + WINDOW_MS - now) / 1000) : 0;
}
function throttled(key: string, now = Date.now()): number {
  return Math.max(bucketWait(key, MAX_FAILS, now), bucketWait(GLOBAL, MAX_GLOBAL_FAILS, now));
}
function bump(key: string, now: number): void {
  const f = fails.get(key);
  if (!f || now - f.first > WINDOW_MS) fails.set(key, { n: 1, first: now });
  else f.n += 1;
}
function recordFail(key: string, now = Date.now()): void {
  bump(key, now);
  bump(GLOBAL, now);
  if (fails.size > 5000) {
    const g = fails.get(GLOBAL);
    fails.clear(); // bound memory under spray
    if (g) fails.set(GLOBAL, g);
  }
}

// ── tunnel / non-loopback detection ─────────────────────────────────────────
// Headers only a real proxy/tunnel adds. NOTE: Next.js itself injects
// x-forwarded-for (socket address), -host, -port and -proto on every request,
// so those are judged by VALUE below, never by mere presence.
const PROXY_ONLY_HEADERS = ["forwarded", "cf-connecting-ip", "cf-ray", "true-client-ip", "x-real-ip", "via", "x-original-forwarded-for"];
const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

const hostName = (h: string) => {
  const x = h.trim().toLowerCase();
  return x.startsWith("[") ? x.slice(0, x.indexOf("]") + 1) : x.split(":")[0];
};

/**
 * Heuristic: is this request anything other than a direct loopback connection?
 * A tunnel that rewrites Host AND strips every forwarding header would defeat
 * it — that is why open mode is only a convenience and token mode is advised.
 */
export function looksTunnelled(req: Request): boolean {
  const h = req.headers;
  if (PROXY_ONLY_HEADERS.some((n) => h.has(n))) return true;
  const xff = h.get("x-forwarded-for");
  if (xff) {
    const hops = xff.split(",").map((x) => x.trim());
    if (hops.length > 1 || !LOOPBACK_IPS.has(hops[0].toLowerCase())) return true;
  }
  const host = h.get("host") ?? new URL(req.url).host;
  if (!LOCAL_HOSTS.has(hostName(host))) return true;
  const fwdHost = h.get("x-forwarded-host");
  if (fwdHost && hostName(fwdHost) !== hostName(host)) return true;
  if (h.get("x-forwarded-proto")?.toLowerCase() === "https") return true;
  return false;
}

// ── session cookie ──────────────────────────────────────────────────────────
function sessionKey(c: Creds): Buffer {
  return crypto.createHash("sha256").update(`sentinel-session|${c.token ?? ""}|${c.pin ?? ""}`).digest();
}
function sign(exp: number, c: Creds): string {
  return crypto.createHmac("sha256", sessionKey(c)).update(String(exp)).digest("base64url");
}
export function makeSessionValue(c: Creds, nowMs = Date.now()): string {
  const exp = Math.floor(nowMs / 1000) + SESSION_S;
  return `${exp}.${sign(exp, c)}`;
}
export function verifySessionValue(v: string, c: Creds, nowMs = Date.now()): boolean {
  const [expS, sig] = v.split(".");
  const exp = Number(expS);
  if (!sig || !Number.isInteger(exp) || exp < Math.floor(nowMs / 1000)) return false;
  return safeEqual(sig, sign(exp, c));
}
function cookieValue(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}

export async function authorize(req: Request): Promise<AuthResult> {
  const c = await creds();
  const key = clientKey(req);

  if (!c.token && !c.pin) {
    if (looksTunnelled(req)) {
      return { ok: false, status: 403, reason: "open mode is refused for proxied/tunnelled/non-local requests — set SENTINEL_TOKEN or SENTINEL_PIN" };
    }
    return { ok: true, via: "open" };
  }

  const wait = throttled(key);
  if (wait > 0) return { ok: false, status: 429, reason: "too many failed attempts", retryAfterS: wait };

  const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const q = new URL(req.url).searchParams.get("token");
  const session = cookieValue(req, COOKIE);

  if (c.token) {
    if (bearer && safeEqual(bearer, c.token)) return { ok: true, via: "bearer" };
    if (q && safeEqual(q, c.token)) return { ok: true, via: "query" };
  }
  if (session && verifySessionValue(session, c)) return { ok: true, via: "cookie" };

  if (bearer || q || session) recordFail(key);
  return { ok: false, status: 401, reason: "unauthorized" };
}

/** Exchange a PIN (or the token) for a session cookie header value. */
export async function login(req: Request, secret: string): Promise<{ ok: true; setCookie: string } | Extract<AuthResult, { ok: false }>> {
  const c = await creds();
  const key = clientKey(req);
  if (!c.token && !c.pin) return { ok: false, status: 403, reason: "no credentials configured (open mode needs no login)" };
  const wait = throttled(key);
  if (wait > 0) return { ok: false, status: 429, reason: "too many failed attempts", retryAfterS: wait };
  const good = (c.pin && safeEqual(secret, c.pin)) || (c.token && safeEqual(secret, c.token));
  if (!good) {
    recordFail(key);
    log.warn("failed login", { client: key });
    return { ok: false, status: 401, reason: "invalid credentials" };
  }
  fails.delete(key);
  const secure = new URL(req.url).protocol === "https:" || req.headers.get("x-forwarded-proto") === "https";
  const setCookie = `${COOKIE}=${makeSessionValue(c)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_S}${secure ? "; Secure" : ""}`;
  return { ok: true, setCookie };
}

export function denied(r: Extract<AuthResult, { ok: false }>): Response {
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (r.retryAfterS) headers["retry-after"] = String(r.retryAfterS);
  return Response.json({ error: r.reason }, { status: r.status, headers });
}
