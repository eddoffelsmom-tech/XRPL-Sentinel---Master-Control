import { desc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { featureVectors, modelVersions, shadowDecisions } from "@/db/schema";
import { Organ, type Field } from "../organ";
import type { LearnerSnapshot, ModelSummary, ShadowStat } from "../types";

type ModelRow = typeof modelVersions.$inferSelect;

export function summarizeModel(row: ModelRow): ModelSummary {
  const metrics = row.metrics as {
    trainN?: number;
    folds?: number;
    oos?: {
      oosN?: number;
      selectedN?: number;
      hitRate?: number | null;
      wilsonLow?: number | null;
      baseline?: number;
      brier?: number | null;
    };
  };
  return {
    id: row.id,
    version: row.version,
    createdAt: row.createdAt.getTime(),
    status: row.status,
    gatePasses: row.gatePasses,
    trainN: metrics.trainN ?? 0,
    oosN: metrics.oos?.oosN ?? 0,
    selectedN: metrics.oos?.selectedN ?? 0,
    hitRate: metrics.oos?.hitRate ?? null,
    wilsonLow: metrics.oos?.wilsonLow ?? null,
    baseline: metrics.oos?.baseline ?? null,
    brier: metrics.oos?.brier ?? null,
    folds: metrics.folds ?? 0,
    note: row.note,
  };
}

export function emptyLearnerSnapshot(asOf: number, note = "No learner model or observations are available."): LearnerSnapshot {
  return {
    asOf,
    status: "insufficient_data",
    gateOpen: false,
    active: null,
    versions: [],
    data: { labelled: 0, unresolved: 0, lastTrainAt: null, lastTrainNote: note },
    shadow: [],
    latest: null,
    threshold: 0.55,
  };
}

export class LearnerOrgan extends Organ {
  readonly id = "learner";
  readonly name = "Learner (read-only)";
  readonly description = "Read-only summary of stored learner models, labelled feature vectors, and shadow outcomes.";
  readonly configSchema: Field[] = [
    { key: "learner.threshold", label: "Probability threshold", type: "number", default: 0.55, min: 0, max: 1 },
  ];

  protected async onStart(): Promise<void> {
    await this.refresh();
    this.every("snapshot", 30_000, () => this.refresh());
  }

  private async refresh(): Promise<void> {
    const asOf = Date.now();
    try {
      const [versions, shadow, counts] = await Promise.all([
        db.select().from(modelVersions).orderBy(desc(modelVersions.version)).limit(8),
        db
          .select({
            decision: shadowDecisions.decision,
            n: sql<number>`count(*)`.mapWith(Number),
            resolved: sql<number>`count(${shadowDecisions.outcomeHit})`.mapWith(Number),
            hits: sql<number>`count(*) filter (where ${shadowDecisions.outcomeHit})`.mapWith(Number),
          })
          .from(shadowDecisions)
          .where(eq(shadowDecisions.simulated, false))
          .groupBy(shadowDecisions.decision),
        db
          .select({
            labelled: sql<number>`count(*) filter (where label is not null)`.mapWith(Number),
            unresolved: sql<number>`count(*) filter (where label is null)`.mapWith(Number),
          })
          .from(featureVectors)
          .where(eq(featureVectors.simulated, false)),
      ]);
      const summaries = versions.map(summarizeModel);
      const active = summaries.find((summary) => summary.status === "active") ?? null;
      const hasData = versions.length > 0 || (counts[0]?.labelled ?? 0) > 0 || (counts[0]?.unresolved ?? 0) > 0 || shadow.length > 0;
      const snapshot: LearnerSnapshot = hasData
        ? {
            asOf,
            status: active ? "ok" : "insufficient_data",
            gateOpen: active?.gatePasses ?? false,
            active,
            versions: summaries,
            data: {
              labelled: counts[0]?.labelled ?? 0,
              unresolved: counts[0]?.unresolved ?? 0,
              lastTrainAt: versions[0]?.createdAt.getTime() ?? null,
              lastTrainNote: versions[0]?.note ?? "No model has been trained.",
            },
            shadow: shadow as ShadowStat[],
            latest: null,
            threshold: 0.55,
          }
        : emptyLearnerSnapshot(asOf);
      this.hub.setState("learner", snapshot);
    } catch (error) {
      this.log.warn("learner snapshot could not be read", error);
      this.hub.setState("learner", emptyLearnerSnapshot(asOf, "Learner data is unavailable; the snapshot is empty."));
    }
  }
}
