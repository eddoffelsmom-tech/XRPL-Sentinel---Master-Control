import { and, desc, eq, isNotNull, max, sql } from "drizzle-orm";
import { db } from "@/db";
import { featureVectors, modelVersions, shadowDecisions } from "@/db/schema";
import { FEATURE_NAMES, regimeOf, timeBucketOf, toVector } from "../features";
import { isDegraded, predictProba, summarizeOos, trainLogReg, walkForward, type LabelledRow, type LogReg } from "../learner-math";
import { Organ } from "../organ";
import { getSettings } from "../settings";
import type { LearnerSnapshot, ModelSummary, RadarSnapshot, ShadowStat } from "../types";
import type { PredictionEvent } from "./radar";

type ModelRow = typeof modelVersions.$inferSelect;

interface Loaded {
  id: number;
  version: number;
  model: LogReg;
  names: string[];
}

export function summarizeModel(r: ModelRow): ModelSummary {
  const m = r.metrics as {
    trainN?: number;
    folds?: number;
    oos?: { oosN: number; selectedN: number; hitRate: number | null; wilsonLow: number | null; baseline: number; brier: number | null };
  };
  return {
    id: r.id,
    version: r.version,
    createdAt: r.createdAt.getTime(),
    status: r.status,
    gatePasses: r.gatePasses,
    trainN: m.trainN ?? 0,
    oosN: m.oos?.oosN ?? 0,
    selectedN: m.oos?.selectedN ?? 0,
    hitRate: m.oos?.hitRate ?? null,
    wilsonLow: m.oos?.wilsonLow ?? null,
    baseline: m.oos?.baseline ?? null,
    brier: m.oos?.brier ?? null,
    folds: m.folds ?? 0,
    note: r.note,
  };
}

export class LearnerOrgan extends Organ {
  readonly id = "learner";
  readonly name = "Learner";
  readonly description =
    "Pure-TS logistic regression over radar feature vectors. Strict walk-forward validation; stays quiet unless out-of-sample edge clears the Wilson gate. Logs every quiet/blocked call as a shadow decision.";
  readonly requires = ["db", "radar"];
  readonly configSchema = [
    { key: "learner.threshold", label: "Probability threshold", type: "number" as const },
    { key: "learner.retrainEveryS", label: "Retrain every (s)", type: "number" as const },
  ];

  private active: Loaded | null = null;
  private gateOpen = false;
  private status: LearnerSnapshot["status"] = "starting";
  private lastTrainAt: number | null = null;
  private lastTrainNote = "not trained yet";
  private latest: LearnerSnapshot["latest"] = null;
  private training = false;

  protected async onStart() {
    await this.loadActive();
    this.subscribe<PredictionEvent>("prediction", (ev) => this.onPrediction(ev));
    this.every("train", () => getSettings().learner.retrainEveryS * 1000, () => this.train(), 15_000);
    this.every("maintain", 30_000, () => this.maintain(), 2_000);
  }

  private async loadActive() {
    const [row] = await db.select().from(modelVersions).where(eq(modelVersions.status, "active")).orderBy(desc(modelVersions.version)).limit(1);
    this.active = row ? this.toLoaded(row) : null;
    this.gateOpen = row?.gatePasses ?? false;
  }

  private toLoaded(r: ModelRow): Loaded {
    return { id: r.id, version: r.version, model: r.params as unknown as LogReg, names: r.featureNames };
  }

