import { afterEach, describe, expect, it } from "vitest";
import { authorize, COOKIE, safeEqual, sessionValue } from "../src/lib/sentinel/auth";

const H = (o: Record<string, string> = {}) => new Headers(o);
afterEach(() => { delete process.env.SENTINEL_WEB_TOKEN; });

describe("web auth", () => {
  it("safeEqual", () => {
    expect(safeEqual("abc", "abc")).toBe(true);
    expect(safeEqual("abc", "abd")).toBe(false);
    expect(safeEqual("abc", "abcd")).toBe(false);
  });
  it("open mode allows local, refuses tunnel traffic", () => {
    expect(authorize(H()).ok).toBe(true);
    const r = authorize(H({ "cf-connecting-ip": "1.2.3.4" }));
    expect(r.ok).toBe(false);
  });
  it("token mode requires a credential", () => {
    process.env.SENTINEL_WEB_TOKEN = "s3cret-pin";
    expect(authorize(H()).ok).toBe(false);
    expect(authorize(H({ authorization: "Bearer wrong" })).ok).toBe(false);
    expect(authorize(H({ authorization: "Bearer s3cret-pin" })).ok).toBe(true);
    expect(authorize(H(), new URL("http://x/api/state?token=s3cret-pin")).ok).toBe(true);
  });
  it("session cookie is an HMAC, never the raw token", () => {
    process.env.SENTINEL_WEB_TOKEN = "s3cret-pin";
    const v = sessionValue("s3cret-pin");
    expect(v).not.toContain("s3cret-pin");
    expect(authorize(H({ cookie: `${COOKIE}=${v}` })).ok).toBe(true);
    expect(authorize(H({ cookie: `${COOKIE}=s3cret-pin` })).ok).toBe(false);
  });
});
