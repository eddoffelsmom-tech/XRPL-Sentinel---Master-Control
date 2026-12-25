import { describe, expect, it } from "vitest";
import { DeferredOrgan } from "../src/lib/sentinel/organs/deferred";
import { PortfolioOrgan } from "../src/lib/sentinel/organs/portfolio";
import { createOrganRegistry } from "../src/lib/sentinel/organs/registry";

describe("organ registry", () => {
  it("registers the ten canonical organs once", () => {
    const ids = createOrganRegistry().map((organ) => organ.id);
    expect(ids).toEqual(["watchdog", "notifier", "radar", "autotrade", "recipes", "portfolio", "maker", "scanner", "learner", "briefing"]);
    expect(new Set(ids).size).toBe(10);
    const organs = createOrganRegistry();
    expect(organs.filter((organ) => organ instanceof PortfolioOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ.id !== "portfolio" && organ instanceof DeferredOrgan).map((organ) => organ.id)).toEqual([
      "autotrade",
      "recipes",
      "maker",
      "scanner",
      "learner",
      "briefing",
    ]);
  });
});
