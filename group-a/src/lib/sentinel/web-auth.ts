import { timingSafeEqual } from "node:crypto";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function authMode(): "token" | "open" {
  return process.env.SENTINEL_WEB_TOKEN ? "token" : "open";
}

/**
 * Read-only web access. With SENTINEL_WEB_TOKEN set, requires `Authorization: Bearer <token>` or
 * `?token=`. Without it the UI runs in OPEN mode (it exposes status only; there is no signing,
 * trading or arming endpoint — only an engage-only kill switch).
 */
export function isAuthorized(req: Request): boolean {
  const token = process.env.SENTINEL_WEB_TOKEN;
  if (!token) return true;
  const bearer = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const query = new URL(req.url).searchParams.get("token") ?? "";
  return (bearer !== "" && safeEqual(bearer, token)) || (query !== "" && safeEqual(query, token));
}
