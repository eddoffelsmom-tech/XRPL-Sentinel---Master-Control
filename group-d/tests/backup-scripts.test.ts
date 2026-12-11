import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs without types
import * as common from "../scripts/lib/common.mjs";

let dir: string;
beforeEach(() => (dir = fs.mkdtempSync(path.join(os.tmpdir(), "sent-bk-"))));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function fakeBackup(name: string, files: Array<Record<string, unknown>> = []) {
  const d = path.join(dir, name);
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, "manifest.json"), JSON.stringify({ format: 1, app: "xrpl-sentinel", files }));
  return d;
}

describe("prune", () => {
  it("keeps the newest N complete backups, never touches unrelated dirs or the protected one", () => {
    for (const n of ["sentinel-20250101-000000Z", "sentinel-20250102-000000Z", "sentinel-20250103-000000Z", "sentinel-20250104-000000Z"]) fakeBackup(n);
    fs.mkdirSync(path.join(dir, "sentinel-notabackup")); // no manifest → must survive
    fs.mkdirSync(path.join(dir, "important-stuff"));
    const removed = common.prune(dir, 2, "sentinel-20250101-000000Z");
    expect(removed).toBe(1); // 0102 removed; 0101 is protected
    expect(fs.readdirSync(dir).sort()).toEqual(
      ["important-stuff", "sentinel-20250101-000000Z", "sentinel-20250103-000000Z", "sentinel-20250104-000000Z", "sentinel-notabackup"].sort(),
    );
  });
  it("keep=0 means keep everything", () => {
    fakeBackup("sentinel-20250101-000000Z");
    expect(common.prune(dir, 0)).toBe(0);
  });
});

describe("verifyBackup", () => {
  it("detects checksum mismatch, missing files, traversal, absolute targets and keyfiles", async () => {
    const d = fakeBackup("sentinel-x");
    fs.writeFileSync(path.join(d, "ok.bin"), "hello");
    const good = await common.sha256File(path.join(d, "ok.bin"));
    const m = {
      files: [
        { path: "ok.bin", sha256: good, bytes: 5 },
        { path: "ok.bin", sha256: "0".repeat(64), bytes: 5 },
        { path: "gone.bin", sha256: good, bytes: 5 },
        { path: "../../etc/passwd", sha256: good, bytes: 1 },
        { path: "ok.bin", sha256: good, target: "../../outside.txt", absolute: false },
        { path: "ok.bin", sha256: good, target: "/etc/x", absolute: true },
        { path: "ok.bin", sha256: good, target: "data/secrets/.keyfile", absolute: false },
      ],
    };
    const p: string[] = await common.verifyBackup(d, m);
    expect(p.some((s) => s.includes("checksum mismatch"))).toBe(true);
    expect(p.some((s) => s.includes("missing: gone.bin"))).toBe(true);
    expect(p.some((s) => s.includes("unsafe archive path"))).toBe(true);
    expect(p.some((s) => s.includes("unsafe restore target"))).toBe(true);
    expect(p.some((s) => s.includes("--allow-absolute"))).toBe(true);
    expect(p.some((s) => s.includes("keyfile"))).toBe(true);
  });
  it("passes a clean backup", async () => {
    const d = fakeBackup("sentinel-y");
    fs.writeFileSync(path.join(d, "a"), "x");
    expect(await common.verifyBackup(d, { files: [{ path: "a", sha256: await common.sha256File(path.join(d, "a")) }] })).toEqual([]);
  });
});

describe("misc", () => {
  it("parseArgs rejects unknown flags and missing values", () => {
    expect(() => common.parseArgs(["--wat"])).toThrow(/unknown option/);
    expect(() => common.parseArgs(["--out"])).toThrow(/needs a value/);
    expect(common.parseArgs(["x", "--yes"], { bool: ["yes"] })).toMatchObject({ _: ["x"], yes: true });
  });
  it("walkFiles skips symlinks", () => {
    fs.writeFileSync(path.join(dir, "real"), "x");
    try {
      fs.symlinkSync("/etc", path.join(dir, "link"));
    } catch {
      return;
    }
    expect(common.walkFiles(dir).map((f: string) => path.basename(f))).toEqual(["real"]);
  });
  it("dbConn passes the password via env, not in any argv-able field", () => {
    process.env.DATABASE_URL = "postgres://u:p%40ss@h:6543/mydb";
    const c = common.dbConn();
    expect(c.env.PGPASSWORD).toBe("p@ss");
    expect(c.label).not.toContain("p@ss");
    expect(c.name).toBe("mydb");
  });
});
