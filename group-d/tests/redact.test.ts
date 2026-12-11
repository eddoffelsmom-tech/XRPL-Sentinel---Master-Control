import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { logger, setLogSink } from "../src/lib/sentinel/logger";
import { REDACTED, redactDeep, redactText, safeStringify } from "../src/lib/sentinel/redact";

const SEED = "sEdTM1uXHVLiHDn1sSz5Hk7ZxRoPiK3";
const HEX = "A".repeat(64);

describe("redactText", () => {
  it("masks XRPL family seeds", () => {
    expect(redactText(`seed is ${SEED} ok`)).not.toContain(SEED);
  });
  it("masks 64-hex keys, but can keep public tx hashes", () => {
    expect(redactText(`k=${HEX}`)).not.toContain(HEX);
    expect(redactText(`tx ${HEX}`, { keepTxHashes: true })).toContain(HEX);
  });
  it("masks DB URL passwords", () => {
    const out = redactText("postgres://postgres:hunter2@127.0.0.1:5432/app_db");
    expect(out).not.toContain("hunter2");
    expect(out).toContain("127.0.0.1");
  });
  it("masks bearer tokens, ?token= and pin/password pairs", () => {
    expect(redactText("Authorization: Bearer abcdef123456")).not.toContain("abcdef123456");
    expect(redactText("GET /api/x?token=s3cr3tvalue&a=1")).not.toContain("s3cr3tvalue");
    expect(redactText('{"password":"p4ss"}')).not.toContain("p4ss");
    expect(redactText("pin=123456")).not.toContain("123456");
  });
  it("masks session cookies and our encrypted blobs", () => {
    expect(redactText("cookie: sentinel_session=1700.abcDEF")).not.toContain("abcDEF");
    expect(redactText("sentinel-enc:v1:AAAA+BBB/ccc==")).toBe(REDACTED);
  });
  it("leaves ordinary text alone", () => {
    expect(redactText("disk /data 12.3 GB free of 100 GB")).toBe("disk /data 12.3 GB free of 100 GB");
  });
});

describe("redactDeep", () => {
  it("masks by key name and recurses", () => {
    const out = redactDeep({ a: { apiKey: "zzz", ok: 1 }, list: [{ seed: "x" }], err: new Error(`bad ${SEED}`) }) as {
      a: { apiKey: string; ok: number };
      list: Array<{ seed: string }>;
      err: { message: string; stack: string };
    };
    expect(out.a.apiKey).toBe(REDACTED);
    expect(out.a.ok).toBe(1);
    expect(out.list[0].seed).toBe(REDACTED);
    expect(JSON.stringify(out.err)).not.toContain(SEED);
  });
  it("survives cycles via depth limit", () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => safeStringify(a)).not.toThrow();
  });
});

describe("log capture: nothing sensitive reaches a log sink", () => {
  const lines: string[] = [];
  beforeEach(() => {
    lines.length = 0;
    setLogSink((l) => lines.push(l));
  });
  afterEach(() => setLogSink(null));

  it("redacts messages, extras and Error objects", () => {
    const log = logger("test");
    log.info(`connecting postgres://u:topsecretpw@h/db with seed ${SEED}`);
    log.warn("request", { headers: { authorization: "Bearer tok_abcdef", cookie: "sentinel_session=111.sig" }, url: "/x?token=qqq111" });
    log.error("boom", new Error(`failed key ${HEX}`));
    const all = lines.join("\n");
    for (const s of ["topsecretpw", SEED, "tok_abcdef", "111.sig", "qqq111", HEX]) expect(all).not.toContain(s);
    expect(lines).toHaveLength(3);
  });
});

describe("log capture: real file output is redacted", () => {
  it("writes redacted lines to the log file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sent-log-"));
    const prev = process.env.SENTINEL_LOG_DIR;
    process.env.SENTINEL_LOG_DIR = dir;
    try {
      logger("filetest").warn(`seed ${SEED} pw=hunter2`);
      const text = fs.readFileSync(path.join(dir, "sentinel.log"), "utf8");
      expect(text).toContain("filetest");
      expect(text).not.toContain(SEED);
      expect(text).not.toContain("hunter2");
    } finally {
      if (prev === undefined) delete process.env.SENTINEL_LOG_DIR;
      else process.env.SENTINEL_LOG_DIR = prev;
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
