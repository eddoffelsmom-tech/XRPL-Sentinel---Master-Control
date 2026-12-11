import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Read-only web-layer auth. The web layer has NO signing endpoints — this only
 * gates who may *see* data (and engage the fail-safe kill switch).
 *
 * SENTINEL_WEB_TOKEN set   -> every request needs it (Bearer header, ?token=, or session cookie from /login)
 * SENTINEL_WEB_TOKEN unset -> "open" mode: read-only view works locally, kill endpoint disabled,
 *                             and requests that arrived via Cloudflare Tunnel are refused.
 */

export const COOKIE = "sentinel_session";

export function webToken(): string | null {
  const t = process.env.SENTINEL_WEB_TOKEN?.trim();
  return t ? t : null;
}

export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Cookie value is an HMAC of a constant — never the raw token. */
export function sessionValue(token: string): string {
  return createHmac("sha256", token).update("sentinel-session-v1").digest("hex");
}

function cookieFrom(header: string | null, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}

export type AuthResult = { ok: true; mode: "token" | "open" } | { ok: false; status: 401 | 403; error: string };

export function authorize(headers: Headers, url?: URL): AuthResult {
  const token = webToken();
  if (!token) {
    if (headers.get("cf-connecting-ip") || headers.get("cf-ray")) {
      return { ok: false, status: 403, error: "Set SENTINEL_WEB_TOKEN before exposing this view through a tunnel." };
    }
    return { ok: true, mode: "open" };
  }
  const bearer = headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (bearer && safeEqual(bearer, token)) return { ok: true, mode: "token" };
  const q = url?.searchParams.get("token");
  if (q && safeEqual(q, token)) return { ok: true, mode: "token" };
  const cookie = cookieFrom(headers.get("cookie"), COOKIE);
  if (cookie && safeEqual(cookie, sessionValue(token))) return { ok: true, mode: "token" };
  return { ok: false, status: 401, error: "unauthorized" };
}
