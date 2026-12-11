/** Pure learner maths: logistic regression + strict expanding-window walk-forward. No I/O. */
import { edgeReport, wilson } from "./radar-math";
import type { EdgeReport } from "./types";

export interface LabelledRow {
  /** When the prediction was made. */
  ts: number;
  /** When its label became known (horizon elapsed). Used to prevent label leakage. */
  resolvedAt: number;
  x: number[];
  y: 0 | 1;
}

export interface LogReg {
  mean: number[];
  std: number[];
  w: number[];
  b: number;
}

const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

export function trainLogReg(X: number[][], y: number[], opts: { l2?: number; epochs?: number; lr?: number } = {}): LogReg {
  const n = X.length;
  const d = n ? X[0].length : 0;
  const l2 = opts.l2 ?? 0.05;
  const epochs = opts.epochs ?? 300;
  const lr = opts.lr ?? 0.2;
  const mean = new Array(d).fill(0);
  const std = new Array(d).fill(1);
  for (let j = 0; j < d; j++) {
    let m = 0;
    for (let i = 0; i < n; i++) m += X[i][j];
    m /= Math.max(n, 1);
    let v = 0;
    for (let i = 0; i < n; i++) v += (X[i][j] - m) ** 2;
    mean[j] = m;
    std[j] = Math.sqrt(v / Math.max(n - 1, 1)) || 1;
  }
  const Z = X.map((r) => r.map((v, j) => (v - mean[j]) / std[j]));
  const w = new Array(d).fill(0);
  // start the intercept at the base rate so tiny samples don't begin wildly off
  const p0 = Math.min(0.99, Math.max(0.01, y.reduce((a, b) => a + b, 0) / Math.max(n, 1)));
  let b = Math.log(p0 / (1 - p0));
  for (let e = 0; e < epochs; e++) {
    const gw = new Array(d).fill(0);
    let gb = 0;
    for (let i = 0; i < n; i++) {
      let z = b;
      for (let j = 0; j < d; j++) z += w[j] * Z[i][j];
      const err = sigmoid(z) - y[i];
      gb += err;
      for (let j = 0; j < d; j++) gw[j] += err * Z[i][j];
    }
    for (let j = 0; j < d; j++) w[j] -= lr * (gw[j] / Math.max(n, 1) + l2 * w[j]);
    b -= lr * (gb / Math.max(n, 1));
  }
  return { mean, std, w, b };
}

export function predictProba(m: LogReg, x: number[]): number {
  let z = m.b;
  for (let j = 0; j < m.w.length; j++) z += m.w[j] * (((x[j] ?? 0) - m.mean[j]) / m.std[j]);
  return sigmoid(z);
}

export interface Fold {
  trainN: number;
  testN: number;
  testStartTs: number;
  maxTrainResolvedAt: number;
}
export interface OosPoint {
  p: number;
  y: number;
}

export interface WalkForwardResult {
  oos: OosPoint[];
  folds: Fold[];
}

/**
 * Expanding-window walk-forward. For each test block, the model is trained ONLY on earlier rows
 * whose labels had already resolved before the block's first prediction (no label leakage),
 * and never sees any test row. Rows must be sorted by ts ascending.
 */
export function walkForward(rows: LabelledRow[], o: { minTrain: number; step: number; l2?: number; epochs?: number }): WalkForwardResult {
  const oos: OosPoint[] = [];
  const folds: Fold[] = [];
  for (let start = o.minTrain; start < rows.length; start += o.step) {
    const test = rows.slice(start, start + o.step);
    if (!test.length) break;
    const testStartTs = test[0].ts;
    const train = rows.slice(0, start).filter((r) => r.resolvedAt <= testStartTs);
    if (train.length < Math.max(10, Math.floor(o.minTrain * 0.6))) continue;
    const model = trainLogReg(
      train.map((r) => r.x),
      train.map((r) => r.y),
      { l2: o.l2, epochs: o.epochs },
    );
    for (const r of test) oos.push({ p: predictProba(model, r.x), y: r.y });
    folds.push({ trainN: train.length, testN: test.length, testStartTs, maxTrainResolvedAt: Math.max(...train.map((r) => r.resolvedAt)) });
  }
  return { oos, folds };
}

export interface OosSummary {
  oosN: number;
  selectedN: number;
  selectedHits: number;
  hitRate: number | null;
  wilsonLow: number | null;
  /** Raw hit rate of every radar prediction in the OOS window (the "no model" comparator). */
  labelRate: number;
  brier: number | null;
  logloss: number | null;
  baseline: number;
  gate: EdgeReport;
}

/**
 * Gate = edgeReport on the selected (p ≥ threshold) subset against
 * max(raw label rate, market baseline): the model must beat both "take every call" and "always bet one side".
 */
export function summarizeOos(oos: OosPoint[], threshold: number, marketBaseline: number, minOosN: number): OosSummary {
  const n = oos.length;
  const selected = oos.filter((o) => o.p >= threshold);
  const selectedHits = selected.reduce((a, o) => a + o.y, 0);
  const labelRate = n ? oos.reduce((a, o) => a + o.y, 0) / n : 0;
  const baseline = Math.max(labelRate, marketBaseline);
  const eps = 1e-9;
  const brier = n ? oos.reduce((a, o) => a + (o.p - o.y) ** 2, 0) / n : null;
  const logloss = n ? -oos.reduce((a, o) => a + (o.y ? Math.log(o.p + eps) : Math.log(1 - o.p + eps)), 0) / n : null;
  return {
    oosN: n,
    selectedN: selected.length,
    selectedHits,
    hitRate: selected.length ? selectedHits / selected.length : null,
    wilsonLow: selected.length ? wilson(selectedHits, selected.length).low : null,
    labelRate,
    brier,
    logloss,
    baseline,
    gate: edgeReport(selectedHits, selected.length, baseline, minOosN),
  };
}

/** Live degradation test for the active model: even the optimistic bound is below baseline. */
export function isDegraded(hits: number, n: number, baseline: number, minN: number): boolean {
  if (n < minN) return false;
  return wilson(hits, n).high < baseline;
}
