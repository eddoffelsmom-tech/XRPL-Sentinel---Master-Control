import { eq } from "drizzle-orm";
import { db } from "@/db";
import { sentinelSettings } from "@/db/schema";
import { logger } from "./logger";

const log = logger("killswitch");

// Sticky in-memory flag: once engaged it stays engaged for this process even if the DB write fails.
const g = globalThis as typeof globalThis & { __sentinelKill?: { engaged: boolean; reason: string | null } };
g.__sentinelKill ??= { engaged: false, reason: null };

export interface KillStatus {
  engaged: boolean;
  reason: string | null;
}

export async function engage(reason: string): Promise<void> {
  g.__sentinelKill = { engaged: true, reason };
  log.warn("kill switch ENGAGED", { reason });
  try {
    await db
      .insert(sentinelSettings)
      .values({ key: "killswitch", value: { engaged: true, reason, at: Date.now() } })
      .onConflictDoUpdate({ target: sentinelSettings.key, set: { value: { engaged: true, reason, at: Date.now() }, updatedAt: new Date() } });
  } catch (e) {
    log.error("could not persist kill switch (still engaged in memory)", e);
  }
}

/** Operator-only (CLI/psql). Intentionally not reachable from any route. */
export async function release(): Promise<void> {
  g.__sentinelKill = { engaged: false, reason: null };
  await db.delete(sentinelSettings).where(eq(sentinelSettings.key, "killswitch"));
}

/** Fails closed: if the state cannot be read, the switch is treated as engaged. */
export async function status(): Promise<KillStatus> {
  if (g.__sentinelKill!.engaged) return { ...g.__sentinelKill! };
  try {
    const rows = await db.select().from(sentinelSettings).where(eq(sentinelSettings.key, "killswitch"));
    const v = rows[0]?.value as { engaged?: boolean; reason?: string } | undefined;
    if (v?.engaged) {
      g.__sentinelKill = { engaged: true, reason: v.reason ?? "persisted" };
      return { ...g.__sentinelKill };
    }
    return { engaged: false, reason: null };
  } catch {
    return { engaged: true, reason: "kill switch state unreadable (fail closed)" };
  }
}

export async function isEngaged(): Promise<boolean> {
  return (await status()).engaged;
}
