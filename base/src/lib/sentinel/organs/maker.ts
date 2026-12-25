import { count, eq } from "drizzle-orm";
import { sentinelMakerFills, sentinelMakerMarks } from "@/db/schema";
import { Organ } from "../organ";

export interface MakerSnapshot {
  status: "disabled";
  mode: "paper-read-only";
  enabled: false;
  placementEnabled: false;
  paperReadOnly: true;
  fills: number;
  marks: number;
  note: string;
}

export function buildMakerSnapshot(fills = 0, marks = 0): MakerSnapshot {
  return {
    status: "disabled",
    mode: "paper-read-only",
    enabled: false,
    placementEnabled: false,
    paperReadOnly: true,
    fills: Math.max(0, fills),
    marks: Math.max(0, marks),
    note: "Maker placement is permanently disabled. Existing paper-fill and mark data is read-only.",
  };
}

export class MakerOrgan extends Organ {
  readonly id = "maker";
  readonly name = "Maker (disabled)";
  readonly description = "Read-only paper-fill and mark snapshot. Live quotes and placement are permanently disabled.";

  protected async onStart(): Promise<void> {
    await this.publish();
    this.every("paper-readonly", 30_000, async () => this.publish());
  }

  private async publish(): Promise<void> {
    let fills = 0;
    let marks = 0;
    try {
      const { db } = await import("@/db");
      const [fillRows, markRows] = await Promise.all([
        db.select({ count: count() }).from(sentinelMakerFills).where(eq(sentinelMakerFills.simulated, true)),
        db.select({ count: count() }).from(sentinelMakerMarks).where(eq(sentinelMakerMarks.simulated, true)),
      ]);
      fills = Number(fillRows[0]?.count ?? 0);
      marks = Number(markRows[0]?.count ?? 0);
    } catch {
      // Missing or unavailable paper data becomes an empty read-only snapshot.
    }
    this.hub.setState("organ:maker", buildMakerSnapshot(fills, marks));
  }
}
