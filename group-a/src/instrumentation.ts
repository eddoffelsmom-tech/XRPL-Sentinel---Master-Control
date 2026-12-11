export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startSafely } = await import("./lib/sentinel/start-safely");
  await startSafely();
}
