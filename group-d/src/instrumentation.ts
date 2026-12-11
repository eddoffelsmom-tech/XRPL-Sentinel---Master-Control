export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getHub } = await import("./lib/sentinel/hub");
  getHub();
}
