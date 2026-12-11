export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startSentinel } = await import("./lib/sentinel/bootstrap");
    await startSentinel();
  }
}
