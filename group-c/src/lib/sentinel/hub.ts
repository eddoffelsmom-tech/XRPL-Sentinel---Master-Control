import { desc, lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { sentinelAlerts, sentinelHeartbeats, sentinelSamples } from "@/db/schema";
import { ensureDbExtras } from "./db-extras";
import { EventBus } from "./event-bus";
import { logger } from "./logger";
import { redact } from "./redact";
import { getSettings, loadSettings, settingsVersion } from "./settings";
import type { HubApi, Organ } from "./organ";
import type { Alert, AlertInput, OrganInfo } from "./types";

const log = logger("hub");

function deepFreeze<T>(o: T): T {
  if (o && typeof o === "object" && !Object.isFrozen(o)) {
    Object.freeze(o);
    for (const v of Object.values(o as Record<string, unknown>)) deepFreeze(v);
  }
  return o;
}

export class Hub implements HubApi {
  readonly bus = new EventBus();
  private state = new Map<string, unknown>();
  private organList: Organ[] = [];
  private cooldowns = new Map<string, number>();
  private recentAlerts: Alert[] = [];
  private timers: Array<ReturnType<typeof setInterval>> = [];
  private started = false;

  register(o: Organ) {
    this.organList.push(o);
  }

  /** Snapshots are cloned and frozen: consumers can never mutate organ internals. */
  setState(key: string, snapshot: unknown) {
    this.state.set(key, deepFreeze(structuredClone(snapshot)));
  }
  getState<T>(key: string): T | undefined {
    return this.state.get(key) as T | undefined;
  }
  allState(): Record<string, unknown> {
    return Object.fromEntries(this.state);
  }
  organs(): OrganInfo[] {
    return this.organList.map((o) => o.info());
  }
  alerts(): readonly Alert[] {
    return this.recentAlerts;
  }
  meta() {
    return { settingsVersion: settingsVersion(), startedAt: this.startedAt };
  }
  startedAt = Date.now();

  heartbeat(organId: string, status: string, detail = "") {
    db.insert(sentinelHeartbeats)
      .values({ organId, status, detail: redact(detail).slice(0, 500) })
      .catch((e) => log.warn("heartbeat write failed", e));
  }

  async notify(a: AlertInput): Promise<Alert | null> {
    const now = Date.now();
    if (a.key) {
      const last = this.cooldowns.get(a.key) ?? 0;
      if (now - last < (a.cooldownS ?? 120) * 1000) return null;
      this.cooldowns.set(a.key, now);
    }
    const clean: AlertInput = {
      ...a,
      severity: a.severity ?? "info",
      title: redact(a.title),
      body: redact(a.body ?? ""),
      actionable: a.actionable === true,
    };
    let id = -now;
    try {
      const [row] = await db
        .insert(sentinelAlerts)
        .values({
          source: clean.source,
          kind: clean.kind,
          severity: clean.severity!,
          title: clean.title,
          body: clean.body!,
          actionable: clean.actionable!,
          meta: clean.meta ?? null,
        })
        .returning({ id: sentinelAlerts.id });
      id = row.id;
    } catch (e) {
      log.warn("alert persist failed", e);
    }
    const alert: Alert = { ...clean, id, ts: now };
    this.recentAlerts = [alert, ...this.recentAlerts].slice(0, 50);
    this.bus.publish("alert", alert);
    void this.push(alert);
    return alert;
  }

  /** ntfy push for warn/critical/actionable only. Topic is a secret; never logged. */
  private async push(a: Alert) {
    const topic = process.env.NTFY_TOPIC;
    if (!topic || !(a.actionable || a.severity === "warn" || a.severity === "critical")) return;
    try {
      const server = process.env.NTFY_SERVER ?? "https://ntfy.sh";
      await fetch(`${server}/${encodeURIComponent(topic)}`, {
        method: "POST",
        headers: { Title: a.title.slice(0, 120), Priority: a.severity === "critical" ? "5" : "3" },
        body: (a.body ?? "").slice(0, 500),
        signal: AbortSignal.timeout(5000),
      });
    } catch (e) {
      log.warn("ntfy push failed", e);
    }
  }

  async start() {
    if (this.started) return;
    this.started = true;
    this.startedAt = Date.now();
    try {
      await ensureDbExtras();
    } catch (e) {
      log.error("db extras failed", e);
    }
    await loadSettings();
    try {
      const rows = await db.select().from(sentinelAlerts).orderBy(desc(sentinelAlerts.ts)).limit(30);
      this.recentAlerts = rows.map((r) => ({
        id: r.id,
        ts: r.ts.getTime(),
        source: r.source,
        kind: r.kind,
        severity: r.severity as Alert["severity"],
        title: r.title,
        body: r.body,
        actionable: r.actionable,
        meta: r.meta ?? undefined,
      }));
    } catch (e) {
      log.warn("could not preload alerts", e);
    }
    for (const o of this.organList) await o.start();
    this.timers.push(setInterval(() => void loadSettings(), 60_000));
    this.timers.push(setInterval(() => void this.prune(), 3_600_000));
    for (const t of this.timers) t.unref?.();
    log.info(`started ${this.organList.length} organs`);
  }

  async stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const o of this.organList) await o.stop();
    this.started = false;
  }

  /** Retention. Training data (feature_vectors, predictions, shadow_decisions) is deliberately kept. */
  private async prune() {
    const cutoff = new Date(Date.now() - getSettings().retentionDays * 86_400_000);
    try {
      await db.delete(sentinelSamples).where(lt(sentinelSamples.ts, cutoff));
      await db.delete(sentinelHeartbeats).where(lt(sentinelHeartbeats.ts, cutoff));
      await db.execute(sql`select 1`);
    } catch (e) {
      log.warn("prune failed", e);
    }
  }
}

const g = globalThis as typeof globalThis & { __sentinelHub?: Promise<Hub> };

/** Process-wide singleton; first caller builds and starts it. */
export function getHub(): Promise<Hub> {
  if (!g.__sentinelHub) {
    g.__sentinelHub = (async () => {
      const hub = new Hub();
      const [{ RadarOrgan }, { LearnerOrgan }, { BriefingOrgan }, { ScannerOrgan }] = await Promise.all([
        import("./organs/radar"),
        import("./organs/learner"),
        import("./organs/briefing"),
        import("./organs/scanner"),
      ]);
      const s = (await loadSettings()) ?? getSettings();
      if (s.radar.enabled) hub.register(new RadarOrgan(hub));
      if (s.learner.enabled) hub.register(new LearnerOrgan(hub));
      if (s.briefing.enabled) hub.register(new BriefingOrgan(hub));
      if (s.scanner.enabled) hub.register(new ScannerOrgan(hub));
      await hub.start();
      return hub;
    })().catch((e) => {
      g.__sentinelHub = undefined;
      throw e;
    });
  }
  return g.__sentinelHub;
}