  /* ── live scoring ── */
  private async onPrediction(ev: PredictionEvent) {
    const cfg = getSettings().learner;
    const f = ev.features;
    const regime = regimeOf(f.volBps ?? 0);
    const timeBucket = timeBucketOf(ev.ts);
    await db
      .insert(featureVectors)
      .values({
        ts: new Date(ev.ts),
        predictionId: ev.id,
        features: f,
        cacheAges: ev.cacheAges,
        venue: ev.venue,
        regime,
        timeBucket,
        simulated: ev.simulated,
      })
      .onConflictDoNothing();

    let probability: number | null = null;
    if (this.active) probability = predictProba(this.active.model, toVector(f, this.active.names));

    let decision: "passed" | "quiet" | "blocked";
    let reason: string;
    if (ev.blockedReason) {
      decision = "blocked";
      reason = ev.blockedReason === "edge_gate" ? "radar_edge_gate" : ev.blockedReason;
    } else if (!this.active) {
      decision = "quiet";
      reason = "no_model";
    } else if (!this.gateOpen) {
      decision = "quiet";
      reason = "walk_forward_gate_closed";
    } else if ((probability ?? 0) < cfg.threshold) {
      decision = "quiet";
      reason = "below_threshold";
    } else {
      decision = "passed";
      reason = "p>=threshold";
    }

    await db
      .insert(shadowDecisions)
      .values({
        ts: new Date(ev.ts),
        predictionId: ev.id,
        modelVersionId: this.active?.id ?? null,
        probability,
        decision,
        reason,
        simulated: ev.simulated,
      })
      .onConflictDoNothing();

    this.latest = { predictionId: ev.id, ts: ev.ts, probability, decision, reason };
    await this.publish();
  }

  /* ── training ── */
  async train() {
    if (this.training) return;
    this.training = true;
    try {
      await this.trainInner();
    } finally {
      this.training = false;
    }
  }

  private async trainInner() {
    const cfg = getSettings().learner;
    const raw = await db
      .select({ ts: featureVectors.ts, f: featureVectors.features, y: featureVectors.label, r: featureVectors.resolvedAt })
      .from(featureVectors)
      .where(and(eq(featureVectors.simulated, false), isNotNull(featureVectors.label), isNotNull(featureVectors.resolvedAt)))
      .orderBy(desc(featureVectors.ts))
      .limit(cfg.maxSamples);
    const rows: LabelledRow[] = raw
      .reverse()
      .map((r) => ({ ts: r.ts.getTime(), resolvedAt: r.r!.getTime(), x: toVector(r.f, FEATURE_NAMES), y: (r.y === 1 ? 1 : 0) as 0 | 1 }));

    this.lastTrainAt = Date.now();
    if (rows.length < cfg.minTrainN) {
      this.status = "insufficient_data";
      this.lastTrainNote = `need ${cfg.minTrainN} labelled live vectors, have ${rows.length}`;
      this.gateOpen = false;
      await this.publish();
      return;
    }

    const radar = this.hub.getState<RadarSnapshot>("radar");
    const marketBaseline = radar?.edge.baseline ?? 0.5;
    const wf = walkForward(rows, { minTrain: cfg.wfMinTrain, step: cfg.wfStep, l2: cfg.l2 });
    const oos = summarizeOos(wf.oos, cfg.threshold, marketBaseline, cfg.minOosN);
    const final = trainLogReg(
      rows.map((r) => r.x),
      rows.map((r) => r.y),
      { l2: cfg.l2 },
    );

    const [{ v }] = await db.select({ v: max(modelVersions.version) }).from(modelVersions);
    const version = (v ?? 0) + 1;
    const pass = oos.gate.passes;
    const note = pass ? `walk-forward OK: ${oos.gate.reason}` : `quiet: ${oos.gate.reason}`;
    const prev = this.active;

    const [row] = await db
      .insert(modelVersions)
      .values({
        version,
        kind: "logreg",
        featureNames: [...FEATURE_NAMES],
        params: final as unknown as Record<string, unknown>,
        metrics: {
          trainN: rows.length,
          folds: wf.folds.length,
          foldDiagnostics: wf.folds.slice(-10),
          oos: { ...oos, gate: oos.gate },
          threshold: cfg.threshold,
          marketBaseline,
        },
        gatePasses: pass,
        status: pass ? "active" : "rejected",
        parentId: prev?.id ?? null,
        note,
      })
      .returning();

    if (pass) {
      if (prev) await db.update(modelVersions).set({ status: "retired" }).where(eq(modelVersions.id, prev.id));
      this.active = this.toLoaded(row);
    }
    this.gateOpen = pass; // current evidence decides whether we speak, not the previous model's history
    this.status = "ok";
    this.lastTrainNote = `v${version}: ${note}`;
    this.log.info(`trained v${version} n=${rows.length} oosN=${oos.oosN} gate=${pass}`);
    await this.publish();
  }

