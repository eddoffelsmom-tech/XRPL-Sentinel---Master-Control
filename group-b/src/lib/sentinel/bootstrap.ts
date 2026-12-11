import { logger } from "./logger";
import { ensureDbExtras } from "./db-extras";
import { getHub } from "./hub";
import { MakerOrgan } from "./organs/maker";
import { PortfolioOrgan } from "./organs/portfolio";
import { RadarOrgan } from "./organs/radar";
import { WatchdogOrgan } from "./organs/watchdog";

const log = logger("bootstrap");
const g = globalThis as typeof globalThis & { __sentinelStarted?: boolean };

/** Starts the Hub and all organs inside the Next server process (called once from instrumentation.ts). */
export async function startSentinel(): Promise<void> {
  if (g.__sentinelStarted || process.env.SENTINEL_DISABLE === "1") return;
  g.__sentinelStarted = true;
  await ensureDbExtras();
  const hub = getHub();
  hub.register(new RadarOrgan(hub));
  hub.register(new WatchdogOrgan(hub));
  hub.register(new PortfolioOrgan(hub));
  hub.register(new MakerOrgan(hub));
  await hub.startAll();
  log.info("sentinel started", { organs: hub.organs().map((o) => o.id) });
}
