import type { Organ } from "../organ";
import { DeferredOrgan } from "./deferred";
import { NotifierOrgan } from "./notifier";
import { RadarOrgan } from "./radar";
import { WatchdogOrgan } from "./watchdog";

/** One authoritative registration list; deferred organs expose no execution APIs. */
export function createOrganRegistry(): Organ[] {
  return [
    new WatchdogOrgan(),
    new NotifierOrgan(),
    new RadarOrgan(),
    new DeferredOrgan("autotrade", "Auto-trade", "Deferred; disabled and dry-run only.", "disabled"),
    new DeferredOrgan("recipes", "Recipes", "Deferred; execution recipes are not active.", "disabled"),
    new DeferredOrgan("portfolio", "Portfolio", "Deferred read-only portfolio snapshot.", "read-only"),
    new DeferredOrgan("maker", "Maker", "Deferred; live maker is disabled.", "disabled"),
    new DeferredOrgan("scanner", "Scanner", "Deferred read-only scanner snapshot.", "read-only"),
    new DeferredOrgan("learner", "Learner", "Deferred read-only learner snapshot.", "read-only"),
    new DeferredOrgan("briefing", "Briefing", "Deferred read-only briefing snapshot.", "read-only"),
  ];
}
