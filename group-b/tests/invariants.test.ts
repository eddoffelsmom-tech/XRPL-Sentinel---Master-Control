import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });

const app = walk("src/app");
const lib = walk("src/lib/sentinel");
const read = (p: string) => readFileSync(p, "utf8");

describe("architectural invariants", () => {
  it("src/app never imports gateway / signers / xrpl", () => {
    for (const f of app.filter((p) => /\.(ts|tsx)$/.test(p))) {
      const imports = read(f).match(/from\s+["'][^"']+["']/g) ?? [];
      for (const i of imports) expect(i, f).not.toMatch(/gateway|signers|xrpl|organs\/maker|bootstrap/);
    }
  });

  it("only gateway.ts calls Signer.execute", () => {
    for (const f of lib.filter((p) => !p.endsWith("gateway.ts") && !p.endsWith("signers.ts"))) {
      expect(read(f), f).not.toMatch(/signer\.execute\(|getSigner\(\)\.execute\(/i);
    }
    expect(read("src/lib/sentinel/gateway.ts")).toMatch(/this\.signer\.execute\(/);
  });

  it("no console.* inside lib/sentinel", () => {
    for (const f of lib) expect(read(f), f).not.toMatch(/\bconsole\.(log|warn|error|info|debug)\b/);
  });

  it("no route name contains sign/submit/trade/order/execute/swap, and routes are the allowlisted set", () => {
    const routes = app.filter((p) => /route\.ts$/.test(p)).map((p) => p.replace(/\\/g, "/"));
    for (const r of routes) expect(r).not.toMatch(/sign|submit|trade|order|execute|swap/i);
    expect(routes.sort()).toEqual(["src/app/api/health/route.ts", "src/app/api/kill/route.ts", "src/app/api/session/route.ts", "src/app/api/state/route.ts"]);
  });

  it("the only non-GET routes are login (session) and engage-only kill", () => {
    for (const f of app.filter((p) => /route\.ts$/.test(p))) {
      const exportsPost = /export\s+(async\s+)?function\s+(POST|PUT|PATCH|DELETE)/.test(read(f));
      if (exportsPost) expect(f.replace(/\\/g, "/")).toMatch(/api\/(kill|session)\//);
    }
    expect(read("src/app/api/kill/route.ts")).not.toMatch(/release/);
  });

  it("the audit table has the immutability trigger", () => {
    expect(read("src/lib/sentinel/db-extras.ts")).toMatch(/BEFORE UPDATE OR DELETE ON sentinel_trade_log/);
  });

  it("portfolio organ is watch-only: read-only RPC allowlist, no key material", () => {
    const rpc = read("src/lib/sentinel/xrpl-rpc.ts");
    expect(rpc).not.toMatch(/"(submit|sign|sign_for|submit_multisigned)"/);
    for (const f of ["organs/portfolio.ts", "organs/maker.ts", "portfolio-math.ts", "maker-math.ts"]) {
      expect(read(join("src/lib/sentinel", f)), f).not.toMatch(/seed|secret|privateKey|Wallet\.from|signers/i);
    }
  });

  it("maker only trades through the gateway and never calls a signer or RPC directly", () => {
    const maker = read("src/lib/sentinel/organs/maker.ts");
    expect(maker).toMatch(/getGateway\(\)\.submit\(/);
    expect(maker).not.toMatch(/xrpl-rpc|\.execute\(/);
    expect(maker).toMatch(/origin: "maker"/);
  });

  it("maker snapshot is always simulated and never actionable", () => {
    const maker = read("src/lib/sentinel/organs/maker.ts");
    expect(maker).toMatch(/simulated: true,\s*\n\s*actionable: false/);
  });
});
