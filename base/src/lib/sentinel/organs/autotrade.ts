import { Organ } from "../organ";
import type { ScanRow, ScannerSnapshot } from "../types";

export interface AutotradeSnapshot {
  status: "deferred";
  mode: "dry-run";
  enabled: false;
  note: string;
  plan: {
    market: string | null;
    score: number | null;
    spreadBps: number | null;
    action: "none";
    reason: string;
  };
}

const NOTE = "Execution is deferred. This organ publishes status only and cannot be armed or run.";

export function buildAutotradeSnapshot(
  scanner?: { ranked: Array<Pick<ScanRow, "label" | "score" | "spreadBps">> },
  portfolio?: { aggregate: { blended: { totalXrp: number } } },
): AutotradeSnapshot {
  const top = scanner?.ranked[0];
  const totalXrp = portfolio?.aggregate.blended.totalXrp ?? 0;
  return {
    status: "deferred",
    mode: "dry-run",
    enabled: false,
    note: NOTE,
    plan: {
      market: top?.label ?? null,
      score: top?.score ?? null,
      spreadBps: top?.spreadBps ?? null,
      action: "none",
      reason: !top
        ? "No scanner row."
        : totalXrp < 30
          ? "Watch only. Balance is at or near the reserve. Nothing will be sent."
          : "Watch only. Top market is recorded. Nothing will be sent.",
    },
  };
}

export class AutotradeOrgan extends Organ {
  readonly id = "autotrade";
  readonly name = "Autotrade (deferred)";
  readonly description = "Publishes a dry-run-only plan from current read-only snapshots; no execution behavior is available.";

  protected async onStart(): Promise<void> {
    this.publish();
    this.every("snapshot", 3_000, async () => this.publish());
  }

  private publish(): void {
    this.hub.setState(
      "organ:autotrade",
      buildAutotradeSnapshot(
        this.hub.getState<ScannerSnapshot>("organ:scanner"),
        this.hub.getState<{ aggregate: { blended: { totalXrp: number } } }>("portfolio"),
      ),
    );
  }
}
