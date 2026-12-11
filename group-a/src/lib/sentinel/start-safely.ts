import { logger } from "./logger";

/** The web UI must still come up (and /api/health stay green) even if the engine cannot start. */
export async function startSafely(): Promise<void> {
  try {
    const { startSentinel } = await import("./bootstrap");
    await startSentinel();
  } catch (e) {
    logger("bootstrap").error("sentinel failed to start", { error: e instanceof Error ? e.message : String(e) });
  }
}
