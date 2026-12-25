import { describe, expect, it } from "vitest";
import { buildBriefingSnapshot, emptyBriefingSnapshot } from "../src/lib/sentinel/briefing-summary";
import { BriefingOrgan } from "../src/lib/sentinel/organs/briefing";
import { DeferredOrgan } from "../src/lib/sentinel/organs/deferred";
import { emptyLearnerSnapshot, LearnerOrgan } from "../src/lib/sentinel/organs/learner";
import { PortfolioOrgan } from "../src/lib/sentinel/organs/portfolio";
import { createOrganRegistry } from "../src/lib/sentinel/organs/registry";
import { ScannerOrgan } from "../src/lib/sentinel/organs/scanner";

describe("organ registry", () => {
  it("registers the ten canonical organs once", () => {
    const ids = createOrganRegistry().map((organ) => organ.id);
    expect(ids).toEqual(["watchdog", "notifier", "radar", "autotrade", "recipes", "portfolio", "maker", "scanner", "learner", "briefing"]);
    expect(new Set(ids).size).toBe(10);
    const organs = createOrganRegistry();
    expect(organs.filter((organ) => organ instanceof PortfolioOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof ScannerOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof LearnerOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof BriefingOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => !["portfolio", "scanner", "learner", "briefing"].includes(organ.id) && organ instanceof DeferredOrgan).map((organ) => organ.id)).toEqual([
      "autotrade",
      "recipes",
      "maker",
    ]);
  });

  it("uses an empty learner snapshot when model data is absent", () => {
    expect(emptyLearnerSnapshot(123)).toEqual({
      asOf: 123,
      status: "insufficient_data",
      gateOpen: false,
      active: null,
      versions: [],
      data: { labelled: 0, unresolved: 0, lastTrainAt: null, lastTrainNote: "No learner model or observations are available." },
      shadow: [],
      latest: null,
      threshold: 0.55,
    });
  });

  it("publishes an empty briefing when no source snapshots exist", () => {
    expect(buildBriefingSnapshot({}, 123)).toEqual(emptyBriefingSnapshot(123));
  });
});
