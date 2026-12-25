import { Organ } from "../organ";
import { buildBriefingSnapshot } from "../briefing-summary";
import type { LearnerSnapshot, PortfolioSnapshot, RadarSnapshot, ScannerSnapshot, WatchdogSnapshot } from "../types";

export class BriefingOrgan extends Organ {
  readonly id = "briefing";
  readonly name = "Briefing (read-only)";
  readonly description = "Summarizes current in-memory radar, portfolio, scanner, learner, and watchdog snapshots.";

  protected async onStart(): Promise<void> {
    await this.compose();
    this.every("compose", 20_000, () => this.compose());
  }

  private async compose(): Promise<void> {
    const asOf = Date.now();
    const snapshot = buildBriefingSnapshot(
      {
        radar: this.hub.getState<RadarSnapshot>("radar"),
        portfolio: this.hub.getState<PortfolioSnapshot>("portfolio"),
        scanner: this.hub.getState<ScannerSnapshot>("organ:scanner"),
        learner: this.hub.getState<LearnerSnapshot>("learner"),
        watchdog: this.hub.getState<WatchdogSnapshot>("watchdog"),
      },
      asOf,
    );
    this.hub.setState("briefing", snapshot);
  }
}
