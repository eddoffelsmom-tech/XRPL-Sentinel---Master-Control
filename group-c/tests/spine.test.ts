import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { EventBus } from "@/lib/sentinel/event-bus";
import { CircuitBreaker } from "@/lib/sentinel/feeds/cex";
import { backoffMs, Organ, type HubApi } from "@/lib/sentinel/organ";
import { bps, edgeReport, isHit, unconditionalBaseline, wilson, crossCorrelationLag } from "@/lib/sentinel/radar-math";
import { redact } from "@/lib/sentinel/redact";
import { deepMerge, DEFAULT_SETTINGS } from "@/lib/sentinel/settings";
import { clearFailures, recordFailure, throttled } from "@/lib/sentinel/auth";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}
const root = path.resolve(__dirname, "..");

describe("invariants", () => {
  it("no console.* inside lib/sentinel (use logger())", () => {
    for (const f of walk(path.join(root, "src/lib/sentinel"))) {
      if (!f.endsWith(".ts")) continue;
      expect(readFileSync(f, "utf8"), f).not.toMatch(/\bconsole\.(log|warn|error|info|debug)\b/);
    }
  });
  it("src/app never imports gateway/signers/xrpl", () => {
    for (const f of walk(path.join(root, "src/app"))) {
      if (!/\.(ts|tsx)$/.test(f)) continue;
      const imports = readFileSync(f, "utf8").match(/from\s+["'][^"']+["']/g) ?? [];
      for (const i of imports) expect(i, f).not.toMatch(/gateway|signers|xrpl/);
    }
  });
  it("no route name hints at signing or trading", () => {
    for (const f of walk(path.join(root, "src/app/api"))) {
      expect(path.relative(path.join(root, "src/app/api"), f), f).not.toMatch(/sign|submit|trade|order|execute|swap/i);
    }
  });
  it("only GET/POST(login) handlers exist; the state route is read-only", () => {
    const src = readFileSync(path.join(root, "src/app/api/state/route.ts"), "utf8");
    expect(src).toMatch(/export async function GET/);
    expect(src).not.toMatch(/export async function (POST|PUT|PATCH|DELETE)/);
  });
  it("audit table keeps its immutability trigger", () => {
    const src = readFileSync(path.join(root, "src/lib/sentinel/db-extras.ts"), "utf8");
    expect(src).toMatch(/BEFORE UPDATE OR DELETE ON sentinel_trade_log/);
  });
});

describe("radar math", () => {
  it("wilson & edgeReport gate", () => {
    const w = wilson(60, 100);
    expect(w.low).toBeCloseTo(0.502, 2);
    expect(edgeReport(60, 100, 0.5, 30).passes).toBe(true);
    expect(edgeReport(55, 100, 0.5, 30).passes).toBe(false);
    expect(edgeReport(9, 10, 0.5, 30).passes).toBe(false);
  });
  it("baseline of a constant-direction bet", () => {
    const series = Array.from({ length: 300 }, (_, i) => ({ t: i * 1000, v: 100 + i * 0.01 })); // always up
    expect(unconditionalBaseline(series, 10_000).baseline).toBe(1);
  });
  it("flat is never a hit; bps; xcorr finds the lead", () => {
    expect(isHit(1, 1, 1)).toBe(false);
    expect(isHit(-1, 1, 0.9)).toBe(true);
    expect(bps(100, 101)).toBeCloseTo(100);
    const lead = Array.from({ length: 200 }, (_, i) => Math.sin(i / 3) + Math.sin(i * 1.7));
    const follow = [0, 0, 0, ...lead.slice(0, -3)];
    expect(crossCorrelationLag(lead, follow, 8)?.lag).toBe(3);
  });
});

describe("spine", () => {
  it("redacts seeds, bearer tokens and token query params", () => {
    const out = redact("seed sEdTM1uX8pu2do5XvTnutH6HsouMaM2 Bearer abcdef123456789 /x?token=hunter2&a=1 pin=1234");
    expect(out).not.toMatch(/sEdTM1|abcdef123456|hunter2|1234/);
  });
  it("deep-merges settings over defaults, replacing arrays", () => {
    const s = deepMerge(DEFAULT_SETTINGS, { learner: { threshold: 0.7 }, scanner: { candidates: [] } });
    expect(s.learner.threshold).toBe(0.7);
    expect(s.learner.l2).toBe(DEFAULT_SETTINGS.learner.l2);
    expect(s.scanner.candidates).toEqual([]);
  });
  it("event bus isolates failing handlers", () => {
    const bus = new EventBus();
    const seen: number[] = [];
    bus.subscribe("t", () => {
      throw new Error("boom");
    });
    bus.subscribe("t", (n: number) => void seen.push(n));
    bus.publish("t", 1);
    expect(seen).toEqual([1]);
  });
  it("backoff is 1s→60s", () => {
    expect([1, 2, 3, 7, 20].map(backoffMs)).toEqual([1000, 2000, 4000, 60000, 60000]);
  });
  it("circuit breaker opens after repeated failures and recovers", () => {
    let now = 0;
    const b = new CircuitBreaker(3, 1000, 8000, () => now);
    b.failure(); b.failure();
    expect(b.allow()).toBe(true);
    b.failure();
    expect(b.allow()).toBe(false);
    now = 1001;
    expect(b.allow()).toBe(true);
    b.success();
    expect(b.failures).toBe(0);
  });
  it("login throttle locks after 5 failures", () => {
    for (let i = 0; i < 5; i++) recordFailure("1.2.3.4", 1000);
    expect(throttled("1.2.3.4", 2000)).toBe(true);
    expect(throttled("1.2.3.4", 1000 + 11 * 60_000)).toBe(false);
    clearFailures("1.2.3.4");
  });

  it("organs: supervised retry with backoff, and stop() unsubscribes everything", async () => {
    vi.useFakeTimers();
    const bus = new EventBus();
    const hub: HubApi = { bus, notify: async () => null, setState: () => {}, getState: () => undefined, organs: () => [], heartbeat: () => {} };
    let runs = 0;
    const got: number[] = [];
    class T extends Organ {
      id = "t";
      name = "T";
      description = "";
      protected onStart() {
        this.subscribe<number>("x", (n) => void got.push(n));
        this.every("job", 10_000, () => {
          runs++;
          if (runs < 3) throw new Error("fail");
        }, 0);
      }
    }
    const o = new T(hub);
    await o.start();
    await vi.advanceTimersByTimeAsync(1);
    expect(runs).toBe(1);
    await vi.advanceTimersByTimeAsync(1000); // backoff #1
    expect(runs).toBe(2);
    await vi.advanceTimersByTimeAsync(2000); // backoff #2
    expect(runs).toBe(3);
    expect(o.info().status).toBe("running");
    bus.publish("x", 1);
    await o.stop();
    bus.publish("x", 2);
    expect(got).toEqual([1]);
    expect(bus.listenerCount("x")).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(runs).toBe(3);
    vi.useRealTimers();
  });
});
