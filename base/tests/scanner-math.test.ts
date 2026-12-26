import { describe, expect, it } from "vitest";
import { detectSpreadFlag, emptyScannerSnapshot, scoreCandidate, type ScoreInput } from "../src/lib/sentinel/scanner-math";

const baseline: ScoreInput = {
  hasBook: true,
  spreadBps: 10,
  depthXrp: 50_000,
  amm: { exists: true, tvlXrp: 500_000, devBps: 5 },
  ageS: 10,
  verification: { allowlisted: true, domain: true, frozen: false },
};

describe("scanner math", () => {
  it("ranks tighter, deeper, fresher and verified markets higher", () => {
    const score = scoreCandidate(baseline).score;
    expect(scoreCandidate({ ...baseline, spreadBps: 200 }).score).toBeLessThan(score);
    expect(scoreCandidate({ ...baseline, depthXrp: 100 }).score).toBeLessThan(score);
    expect(scoreCandidate({ ...baseline, ageS: 1000 }).score).toBeLessThan(score);
    expect(scoreCandidate({ ...baseline, verification: { allowlisted: false, domain: false, frozen: false } }).score).toBeLessThan(score);
  });

  it("does not produce flags without the required history or intact depth", () => {
    const prior = [20, 21, 19, 20, 22, 20, 19, 21, 20, 20];
    const config = { blowoutMult: 3, blowoutMinAddBps: 30, tightenMult: 0.5 };
    expect(detectSpreadFlag(prior, [70, 80], { now: 1000, priorMedian: 1200 }, config)).toBe("blowout");
    expect(detectSpreadFlag(prior, [8, 9], { now: 100, priorMedian: 1200 }, config)).toBeNull();
    expect(detectSpreadFlag([20, 20, 20], [200, 200], { now: 1000, priorMedian: 1200 }, config)).toBeNull();
  });

  it("represents missing scanner inputs as an empty read-only snapshot", () => {
    expect(emptyScannerSnapshot(123, "No scanner candidates are configured; the read-only snapshot is empty.")).toEqual({
      asOf: 123,
      ranked: [],
      nextKey: null,
      note: "No scanner candidates are configured; the read-only snapshot is empty.",
    });
  });
});
