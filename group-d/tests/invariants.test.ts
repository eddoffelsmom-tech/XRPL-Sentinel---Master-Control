import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { AUDIT_IMMUTABILITY_SQL } from "../src/lib/sentinel/audit-sql";

const ROOT = path.resolve(__dirname, "..");
const walk = (d: string): string[] =>
  fs.existsSync(d) ? fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)])) : [];
const read = (f: string) => fs.readFileSync(f, "utf8");
const code = (f: string) => /\.(ts|tsx|mjs)$/.test(f);

describe("architecture invariants", () => {
  it("src/app never imports gateway / signers / xrpl", () => {
    for (const f of walk(path.join(ROOT, "src/app")).filter(code)) {
      expect(read(f), f).not.toMatch(/from\s+["'][^"']*(gateway|signers|xrpl)[^"']*["']/);
    }
  });
  it("no console.* inside lib/sentinel (use logger(), which redacts)", () => {
    for (const f of walk(path.join(ROOT, "src/lib/sentinel")).filter(code)) {
      expect(read(f), f).not.toMatch(/\bconsole\.(log|info|warn|error|debug)\b/);
    }
  });
  it("no route name contains sign/submit/trade/order/execute/swap", () => {
    const routes = walk(path.join(ROOT, "src/app/api")).filter((f) => /route\.ts$/.test(f));
    expect(routes.length).toBeGreaterThan(0);
    for (const f of routes) expect(path.relative(path.join(ROOT, "src/app/api"), f), f).not.toMatch(/sign|submit|trade|order|execute|swap/i);
  });
  it("every route handler is read-only or auth-gated (no mutating verbs except login/logout)", () => {
    for (const f of walk(path.join(ROOT, "src/app/api")).filter((f) => /route\.ts$/.test(f))) {
      const src = read(f);
      const mutating = /export\s+async\s+function\s+(POST|PUT|PATCH|DELETE)/.test(src);
      if (mutating) expect(f, "only auth endpoints may mutate").toMatch(/[\\/](login|logout)[\\/]/);
      if (!/[\\/](health|login|logout)[\\/]/.test(f)) expect(src, f).toMatch(/authorize\(/);
    }
  });
  it("the audit table has the immutability trigger", () => {
    const sql = AUDIT_IMMUTABILITY_SQL.join("\n");
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON sentinel_trade_log/);
    expect(sql).toMatch(/RAISE EXCEPTION/);
  });
  it("secret material is never passed as a CLI argument in scripts", () => {
    for (const f of walk(path.join(ROOT, "scripts")).filter(code)) expect(read(f), f).not.toMatch(/PGPASSWORD=\S|--password/);
  });
  it("backup never copies the keyfile", () => {
    expect(read(path.join(ROOT, "scripts/lib/common.mjs"))).toMatch(/basename\(f\) === KEYFILE_NAME/);
  });
});
