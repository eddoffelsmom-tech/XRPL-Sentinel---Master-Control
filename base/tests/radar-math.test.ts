import { describe, expect, it } from "vitest";
import { bps, edgeReport, gapSignal, leadLag, moveOverTime, returnsBps, unconditionalMoveRates, wilsonLower } from "../src/lib/sentinel/radar-math";

function rng(seed: number) {
  let a = seed;
  return () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296) - 0.5;
}

describe("lead-lag", () => {
  it("finds a follower trailing the leader by 2 samples", () => {
    const r = rng(7);
    const lead = Array.from({ length: 400 }, () => r() * 20);
    const follow = lead.map((_, i) => (i >= 2 ? lead[i - 2] : 0));
    const res = leadLag(lead, follow, 6);
    expect(res.bestLag).toBe(2);
    expect(res.corr).toBeGreaterThan(0.9);
  });
  it("finds nothing in independent noise", () => {
    const a = rng(1), b = rng(2);
    const res = leadLag(Array.from({ length: 400 }, () => a()), Array.from({ length: 400 }, () => b()), 6);
    expect(Math.abs(res.corr)).toBeLessThan(0.25);
  });
  it("is zero (not NaN) for constant series", () => {
    expect(leadLag([1, 1, 1, 1, 1, 1], [2, 2, 2, 2, 2, 2], 2).corr).toBe(0);
  });
});

describe("moves", () => {
  it("bps and returns", () => {
    expect(bps(100, 101)).toBeCloseTo(99.5, 0);
    expect(returnsBps([100, 100, 100])).toEqual([0, 0]);
  });
  it("moveOverTime uses only trailing data and refuses stretched windows", () => {
    const ts = [0, 10_000, 20_000, 30_000, 40_000, 50_000, 60_000];
    const v = [100, 100, 100, 100, 100, 100, 101];
    expect(moveOverTime(ts, v, 30_000)).toBeCloseTo(bps(100, 101), 5);
    expect(moveOverTime(ts, v, 120_000)).toBeNull(); // history too short
    expect(moveOverTime([0, 100_000], [1, 2], 10_000)).toBeNull(); // anchor too old
  });
});

describe("gapSignal", () => {
  const base = { minMoveBps: 20, minGapBps: 10, beta: 1 };
  it("fires when CEX moved and DEX did not", () => {
    const s = gapSignal({ ...base, leaderMoveBps: 40, dexMoveBps: 5 });
    expect(s?.direction).toBe(1);
    expect(s?.gapBps).toBeCloseTo(35);
  });
  it("fires short on down move", () => expect(gapSignal({ ...base, leaderMoveBps: -40, dexMoveBps: 0 })?.direction).toBe(-1));
  it("silent when DEX already followed or move too small", () => {
    expect(gapSignal({ ...base, leaderMoveBps: 40, dexMoveBps: 38 })).toBeNull();
    expect(gapSignal({ ...base, leaderMoveBps: 10, dexMoveBps: 0 })).toBeNull();
  });
  it("silent when DEX overshot the leader", () => expect(gapSignal({ ...base, leaderMoveBps: 40, dexMoveBps: 80 })).toBeNull());
  it("applies beta for BTC leads", () => {
    expect(gapSignal({ ...base, beta: 0.5, leaderMoveBps: 40, dexMoveBps: 15 })).toBeNull(); // expected 20, gap 5
  });
});

describe("walk-forward edge gate", () => {
  const preds = (hits: number, n: number, baseline = 0.5) =>
    Array.from({ length: n }, (_, i) => ({ direction: 1 as const, hit: i < hits, baseline }));
  const opts = { minN: 30, margin: 0.02 };
  it("calibrating below minN even with a perfect record", () => expect(edgeReport(preds(10, 10), opts).verdict).toBe("calibrating"));
  it("no_edge at coin-flip hit rate", () => expect(edgeReport(preds(50, 100), opts).verdict).toBe("no_edge"));
  it("no_edge when hit rate merely matches a drifty baseline", () => expect(edgeReport(preds(66, 100, 0.65), opts).verdict).toBe("no_edge"));
  it("edge when the lower bound clears 50% and the baseline", () => expect(edgeReport(preds(80, 100), opts).verdict).toBe("edge"));
  it("wilson bound is conservative", () => {
    expect(wilsonLower(8, 10)).toBeLessThan(0.8);
    expect(wilsonLower(0, 0)).toBe(0);
  });
  it("unconditional rates measure the baseline", () => {
    const up = Array.from({ length: 50 }, (_, i) => i);
    const r = unconditionalMoveRates(up, 5);
    expect(r.up).toBe(1);
    expect(r.down).toBe(0);
  });
});
