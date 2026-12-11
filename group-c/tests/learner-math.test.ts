import { describe, expect, it } from "vitest";
import { isDegraded, predictProba, summarizeOos, trainLogReg, walkForward, type LabelledRow } from "@/lib/sentinel/learner-math";

function rng(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeRows(n: number, informative: boolean, horizonMs = 60_000, seed = 7): LabelledRow[] {
  const r = rng(seed);
  const rows: LabelledRow[] = [];
  for (let i = 0; i < n; i++) {
    const x = [r() * 2 - 1, r() * 2 - 1, r() * 2 - 1];
    const y = informative ? (x[0] + 0.15 * (r() - 0.5) > 0 ? 1 : 0) : r() < 0.5 ? 1 : 0;
    const ts = 1_700_000_000_000 + i * 20_000;
    rows.push({ ts, resolvedAt: ts + horizonMs, x, y: y as 0 | 1 });
  }
  return rows;
}

describe("logistic regression", () => {
  it("learns a separable signal and ignores noise features", () => {
    const rows = makeRows(300, true);
    const m = trainLogReg(rows.map((r) => r.x), rows.map((r) => r.y), { l2: 0.01 });
    expect(predictProba(m, [0.8, 0, 0])).toBeGreaterThan(0.85);
    expect(predictProba(m, [-0.8, 0, 0])).toBeLessThan(0.15);
    expect(Math.abs(m.w[0])).toBeGreaterThan(Math.abs(m.w[1]) * 3);
  });
  it("is robust to constant features and empty input", () => {
    const m = trainLogReg([[1, 5], [1, 6], [1, 7]], [0, 1, 1]);
    expect(Number.isFinite(predictProba(m, [1, 6]))).toBe(true);
    expect(trainLogReg([], []).w).toEqual([]);
  });
});

describe("walk-forward", () => {
  it("never trains on rows whose labels resolve after the test block starts", () => {
    // 10-minute horizon vs 20s spacing → ~30 trailing rows are unresolved at each cut
    const rows = makeRows(240, true, 600_000);
    const wf = walkForward(rows, { minTrain: 60, step: 20 });
    expect(wf.folds.length).toBeGreaterThan(3);
    for (const f of wf.folds) expect(f.maxTrainResolvedAt).toBeLessThanOrEqual(f.testStartTs);
  });
  it("is expanding-window and each test row is predicted exactly once, in order", () => {
    const rows = makeRows(200, true);
    const wf = walkForward(rows, { minTrain: 50, step: 25 });
    expect(wf.oos.length).toBe(wf.folds.reduce((a, f) => a + f.testN, 0));
    for (let i = 1; i < wf.folds.length; i++) expect(wf.folds[i].trainN).toBeGreaterThan(wf.folds[i - 1].trainN);
    expect(wf.folds[0].testStartTs).toBe(rows[50].ts);
  });
  it("opens the gate on informative data", () => {
    const wf = walkForward(makeRows(400, true), { minTrain: 60, step: 20 });
    const s = summarizeOos(wf.oos, 0.55, 0.5, 30);
    expect(s.gate.passes).toBe(true);
    expect(s.hitRate!).toBeGreaterThan(0.85);
  });
  it("stays quiet on pure noise", () => {
    const wf = walkForward(makeRows(400, false), { minTrain: 60, step: 20 });
    const s = summarizeOos(wf.oos, 0.55, 0.5, 30);
    expect(s.gate.passes).toBe(false);
  });
  it("stays quiet when the market baseline is already high, even with a decent hit rate", () => {
    const wf = walkForward(makeRows(400, true), { minTrain: 60, step: 20 });
    const s = summarizeOos(wf.oos, 0.55, 0.99, 30);
    expect(s.gate.passes).toBe(false);
  });
  it("requires a minimum selected sample", () => {
    const s = summarizeOos(Array.from({ length: 10 }, () => ({ p: 0.9, y: 1 })), 0.55, 0.5, 30);
    expect(s.gate.passes).toBe(false);
    expect(s.gate.reason).toMatch(/need n/);
  });
});

describe("degradation check", () => {
  it("only triggers with enough evidence and an upper bound below baseline", () => {
    expect(isDegraded(5, 10, 0.55, 30)).toBe(false); // too few
    expect(isDegraded(10, 60, 0.55, 30)).toBe(true); // 17% vs 55%
    expect(isDegraded(33, 60, 0.55, 30)).toBe(false); // consistent with baseline
  });
});
