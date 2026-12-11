import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const root = path.resolve(__dirname, "..");
const src = (p: string) => readFileSync(p, "utf8");
const code = (dir: string) => walk(path.join(root, dir)).filter((f) => /\.(ts|tsx)$/.test(f));

describe("safety invariants", () => {
  it("web layer (src/app) never imports the gateway or signers", () => {
    for (const f of code("src/app")) {
      const s = src(f);
      expect(s, f).not.toMatch(/sentinel\/(gateway|signers)/);
      expect(s, f).not.toMatch(/xrpl["']/);
    }
  });
  it("only the gateway calls Signer.execute", () => {
    for (const f of code("src/lib/sentinel")) {
      if (f.endsWith("gateway.ts") || f.endsWith("signers.ts")) continue;
      expect(src(f), f).not.toMatch(/signer\.execute\(|\.execute\(intent/);
    }
  });
  it("lib/sentinel never uses console.* directly (everything goes through the redacting logger)", () => {
    for (const f of code("src/lib/sentinel")) {
      if (f.endsWith("log.ts")) continue;
      expect(src(f), f).not.toMatch(/console\.(log|warn|error|info|debug)/);
    }
  });
  it("no signing/submit routes exist under src/app/api", () => {
    const routes = walk(path.join(root, "src/app/api")).map((f) => path.relative(root, f));
    for (const r of routes) expect(r).not.toMatch(/sign|submit|trade|order|execute|swap/i);
  });
  it("audit log is guarded by a DB trigger", () => {
    expect(src(path.join(root, "src/lib/sentinel/bootstrap.ts"))).toContain("BEFORE UPDATE OR DELETE ON sentinel_trade_log");
  });
});