  /**
   * Operator/automatic rollback. Without a target, reverts to the active model's parent.
   * Leaves the learner quiet (gate closed) until the next walk-forward passes.
   */
  async rollback(targetVersion?: number): Promise<{ ok: boolean; detail: string }> {
    if (!this.active) return { ok: false, detail: "no active model" };
    const [cur] = await db.select().from(modelVersions).where(eq(modelVersions.id, this.active.id));
    let target: ModelRow | undefined;
    if (targetVersion !== undefined) {
      [target] = await db.select().from(modelVersions).where(eq(modelVersions.version, targetVersion));
    } else if (cur?.parentId) {
      [target] = await db.select().from(modelVersions).where(eq(modelVersions.id, cur.parentId));
    }
    await db.update(modelVersions).set({ status: "rolled_back" }).where(eq(modelVersions.id, this.active.id));
    if (target && target.id !== this.active.id) {
      await db.update(modelVersions).set({ status: "active" }).where(eq(modelVersions.id, target.id));
      this.active = this.toLoaded(target);
    } else {
      this.active = null;
    }
    this.gateOpen = false;
    this.lastTrainNote = `rolled back${target ? ` to v${target.version}` : " (no parent; no active model)"}`;
    await this.publish();
    return { ok: true, detail: this.lastTrainNote };
  }

  /* ── upkeep: labels, shadow outcomes, degradation check ── */
  private async maintain() {
    await db.execute(sql`
      update feature_vectors fv
         set label = case when p.hit then 1 else 0 end, resolved_at = p.resolved_at
        from sentinel_predictions p
       where fv.prediction_id = p.id and fv.label is null and p.resolved_at is not null and p.hit is not null`);
    await db.execute(sql`
      update shadow_decisions sd
         set outcome_hit = p.hit, resolved_at = p.resolved_at
        from sentinel_predictions p
       where sd.prediction_id = p.id and sd.resolved_at is null and p.resolved_at is not null and p.hit is not null`);

    const cfg = getSettings().learner;
    if (this.active) {
      const [s] = await db
        .select({
          n: sql<number>`count(*)`.mapWith(Number),
          hits: sql<number>`count(*) filter (where ${shadowDecisions.outcomeHit})`.mapWith(Number),
        })
        .from(shadowDecisions)
        .where(
          and(
            eq(shadowDecisions.modelVersionId, this.active.id),
            eq(shadowDecisions.decision, "passed"),
            eq(shadowDecisions.simulated, false),
            isNotNull(shadowDecisions.outcomeHit),
          ),
        );
      const baseline = this.hub.getState<RadarSnapshot>("radar")?.edge.baseline ?? 0.5;
      if (s && isDegraded(s.hits, s.n, baseline, cfg.rollbackMinN)) {
        const v = this.active.version;
        const r = await this.rollback();
        await this.hub.notify({
          source: "learner",
          kind: "model_rollback",
          severity: "warn",
          key: `learner:rollback:${v}`,
          title: `Model v${v} rolled back`,
          body: `Live passed-call hit rate ${s.hits}/${s.n} is below baseline ${(baseline * 100).toFixed(1)}% even at the upper bound. ${r.detail}`,
        });
      }
    }
    await this.publish();
  }

  private async publish() {
    const [vers, shadow, counts] = await Promise.all([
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
    const summaries = vers.map(summarizeModel);
    const snap: LearnerSnapshot = {
      asOf: Date.now(),
      status: this.status,
      gateOpen: this.gateOpen,
      active: summaries.find((s) => s.id === this.active?.id) ?? null,
      versions: summaries,
      data: {
        labelled: counts[0]?.labelled ?? 0,
        unresolved: counts[0]?.unresolved ?? 0,
        lastTrainAt: this.lastTrainAt,
        lastTrainNote: this.lastTrainNote,
      },
      shadow: shadow as ShadowStat[],
      latest: this.latest,
      threshold: getSettings().learner.threshold,
    };
    this.hub.setState("learner", snap);
  }
}
