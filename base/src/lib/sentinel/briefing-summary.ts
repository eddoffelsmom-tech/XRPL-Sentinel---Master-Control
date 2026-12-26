import type {
  LearnerSnapshot,
  BriefingSnapshot,
  PortfolioSnapshot,
  RadarSnapshot,
  ScannerSnapshot,
  WatchdogSnapshot,
} from "./types";

export interface BriefingSources {
  radar?: RadarSnapshot;
  portfolio?: PortfolioSnapshot;
  scanner?: ScannerSnapshot;
  learner?: LearnerSnapshot;
  watchdog?: WatchdogSnapshot;
}

const SIGNAL_STALE_S = 15 * 60;

function predictabilityFrom(learner: LearnerSnapshot | undefined, now: number): BriefingSnapshot["predictability"] {
  const empty = {
    probability: null,
    rawProbability: null,
    n: null,
    wfHitRate: null,
    wilsonLow: null,
    baseline: null,
    modelVersion: null,
    signalAgeS: null,
  };
  if (!learner?.active) {
    return {
      ...empty,
      state: "no_model",
      note: learner?.data.lastTrainNote ?? "Learner has not published a model snapshot.",
    };
  }

  const model = learner.active;
  const modelSummary = {
    n: model.selectedN,
    wfHitRate: model.hitRate,
    wilsonLow: model.wilsonLow,
    baseline: model.baseline,
    modelVersion: model.version,
  };
  const latest = learner.latest;
  const signalAgeS = latest ? (now - latest.ts) / 1000 : null;
  const rawProbability = latest?.probability ?? null;

  if (!learner.gateOpen) {
    return {
      ...modelSummary,
      state: "quiet",
      probability: null,
      rawProbability,
      signalAgeS,
      note: "The model gate is closed; no probability is surfaced as a signal.",
    };
  }
  if (!latest || signalAgeS === null || signalAgeS > SIGNAL_STALE_S) {
    return {
      ...modelSummary,
      state: "stale",
      probability: null,
      rawProbability,
      signalAgeS,
      note: "There is no recent learner call in the current state.",
    };
  }
  if (latest.decision === "passed") {
    return {
      ...modelSummary,
      state: "ready",
      probability: rawProbability,
      rawProbability,
      signalAgeS,
      note: "The latest learner call passed its model threshold.",
    };
  }
  return {
    ...modelSummary,
    state: "quiet",
    probability: null,
    rawProbability,
    signalAgeS,
    note: `The latest learner call was held back (${latest.reason}).`,
  };
}

export function emptyBriefingSnapshot(asOf: number, note = "No source snapshots are available yet."): BriefingSnapshot {
  return {
    asOf,
    context: { assets: [], held: [] },
    highlights: [],
    sources: [],
    predictability: predictabilityFrom(undefined, asOf),
    note,
  };
}

export function buildBriefingSnapshot(sources: BriefingSources, asOf: number): BriefingSnapshot {
  const highlights: BriefingSnapshot["highlights"] = [];
  const states: BriefingSnapshot["sources"] = [];
  const held = [
    ...new Set(
      sources.portfolio?.accounts.flatMap((account) =>
        account.holdings.filter((holding) => holding.amount > 0).map((holding) => holding.symbol),
      ) ?? [],
    ),
  ].sort();

  if (sources.radar) {
    const radar = sources.radar;
    states.push({ source: "radar", asOf: radar.ts, status: radar.status });
    const moves = radar.moves
      ? `BTC ${radar.moves.btcBps.toFixed(1)} bps, XRP ${radar.moves.xrpBps.toFixed(1)} bps, DEX ${radar.moves.dexBps.toFixed(1)} bps over ${radar.moves.windowS}s.`
      : "Market move data is not available yet.";
    highlights.push({ source: "radar", title: `Radar is ${radar.status}`, detail: moves, asOf: radar.ts });
  }
  if (sources.portfolio) {
    const portfolio = sources.portfolio;
    const totals = portfolio.aggregate.blended;
    states.push({ source: "portfolio", asOf: portfolio.ts, status: portfolio.note ? "partial" : "available" });
    highlights.push({
      source: "portfolio",
      title: "Watch-only portfolio snapshot",
      detail: `${totals.accounts} watched accounts; ${totals.totalXrp.toFixed(4)} XRP total; ${portfolio.aggregate.byAsset.length} asset groups.`,
      asOf: portfolio.ts,
    });
  }
  if (sources.scanner) {
    const scanner = sources.scanner;
    states.push({ source: "scanner", asOf: scanner.asOf, status: scanner.ranked.length ? "available" : "empty" });
    const top = scanner.ranked[0];
    highlights.push({
      source: "scanner",
      title: top ? `Top read-only market: ${top.label}` : "Scanner has no ranked markets",
      detail: top ? `Score ${top.score.toFixed(4)}; spread ${top.spreadBps?.toFixed(1) ?? "unavailable"} bps.` : scanner.note,
      asOf: scanner.asOf,
    });
  }
  if (sources.learner) {
    const learner = sources.learner;
    states.push({ source: "learner", asOf: learner.asOf, status: learner.status });
    highlights.push({
      source: "learner",
      title: learner.active ? `Learner model v${learner.active.version}` : "No active learner model",
      detail: learner.active
        ? `Gate ${learner.gateOpen ? "open" : "closed"}; ${learner.data.labelled} labelled observations.`
        : learner.data.lastTrainNote,
      asOf: learner.asOf,
    });
  }
  if (sources.watchdog) {
    const watchdog = sources.watchdog;
    states.push({ source: "watchdog", asOf: watchdog.ts, status: watchdog.overall });
    highlights.push({
      source: "watchdog",
      title: `System health: ${watchdog.overall}`,
      detail: `Database status: ${watchdog.db}.`,
      asOf: watchdog.ts,
    });
  }

  if (states.length === 0) return emptyBriefingSnapshot(asOf);
  return {
    asOf,
    context: { assets: held, held },
    highlights,
    sources: states,
    predictability: predictabilityFrom(sources.learner, asOf),
    note: "Briefing is composed only from current in-memory organ snapshots; it does not fetch or persist data.",
  };
}
