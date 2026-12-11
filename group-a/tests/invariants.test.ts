import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = path.join(dir, e);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(p)) out.push(p);
  }
  return out;
}
const rel = (p: string) => path.relative(ROOT, p).replaceAll("\\", "/");
const read = (p: string) => readFileSync(p, "utf8");

const appFiles = walk(path.join(ROOT, "src/app"));
const libFiles = walk(path.join(ROOT, "src/lib/sentinel"));

describe("architectural invariants (HANDOFF §2)", () => {
  it("src/app/** never imports gateway / signers / xrpl / engine internals", () => {
    const banned = /(?:from\s+|import\s*\(\s*)["'][^"']*(gateway|signers|hot-wallet|xrpl|bootstrap|ladder|market|routing|organs\/|fire)["']/;
    const offenders = appFiles.filter((f) => banned.test(read(f))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("only the gateway calls Signer.execute / Signer.cancelAll", () => {
    const call = /(?<!db)\.(execute|cancelAll)\(/;
    const offenders = libFiles
      .filter((f) => !f.endsWith("/gateway.ts"))
      .filter((f) => read(f).split("\n").some((l) => call.test(l) && !/^\s*(\/\/|\*)/.test(l)))
      .map(rel);
    expect(offenders).toEqual([]);
    expect(read(path.join(ROOT, "src/lib/sentinel/gateway.ts"))).toMatch(/signer\.execute\(/);
  });

  it("organs go through getGateway()/gateway deps and never import signers", () => {
    for (const f of libFiles.filter((x) => x.includes("/organs/"))) {
      expect(read(f), rel(f)).not.toMatch(/from\s+["']\.\.\/signers/);
    }
  });

  it("no console.* inside lib/sentinel (use logger(), which redacts)", () => {
    const offenders = libFiles.filter((f) => /\bconsole\.(log|info|warn|error|debug)\b/.test(read(f))).map(rel);
    expect(offenders).toEqual([]);
  });

  it("no route name contains sign/submit/trade/order/execute/swap", () => {
    const routes = appFiles.filter((f) => /\/route\.ts$/.test(f)).map((f) => rel(f).replace(/^src\/app\//, ""));
    expect(routes.length).toBeGreaterThan(0);
    const bad = routes.filter((r) => /sign|submit|trade|order|execute|swap/i.test(r));
    expect(bad).toEqual([]);
  });

  it("the audit table has the append-only trigger", () => {
    const audit = read(path.join(ROOT, "src/lib/sentinel/audit.ts"));
    expect(audit).toMatch(/before update or delete on sentinel_trade_log/);
    expect(audit).toMatch(/raise exception/);
  });

  it("the hot-wallet seed is only ever read inside signers/hot-wallet.ts", () => {
    const readers = [...libFiles, ...appFiles].filter((f) => read(f).includes("SENTINEL_HOT_WALLET_SEED")).map(rel);
    expect(readers).toEqual(["src/lib/sentinel/signers/hot-wallet.ts"]);
  });

  it("the web layer exposes no release endpoint for the kill switch", () => {
    for (const f of appFiles) expect(read(f), rel(f)).not.toMatch(/releaseKill/);
  });

  it("recipes and autotrade can only act on an actionable signal", () => {
    for (const n of ["autotrade", "recipes"]) {
      const src = read(path.join(ROOT, `src/lib/sentinel/organs/${n}.ts`));
      expect(src).toMatch(/actionable !== true/);
      expect(src).toMatch(/signalActionable: true/);
    }
  });
});
