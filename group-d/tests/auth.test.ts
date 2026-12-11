import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

let authorize: typeof import("../src/lib/sentinel/auth").authorize;
let login: typeof import("../src/lib/sentinel/auth").login;
let resetAuthCache: typeof import("../src/lib/sentinel/auth").resetAuthCache;
let makeSessionValue: typeof import("../src/lib/sentinel/auth").makeSessionValue;
let verifySessionValue: typeof import("../src/lib/sentinel/auth").verifySessionValue;
let tmp: string;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sent-auth-"));
  process.env.SENTINEL_SECRET_BACKEND = "file";
  process.env.SENTINEL_SECRETS_DIR = tmp;
  process.env.SENTINEL_LOG_DIR = tmp;
  ({ authorize, login, resetAuthCache, makeSessionValue, verifySessionValue } = await import("../src/lib/sentinel/auth"));
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
beforeEach(() => {
  delete process.env.SENTINEL_TOKEN;
  delete process.env.SENTINEL_PIN;
  resetAuthCache();
});

const req = (url = "http://localhost:3000/api/x", headers: Record<string, string> = {}) => new Request(url, { headers });

describe("open mode (no credentials configured)", () => {
  it("allows direct loopback", async () => expect(await authorize(req())).toEqual({ ok: true, via: "open" }));
  it("refuses proxied/tunnelled requests", async () => {
    for (const h of <Record<string, string>[]>[{ "x-forwarded-for": "1.2.3.4" }, { "cf-connecting-ip": "1.2.3.4" }, { forwarded: "for=1.2.3.4" }]) {
      expect(await authorize(req("http://localhost:3000/api/x", h))).toMatchObject({ ok: false, status: 403 });
    }
  });
  it("allows loopback even with the headers Next.js injects itself", async () => {
    const injected = { "x-forwarded-for": "::ffff:127.0.0.1", "x-forwarded-host": "localhost:3000", "x-forwarded-port": "3000", "x-forwarded-proto": "http" };
    expect(await authorize(req("http://localhost:3000/api/x", injected))).toEqual({ ok: true, via: "open" });
  });
  it("refuses a spoofed/real remote client IP, multi-hop chains, mismatched forwarded host and https proxies", async () => {
    const base = { "x-forwarded-host": "localhost:3000", "x-forwarded-proto": "http" };
    for (const h of <Record<string, string>[]>[
      { ...base, "x-forwarded-for": "203.0.113.9" },
      { ...base, "x-forwarded-for": "127.0.0.1, 203.0.113.9" },
      { "x-forwarded-for": "::1", "x-forwarded-host": "evil.example" },
      { "x-forwarded-for": "::1", "x-forwarded-proto": "https" },
    ]) {
      expect(await authorize(req("http://localhost:3000/api/x", { host: "localhost:3000", ...h })), JSON.stringify(h)).toMatchObject({ ok: false, status: 403 });
    }
  });
  it("refuses non-local Host", async () => {
    expect(await authorize(req("http://abc.trycloudflare.com/api/x", { host: "abc.trycloudflare.com" }))).toMatchObject({ ok: false, status: 403 });
    expect(await authorize(req("http://192.168.1.5:3000/api/x", { host: "192.168.1.5:3000" }))).toMatchObject({ ok: false, status: 403 });
  });
});

describe("token mode", () => {
  beforeEach(() => {
    process.env.SENTINEL_TOKEN = "tok-123456789";
    process.env.SENTINEL_PIN = "4321";
  });
  it("rejects missing / wrong credentials", async () => {
    expect(await authorize(req())).toMatchObject({ ok: false, status: 401 });
    expect(await authorize(req("http://localhost/api/x", { authorization: "Bearer nope" }))).toMatchObject({ ok: false, status: 401 });
  });
  it("accepts bearer and ?token=", async () => {
    expect(await authorize(req("http://localhost/api/x", { authorization: "Bearer tok-123456789" }))).toEqual({ ok: true, via: "bearer" });
    expect(await authorize(req("http://localhost/api/x?token=tok-123456789"))).toEqual({ ok: true, via: "query" });
  });
  it("does not accept the PIN as a bearer/query credential", async () => {
    expect(await authorize(req("http://localhost/api/x?token=4321"))).toMatchObject({ ok: false });
  });
  it("PIN login issues an HttpOnly SameSite cookie that authorizes", async () => {
    const r = await login(req(), "4321");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.setCookie).toMatch(/HttpOnly/);
    expect(r.setCookie).toMatch(/SameSite=Strict/);
    const cookie = r.setCookie.split(";")[0];
    expect(await authorize(req("http://localhost/api/x", { cookie }))).toEqual({ ok: true, via: "cookie" });
  });
  it("session cookies expire, can't be forged, and die when credentials rotate", () => {
    const c = { token: "t", pin: "p" };
    const v = makeSessionValue(c, 1_000_000);
    expect(verifySessionValue(v, c, 1_000_000 + 1000)).toBe(true);
    expect(verifySessionValue(v, c, 1_000_000 + 13 * 3600 * 1000)).toBe(false);
    const [exp] = v.split(".");
    expect(verifySessionValue(`${Number(exp) + 99999}.${v.split(".")[1]}`, c, 1_000_000)).toBe(false);
    expect(verifySessionValue(v, { token: "t2", pin: "p" }, 1_000_000)).toBe(false);
  });
  it("throttles repeated bad logins (429) even for the right PIN afterwards", async () => {
    const hdr = { "x-forwarded-for": "9.9.9.9" };
    for (let i = 0; i < 5; i++) expect(await login(req("http://localhost/api/login", hdr), "wrong")).toMatchObject({ ok: false, status: 401 });
    const locked = await login(req("http://localhost/api/login", hdr), "4321");
    expect(locked).toMatchObject({ ok: false, status: 429 });
    // a different client is unaffected
    expect((await login(req("http://localhost/api/login", { "x-forwarded-for": "8.8.8.8" }), "4321")).ok).toBe(true);
  });
  it("spoofing a fresh x-forwarded-for per attempt cannot bypass the global limit", async () => {
    let last: Awaited<ReturnType<typeof login>> | undefined;
    for (let i = 0; i < 31; i++) last = await login(req("http://localhost/api/login", { "x-forwarded-for": `10.0.0.${i}` }), "wrong");
    expect(last).toMatchObject({ ok: false });
    expect(await login(req("http://localhost/api/login", { "x-forwarded-for": "10.9.9.9" }), "4321")).toMatchObject({ ok: false, status: 429 });
  });
});
