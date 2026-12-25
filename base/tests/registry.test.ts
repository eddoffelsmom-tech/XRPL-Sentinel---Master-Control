import { describe, expect, it } from "vitest";
import { DeferredOrgan } from "../src/lib/sentinel/organs/deferred";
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
    expect(organs.filter((organ) => organ.id !== "portfolio" && organ.id !== "scanner" && organ instanceof DeferredOrgan).map((organ) => organ.id)).toEqual([
      "autotrade",
      "recipes",
      "maker",
      "learner",
      "briefing",
    ]);
  });
});
