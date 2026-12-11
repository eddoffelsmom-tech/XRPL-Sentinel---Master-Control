export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.SENTINEL_DISABLE === "1") return;
  const { ensureHub } = await import("./lib/sentinel/hub");
  ensureHub();
}
