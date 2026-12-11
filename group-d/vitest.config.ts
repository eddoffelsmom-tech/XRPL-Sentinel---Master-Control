import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: { environment: "node", include: ["tests/**/*.test.ts"], testTimeout: 20_000, env: { SENTINEL_LOG_DIR: path.join(os.tmpdir(), "sentinel-vitest-logs") } },
});
