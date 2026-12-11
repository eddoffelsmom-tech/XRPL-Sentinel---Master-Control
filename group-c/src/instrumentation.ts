export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ getHub }, { logger }] = await Promise.all([import("@/lib/sentinel/hub"), import("@/lib/sentinel/logger")]);
  // Do not block server start (and the health check) on organ bootstrap.
  getHub().catch((e) => logger("boot").error("hub failed to start", e));
}
