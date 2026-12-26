import { describe, expect, it } from "vitest";
import { AutotradeOrgan, buildAutotradeSnapshot } from "../src/lib/sentinel/organs/autotrade";
import { buildBriefingSnapshot, emptyBriefingSnapshot } from "../src/lib/sentinel/briefing-summary";
import { BriefingOrgan } from "../src/lib/sentinel/organs/briefing";
import { DeferredOrgan } from "../src/lib/sentinel/organs/deferred";
import { EventBus } from "../src/lib/sentinel/eventbus";
import { emptyLearnerSnapshot, LearnerOrgan } from "../src/lib/sentinel/organs/learner";
import { buildMakerSnapshot, MakerOrgan } from "../src/lib/sentinel/organs/maker";
import { PortfolioOrgan } from "../src/lib/sentinel/organs/portfolio";
import { createOrganRegistry } from "../src/lib/sentinel/organs/registry";
import { RecipesOrgan } from "../src/lib/sentinel/organs/recipes";
import { ScannerOrgan } from "../src/lib/sentinel/organs/scanner";
import type { HubApi } from "../src/lib/sentinel/organ";

describe("organ registry", () => {
  it("registers the ten canonical organs once", () => {
    const ids = createOrganRegistry().map((organ) => organ.id);
    expect(ids).toEqual(["watchdog", "notifier", "radar", "autotrade", "recipes", "portfolio", "maker", "scanner", "learner", "briefing"]);
    expect(new Set(ids).size).toBe(10);
    const organs = createOrganRegistry();
    expect(organs.filter((organ) => organ instanceof PortfolioOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof AutotradeOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof ScannerOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof LearnerOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof BriefingOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof RecipesOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof MakerOrgan)).toHaveLength(1);
    expect(organs.filter((organ) => organ instanceof DeferredOrgan)).toHaveLength(0);
  });

  it("publishes a permanently disabled maker snapshot", async () => {
    const state = new Map<string, unknown>();
    const maker = new MakerOrgan();
    maker.attach({
      bus: new EventBus(),
      notify: async () => undefined,
      setState: (key, value) => state.set(key, value),
      getState: <T>(key: string) => state.get(key) as T | undefined,
      organs: () => [],
    } satisfies HubApi);

    await maker.start();
    expect(state.get("organ:maker")).toEqual(buildMakerSnapshot());
    await maker.stop();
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

  it("publishes only a read-only recipes catalog", async () => {
    const state = new Map<string, unknown>();
    const recipes = new RecipesOrgan();
    recipes.attach({
      bus: new EventBus(),
      notify: async () => undefined,
      setState: (key, value) => state.set(key, value),
      getState: <T>(key: string) => state.get(key) as T | undefined,
      organs: () => [],
    } satisfies HubApi);

    await recipes.start();
    const snapshot = state.get("organ:recipes") as { status: string; mode: string; entries: Array<{ source: string }> };
    expect(snapshot.status).toBe("catalog");
    expect(snapshot.mode).toBe("read-only");
    expect(snapshot.entries.map((entry) => entry.source)).toEqual(["scanner", "radar", "portfolio"]);
    await recipes.stop();
  });

  it("publishes a deferred dry-run-only autotrade status", async () => {
    const state = new Map<string, unknown>();
    state.set("organ:scanner", {
      asOf: 123,
      ranked: [{ label: "RLUSD", score: 0.8, spreadBps: 12.5 }],
      nextKey: null,
      note: "read-only",
    });
    state.set("portfolio", { aggregate: { blended: { totalXrp: 100 } } });
    const autotrade = new AutotradeOrgan();
    autotrade.attach({
      bus: new EventBus(),
      notify: async () => undefined,
      setState: (key, value) => state.set(key, value),
      getState: <T>(key: string) => state.get(key) as T | undefined,
      organs: () => [],
    } satisfies HubApi);

    await autotrade.start();
    expect(state.get("organ:autotrade")).toEqual({
      status: "deferred",
      mode: "dry-run",
      enabled: false,
      note: "Execution is deferred. This organ publishes status only and cannot be armed or run.",
      plan: {
        market: "RLUSD",
        score: 0.8,
        spreadBps: 12.5,
        action: "none",
        reason: "Watch only. Top market is recorded. Nothing will be sent.",
      },
    });
    await autotrade.stop();
  });

  it("keeps the plan inactive for missing markets and reserve-level balances", () => {
    const empty = buildAutotradeSnapshot();
    expect(empty.plan).toEqual({
      market: null,
      score: null,
      spreadBps: null,
      action: "none",
      reason: "No scanner row.",
    });
    const scanner = {
      ranked: [{ label: "RLUSD", score: 0.8, spreadBps: null }],
    };
    const lowBalance = buildAutotradeSnapshot(scanner, { aggregate: { blended: { totalXrp: 29.99 } } });
    expect(lowBalance.plan).toEqual({
      market: "RLUSD",
      score: 0.8,
      spreadBps: null,
      action: "none",
      reason: "Watch only. Balance is at or near the reserve. Nothing will be sent.",
    });
  });
});
