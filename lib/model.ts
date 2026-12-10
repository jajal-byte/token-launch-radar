/** Protocol and snapshot records are the complete input vocabulary for this offline model. */
export interface Protocol {
  slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number;
  change_7d: number | null; mcap_usd: number | null; listed_at: string | null;
  gecko_id: string | null; symbol: string | null;
}
export interface Snapshot { as_of: string; source: string; floor_usd: number; protocols: Protocol[]; watchlist: string[] }

// Value-model shrinkage constants keep small peer categories anchored to the snapshot-wide peer distribution.
const MULTIPLE_SHRINK_K = 4;
const ADJUSTMENT_LAMBDA = 100;
const ADJUSTMENT_PRIOR_GROWTH = Math.log10(1.30);
const ADJUSTMENT_PRIOR_AGE = Math.log10(1.15 / 0.85);
const ADJUSTMENT_MIN_FACTOR = 0.55;
const ADJUSTMENT_MAX_FACTOR = 1.80;
const CONFORMAL_TARGET = 0.80;
const CONFORMAL_SCALE_MIN = 0.65;
const CONFORMAL_SCALE_MAX = 1.35;
const QUARTILE_LOW = 0.25;
const QUARTILE_HIGH = 0.75;
const VALUE_GROWTH_LIMIT = 40;
const VALUE_GROWTH_SCALE = 15;
const VALUE_AGE_SCALE_DAYS = 540;
const DAY_MS = 86_400_000;
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);

// Odds use standardized pre-token facts only. A ridge penalty stabilizes correlated category/chain signals.
const ODDS_LAMBDA = 30;
const ODDS_CATEGORY_K = 8;
const ODDS_CHAIN_K = 20;
const ODDS_FOLDS = 5;
const ODDS_IRLS_ITERATIONS = 60;
const ODDS_IRLS_TOLERANCE = 1e-8;
const ODDS_HASH_SEED = 0x51f15e;
const HAZARD_BINS = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, Infinity];
const HAZARD_CENTERS = [0.25, 0.75, 1.25, 1.75, 2.25, 2.75, 3.25, 3.75, 4.5, 6];
// Farm returns assume a fixed $5,000 position and a 5% airdrop pool; share is capped at .05% of that pool.
const FARM_REFERENCE_CAPITAL = 5_000;
const FARM_AIRDROP_FRACTION = 0.05;
const FARM_POOL_SHARE_CAP = 0.0005;
const FARM_TVL_FLOOR = 10_000_000;
const FARM_SETUP_EXIT_HOURS = 1.6;
const FARM_HOURS_PER_WEEK = 10 / 60;
const FARM_FIXED_TRANSACTIONS = 8;
const FARM_TRANSACTIONS_PER_HALF_WEEK = 1;
// Bootstrap and placebo use separate fixed seeds so their draws are reproducible and independent.
const PLACEBO_RUNS = 200;
const PLACEBO_SEED = 0x71ace;
const BOOTSTRAP_RUNS = 200;
const BOOTSTRAP_SEED = 0xc0ffee;
const BOOTSTRAP_LOW = 0.10;
const BOOTSTRAP_HIGH = 0.90;

const log10 = (x: number) => Math.log10(x);
const pow10 = (x: number) => 10 ** x;
const roundUsd = (x: number) => Math.round(x);
const round2 = (x: number) => Math.round(x * 100) / 100;
const round3 = (x: number) => Math.round(x * 1000) / 1000;
const round4 = (x: number) => Math.round(x * 10000) / 10000;
const clamp = (x: number, low: number, high: number) => Math.max(low, Math.min(high, x));
const categoryOf = (p: Protocol) => p.category ?? 'Uncategorised';
const isTokened = (p: Protocol) => p.gecko_id !== null || p.symbol !== null;

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
function quantile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const at = clamp(p, 0, 1) * (sorted.length - 1);
  const lo = Math.floor(at), hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}
function shrink(value: number, prior: number, count: number, k: number): number {
  const weight = count / (count + k);
  return weight * value + (1 - weight) * prior;
}
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const to = Date.parse(`${asOf}T00:00:00Z`), from = Date.parse(`${listedAt}T00:00:00Z`);
  return Number.isFinite(to) && Number.isFinite(from) ? Math.max(0, Math.floor((to - from) / DAY_MS)) : null;
}
function stableHash(slug: string, seed = ODDS_HASH_SEED): number {
  let hash = (2166136261 ^ seed) >>> 0;
  for (const char of slug) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  return hash >>> 0;
}
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}

// ------------------------------ value fit and prediction
interface CategoryValueFit {
  count: number; medianLog: number; lowLog: number; highLog: number; residual: number;
}
interface AdjustmentFit { intercept: number; growth: number; age: number }
interface ValueFit {
  peers: Protocol[]; globalMedianLog: number; globalLowLog: number; globalHighLog: number;
  sizeIntercept: number; sizeSlope: number; categories: Map<string, CategoryValueFit>; adjustment: AdjustmentFit;
}
type Ablation = 'base_only' | 'growth_only' | 'age_only' | 'both';
interface ValuePrediction {
  implied: number; base: number; e1: number; e2: number; adjustmentFactor: number;
  categoryDispersion: number; age: number | null; multiple: number; peerCount: number;
  growthFeature: number; ageFeature: number;
}
function valueFeatures(p: Protocol, asOf: string): { growth: number; age: number | null; ageFeature: number } {
  const growth = p.change_7d === null ? 0 : Math.tanh(clamp(p.change_7d, -VALUE_GROWTH_LIMIT, VALUE_GROWTH_LIMIT) / VALUE_GROWTH_SCALE);
  const age = ageDays(asOf, p.listed_at);
  return { growth, age, ageFeature: age === null ? 0 : (1 - Math.exp(-age / VALUE_AGE_SCALE_DAYS)) - 0.5 };
}
function solveLinear(matrix: number[][], vector: number[]): number[] {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let row = col + 1; row < n; row++) if (Math.abs(a[row][col]) > Math.abs(a[pivot][col])) pivot = row;
    if (Math.abs(a[pivot][col]) < 1e-14) continue;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    const divisor = a[col][col];
    for (let j = col; j <= n; j++) a[col][j] /= divisor;
    for (let row = 0; row < n; row++) {
      if (row === col) continue;
      const factor = a[row][col];
      for (let j = col; j <= n; j++) a[row][j] -= factor * a[col][j];
    }
  }
  return a.map((row) => row[n]);
}
function fitAdjustment(peers: Protocol[], asOf: string, basePredictor: (p: Protocol) => number, ablation: Ablation): AdjustmentFit {
  if (ablation === 'base_only' || !peers.length) return { intercept: 0, growth: 0, age: 0 };
  const useGrowth = ablation === 'growth_only' || ablation === 'both';
  const useAge = ablation === 'age_only' || ablation === 'both';
  const columns = [0, ...(useGrowth ? [1] : []), ...(useAge ? [2] : [])];
  const priors = [0, ADJUSTMENT_PRIOR_GROWTH, ADJUSTMENT_PRIOR_AGE];
  const dimension = columns.length;
  const matrix = Array.from({ length: dimension }, () => Array(dimension).fill(0));
  const rhs = Array(dimension).fill(0);
  for (const peer of peers) {
    const features = valueFeatures(peer, asOf);
    const x = [1, features.growth, features.ageFeature];
    const target = log10(peer.mcap_usd!) - log10(Math.max(1, basePredictor(peer)));
    for (let i = 0; i < dimension; i++) {
      rhs[i] += x[columns[i]] * target;
      for (let j = 0; j < dimension; j++) matrix[i][j] += x[columns[i]] * x[columns[j]];
    }
  }
  for (let i = 1; i < dimension; i++) {
    matrix[i][i] += ADJUSTMENT_LAMBDA;
    rhs[i] += ADJUSTMENT_LAMBDA * priors[columns[i]];
  }
  const solution = solveLinear(matrix, rhs);
  const coefficients = [0, 0, 0];
  columns.forEach((column, index) => { coefficients[column] = solution[index]; });
  return { intercept: coefficients[0], growth: coefficients[1], age: coefficients[2] };
}
function fitValueModel(protocols: Protocol[], peers: Protocol[], asOf: string, ablation: Ablation = 'both'): ValueFit {
  const usablePeers = peers.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const byCategory = new Map<string, Protocol[]>();
  for (const peer of usablePeers) {
    const key = categoryOf(peer);
    const group = byCategory.get(key);
    if (group) group.push(peer); else byCategory.set(key, [peer]);
  }
  const logs = usablePeers.map((p) => log10(p.mcap_usd! / p.tvl_usd));
  const globalMedianLog = median(logs), globalLowLog = quantile(logs, QUARTILE_LOW), globalHighLog = quantile(logs, QUARTILE_HIGH);
  const categories = new Map<string, CategoryValueFit>();
  for (const protocol of protocols) {
    const key = categoryOf(protocol);
    if (categories.has(key)) continue;
    const group = byCategory.get(key) ?? [];
    const multiples = group.map((p) => log10(p.mcap_usd! / p.tvl_usd));
    categories.set(key, {
      count: group.length,
      medianLog: multiples.length ? shrink(median(multiples), globalMedianLog, multiples.length, MULTIPLE_SHRINK_K) : globalMedianLog,
      lowLog: multiples.length ? shrink(quantile(multiples, QUARTILE_LOW), globalLowLog, multiples.length, MULTIPLE_SHRINK_K) : globalLowLog,
      highLog: multiples.length ? shrink(quantile(multiples, QUARTILE_HIGH), globalHighLog, multiples.length, MULTIPLE_SHRINK_K) : globalHighLog,
      residual: 0,
    });
  }
  const xs = usablePeers.map((p) => log10(p.tvl_usd)), ys = usablePeers.map((p) => log10(p.mcap_usd!));
  const xMean = xs.reduce((s, x) => s + x, 0) / (xs.length || 1), yMean = ys.reduce((s, y) => s + y, 0) / (ys.length || 1);
  const denom = xs.reduce((s, x) => s + (x - xMean) ** 2, 0);
  const sizeSlope = denom ? xs.reduce((s, x, i) => s + (x - xMean) * (ys[i] - yMean), 0) / denom : 1;
  const sizeIntercept = yMean - sizeSlope * xMean;
  for (const [name, group] of byCategory) {
    const residuals = group.map((p) => log10(p.mcap_usd!) - (sizeIntercept + sizeSlope * log10(p.tvl_usd)));
    categories.get(name)!.residual = shrink(median(residuals), 0, residuals.length, MULTIPLE_SHRINK_K);
  }
  const model: ValueFit = {
    peers: usablePeers, globalMedianLog, globalLowLog, globalHighLog, sizeIntercept, sizeSlope, categories,
    adjustment: { intercept: 0, growth: 0, age: 0 },
  };
  const baseOnly = (p: Protocol) => predictValue(p, asOf, model, 'base_only').base;
  model.adjustment = fitAdjustment(usablePeers, asOf, baseOnly, ablation);
  return model;
}
function predictValue(p: Protocol, asOf: string, model: ValueFit, variant: Ablation = 'both'): ValuePrediction {
  const category = model.categories.get(categoryOf(p));
  const tvl = Math.max(1, p.tvl_usd);
  const medianLog = category?.medianLog ?? model.globalMedianLog;
  const e1 = tvl * pow10(medianLog);
  const e2 = pow10(model.sizeIntercept + model.sizeSlope * log10(tvl) + (category?.residual ?? 0));
  const base = Math.sqrt(e1 * e2);
  const features = valueFeatures(p, asOf);
  const adjustment = variant === 'base_only' ? 0 : model.adjustment.intercept
    + (variant === 'age_only' ? 0 : model.adjustment.growth * features.growth)
    + (variant === 'growth_only' ? 0 : model.adjustment.age * features.ageFeature);
  const adjustmentFactor = clamp(pow10(adjustment), ADJUSTMENT_MIN_FACTOR, ADJUSTMENT_MAX_FACTOR);
  return {
    implied: Math.max(1, roundUsd(base * adjustmentFactor)), base, e1: roundUsd(e1), e2: roundUsd(e2), adjustmentFactor,
    categoryDispersion: clamp((category?.highLog ?? model.globalHighLog) - (category?.lowLog ?? model.globalLowLog), CONFORMAL_SCALE_MIN, CONFORMAL_SCALE_MAX),
    age: features.age, multiple: +pow10(medianLog).toFixed(3), peerCount: category?.count ?? 0,
    growthFeature: features.growth, ageFeature: features.ageFeature,
  };
}

// ------------------------------ leakage-audited launch odds
const ODDS_FEATURES = ['age_log', 'age_old_hinge', 'age_missing', 'size', 'growth', 'category_rate_minus_global', 'chain_rate_minus_global', 'chain_count_log', 'category_tvl_percentile_minus_half'] as const;
type OddsFeature = typeof ODDS_FEATURES[number];
interface RawOddsFeatures { [key: string]: number }
interface RateTables { global: number; categories: Map<string, { rate: number; n: number }>; chains: Map<string, { rate: number; n: number }> }
interface StandardizedLogit { intercept: number; coefficients: number[]; means: number[]; sds: number[]; names: string[] }
function makeRateTables(training: Protocol[]): RateTables {
  const global = training.length ? training.filter(isTokened).length / training.length : 0;
  const catCount = new Map<string, [number, number]>(), chainCount = new Map<string, [number, number]>();
  for (const p of training) {
    const label = isTokened(p) ? 1 : 0, cat = categoryOf(p);
    const cc = catCount.get(cat) ?? [0, 0]; cc[0] += label; cc[1]++; catCount.set(cat, cc);
    for (const chain of new Set(p.chains)) { const x = chainCount.get(chain) ?? [0, 0]; x[0] += label; x[1]++; chainCount.set(chain, x); }
  }
  const categories = new Map<string, { rate: number; n: number }>();
  for (const [name, [yes, n]] of catCount) categories.set(name, { rate: shrink(yes / n, global, n, ODDS_CATEGORY_K), n });
  const chains = new Map<string, { rate: number; n: number }>();
  for (const [name, [yes, n]] of chainCount) chains.set(name, { rate: shrink(yes / n, global, n, ODDS_CHAIN_K), n });
  return { global, categories, chains };
}
function categoryPercentiles(protocols: Protocol[]): Map<string, number> {
  const groups = new Map<string, Protocol[]>();
  for (const p of protocols) { const key = categoryOf(p), list = groups.get(key); if (list) list.push(p); else groups.set(key, [p]); }
  const output = new Map<string, number>();
  for (const group of groups.values()) {
    const sorted = [...group].sort((a, b) => a.tvl_usd - b.tvl_usd || a.slug.localeCompare(b.slug));
    let start = 0;
    while (start < sorted.length) {
      let end = start + 1;
      while (end < sorted.length && sorted[end].tvl_usd === sorted[start].tvl_usd) end++;
      const rank = ((start + end - 1) / 2) / sorted.length;
      for (let i = start; i < end; i++) output.set(sorted[i].slug, rank);
      start = end;
    }
  }
  return output;
}
function oddsFeatures(p: Protocol, asOf: string, rates: RateTables, percentiles: Map<string, number>, leakage: string[] = []): RawOddsFeatures {
  const age = ageDays(asOf, p.listed_at), years = age === null ? 1 : age / 365;
  const cat = rates.categories.get(categoryOf(p))?.rate ?? rates.global;
  const chainRates = [...new Set(p.chains)].map((chain) => rates.chains.get(chain)?.rate ?? rates.global);
  const chainRate = chainRates.length ? chainRates.reduce((a, b) => a + b, 0) / chainRates.length : rates.global;
  const growth = p.change_7d === null ? 0 : Math.tanh(clamp(p.change_7d, -40, 40) / 15);
  const raw: RawOddsFeatures = {
    age_log: Math.log1p(years), age_old_hinge: Math.max(0, years - 4), age_missing: age === null ? 1 : 0,
    size: log10(Math.max(p.tvl_usd, 1)) - 8, growth,
    category_rate_minus_global: cat - rates.global, chain_rate_minus_global: chainRate - rates.global,
    chain_count_log: Math.log1p(p.chains.length), category_tvl_percentile_minus_half: (percentiles.get(p.slug) ?? 0.5) - 0.5,
  };
  if (leakage.includes('mcap_positive')) raw.mcap_positive = p.mcap_usd !== null && p.mcap_usd > 0 ? 1 : 0;
  if (leakage.includes('symbol_present')) raw.symbol_present = p.symbol !== null ? 1 : 0;
  if (leakage.includes('gecko_present')) raw.gecko_present = p.gecko_id !== null ? 1 : 0;
  return raw;
}
function stableSigmoid(x: number): number {
  if (x >= 0) return 1 / (1 + Math.exp(-Math.min(x, 35)));
  const e = Math.exp(Math.max(x, -35)); return e / (1 + e);
}
function fitLogistic(rows: RawOddsFeatures[], labels: number[], names: string[]): StandardizedLogit {
  const n = rows.length, d = names.length;
  const means = names.map((name) => rows.reduce((s, row) => s + (row[name] ?? 0), 0) / n);
  const sds = names.map((name, j) => Math.sqrt(rows.reduce((s, row) => s + ((row[name] ?? 0) - means[j]) ** 2, 0) / n) || 1);
  const matrix = rows.map((row) => [1, ...names.map((name, j) => ((row[name] ?? 0) - means[j]) / sds[j])]);
  const positiveRate = clamp(labels.reduce((a, b) => a + b, 0) / labels.length, 1e-5, 1 - 1e-5);
  let beta = [Math.log(positiveRate / (1 - positiveRate)), ...Array(d).fill(0)];
  for (let iteration = 0; iteration < ODDS_IRLS_ITERATIONS; iteration++) {
    const hessian = Array.from({ length: d + 1 }, () => Array(d + 1).fill(0));
    const gradient = Array(d + 1).fill(0);
    for (let i = 0; i < n; i++) {
      const z = matrix[i].reduce((s, x, j) => s + x * beta[j], 0);
      const probability = stableSigmoid(z), weight = Math.max(1e-8, probability * (1 - probability));
      const residual = labels[i] - probability;
      for (let j = 0; j <= d; j++) {
        gradient[j] += matrix[i][j] * residual;
        for (let k = 0; k <= d; k++) hessian[j][k] += matrix[i][j] * matrix[i][k] * weight;
      }
    }
    for (let j = 1; j <= d; j++) { hessian[j][j] += ODDS_LAMBDA; gradient[j] -= ODDS_LAMBDA * beta[j]; }
    const delta = solveLinear(hessian, gradient);
    let largest = 0;
    for (let j = 0; j <= d; j++) { beta[j] += delta[j]; largest = Math.max(largest, Math.abs(delta[j])); }
    if (largest < ODDS_IRLS_TOLERANCE) break;
  }
  return { intercept: beta[0], coefficients: beta.slice(1), means, sds, names };
}
function logitPrediction(fit: StandardizedLogit, raw: RawOddsFeatures): number {
  let z = fit.intercept;
  fit.names.forEach((name, i) => { z += fit.coefficients[i] * ((raw[name] ?? 0) - fit.means[i]) / fit.sds[i]; });
  return stableSigmoid(z);
}
function auc(scores: number[], labels: number[]): number {
  const positives = labels.filter((x) => x === 1).length, negatives = labels.length - positives;
  if (!positives || !negatives) return 0.5;
  const sorted = scores.map((score, i) => ({ score, label: labels[i] })).sort((a, b) => a.score - b.score);
  let rankSum = 0;
  for (let start = 0; start < sorted.length;) {
    let end = start + 1; while (end < sorted.length && sorted[end].score === sorted[start].score) end++;
    const averageRank = (start + 1 + end) / 2;
    for (let i = start; i < end; i++) if (sorted[i].label) rankSum += averageRank;
    start = end;
  }
  return (rankSum - positives * (positives + 1) / 2) / (positives * negatives);
}
function calibrationError(scores: number[], labels: number[]): number {
  const sorted = scores.map((score, i) => ({ score, label: labels[i] })).sort((a, b) => a.score - b.score);
  let error = 0;
  for (let bin = 0; bin < 10; bin++) {
    const from = Math.floor(bin * sorted.length / 10), to = Math.floor((bin + 1) * sorted.length / 10);
    if (to <= from) continue;
    const group = sorted.slice(from, to);
    const predicted = group.reduce((s, x) => s + x.score, 0) / group.length;
    const observed = group.reduce((s, x) => s + x.label, 0) / group.length;
    error += group.length / sorted.length * Math.abs(predicted - observed);
  }
  return error;
}
function crossValidateOdds(protocols: Protocol[], asOf: string, leakage: string[] = []) {
  const percentiles = categoryPercentiles(protocols);
  const labels = protocols.map((p) => isTokened(p) ? 1 : 0);
  const orderByLabel = [0, 1].map((label) => protocols.map((p, i) => ({ p, i }))
    .filter((x) => labels[x.i] === label).sort((a, b) => stableHash(a.p.slug) - stableHash(b.p.slug) || a.p.slug.localeCompare(b.p.slug)));
  const fold = Array(protocols.length).fill(-1);
  for (const group of orderByLabel) group.forEach((item, i) => { fold[item.i] = i % ODDS_FOLDS; });
  const predictions = Array(protocols.length).fill(0);
  for (let f = 0; f < ODDS_FOLDS; f++) {
    const trainIds = protocols.map((_, i) => i).filter((i) => fold[i] !== f);
    const validIds = protocols.map((_, i) => i).filter((i) => fold[i] === f);
    const train = trainIds.map((i) => protocols[i]);
    const rates = makeRateTables(train);
    const names = [...ODDS_FEATURES, ...leakage];
    const trainRows = train.map((p) => oddsFeatures(p, asOf, rates, percentiles, leakage));
    const fit = fitLogistic(trainRows, train.map((p) => isTokened(p) ? 1 : 0), names);
    for (const i of validIds) predictions[i] = logitPrediction(fit, oddsFeatures(protocols[i], asOf, rates, percentiles, leakage));
  }
  const observed = labels.reduce((a, b) => a + b, 0) / labels.length;
  return {
    auc: auc(predictions, labels), brier: predictions.reduce((s, p, i) => s + (p - labels[i]) ** 2, 0) / labels.length,
    mean_prediction: predictions.reduce((a, b) => a + b, 0) / predictions.length,
    observed_rate: observed, calibration_error_10bin: calibrationError(predictions, labels), predictions,
  };
}
function isotonic(values: number[], weights: number[]): number[] {
  const blocks: Array<{ start: number; end: number; weight: number; sum: number }> = [];
  values.forEach((value, i) => {
    blocks.push({ start: i, end: i, weight: weights[i], sum: value * weights[i] });
    while (blocks.length > 1) {
      const b = blocks[blocks.length - 1], a = blocks[blocks.length - 2];
      if (a.sum / a.weight <= b.sum / b.weight) break;
      blocks.splice(blocks.length - 2, 2, { start: a.start, end: b.end, weight: a.weight + b.weight, sum: a.sum + b.sum });
    }
  });
  const output = Array(values.length).fill(0);
  for (const block of blocks) for (let i = block.start; i <= block.end; i++) output[i] = block.sum / block.weight;
  return output;
}
function buildHazard(protocols: Protocol[], board: Protocol[], asOf: string) {
  const known = board.map((p) => ageDays(asOf, p.listed_at)).filter((x): x is number => x !== null).sort((a, b) => a - b);
  const knownMedian = known.length ? median(known) / 365 : 1;
  const groups = HAZARD_CENTERS.map(() => ({ token: 0, count: 0 }));
  for (const p of protocols) {
    const age = ageDays(asOf, p.listed_at);
    if (age === null) continue;
    const years = age / 365;
    const bin = HAZARD_BINS.findIndex((edge, i) => i < HAZARD_BINS.length - 1 && years >= edge && years < HAZARD_BINS[i + 1]);
    if (bin >= 0) { groups[bin].count++; if (isTokened(p)) groups[bin].token++; }
  }
  const raw = groups.map((g) => g.count ? g.token / g.count : 0);
  const smooth = isotonic(raw, groups.map((g) => g.count || 1));
  function cumulative(years: number): number {
    if (years <= 0) return 0;
    const xs = [0, ...HAZARD_CENTERS], ys = [0, ...smooth];
    if (years >= xs[xs.length - 1]) return ys[ys.length - 1];
    const i = xs.findIndex((x, j) => j < xs.length - 1 && years >= x && years <= xs[j + 1]);
    if (i < 0) return 0;
    const f = (years - xs[i]) / (xs[i + 1] - xs[i]);
    return ys[i] + f * (ys[i + 1] - ys[i]);
  }
  const hazard = (years: number) => clamp((cumulative(years + 1) - cumulative(years)) / Math.max(1e-9, 1 - cumulative(years)), 0.02, 0.45);
  return { boardKnownAgeMedianYears: knownMedian, rawRates: raw, isotonicRates: smooth, counts: groups.map((g) => g.count), hazard, cumulative };
}
function bisectionShift(probabilities: number[], target: number): number {
  let lo = -30, hi = 30;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const mean = probabilities.reduce((s, p) => s + stableSigmoid(logit(p) + mid), 0) / probabilities.length;
    if (mean < target) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
function logit(p: number): number { const q = clamp(p, 1e-12, 1 - 1e-12); return Math.log(q / (1 - q)); }
function fullOddsFit(protocols: Protocol[], asOf: string) {
  const rates = makeRateTables(protocols), percentiles = categoryPercentiles(protocols);
  const fit = fitLogistic(protocols.map((p) => oddsFeatures(p, asOf, rates, percentiles)), protocols.map((p) => isTokened(p) ? 1 : 0), [...ODDS_FEATURES]);
  return { rates, percentiles, fit };
}
function oddsLogitFor(p: Protocol, asOf: string, fitted: ReturnType<typeof fullOddsFit>): { raw: RawOddsFeatures; z: number; parts: Record<string, number> } {
  const raw = oddsFeatures(p, asOf, fitted.rates, fitted.percentiles);
  const contribution = (name: string) => fitted.fit.coefficients[fitted.fit.names.indexOf(name)] * ((raw[name] - fitted.fit.means[fitted.fit.names.indexOf(name)]) / fitted.fit.sds[fitted.fit.names.indexOf(name)]);
  const parts = {
    age_profile: contribution('age_log') + contribution('age_old_hinge') + contribution('age_missing'),
    tvl_scale: contribution('size'), recent_growth: contribution('growth'),
    category_history: contribution('category_rate_minus_global'),
    chain_ecosystem: contribution('chain_rate_minus_global'), chain_reach: contribution('chain_count_log'),
    relative_size: contribution('category_tvl_percentile_minus_half'),
  };
  return { raw, z: fitted.fit.intercept + Object.values(parts).reduce((a, b) => a + b, 0), parts };
}

// ------------------------------ farm actions, gas, and economics
function gasTier(chain: string): [number, number] {
  if (chain === 'Ethereum') return [4, 18];
  if (chain === 'Solana') return [0.005, 0.03];
  if (['Base', 'Arbitrum', 'Optimism', 'Polygon', 'Avalanche', 'Binance', 'World Chain', 'Ink', 'Unichain', 'Linea', 'Scroll', 'Mantle', 'zkSync Era'].includes(chain)) return [0.02, 0.4];
  if (['Hyperliquid L1', 'Monad', 'Plasma', 'Berachain', 'Sonic', 'Flare', 'Provenance'].includes(chain)) return [0.02, 0.5];
  if (chain === 'Tron') return [0.5, 2.5];
  if (chain === 'Bitcoin') return [1, 8];
  if (['Stellar', 'Algorand'].includes(chain)) return [0.001, 0.01];
  if (['Sui', 'Aptos'].includes(chain)) return [0.01, 0.1];
  return [0.05, 1];
}
function cadenceWeeks(age: number | null): number { return age === null || age < 180 ? 8 : age < 540 ? 6 : 4; }
function farmAction(p: Protocol, chain: string): string {
  const article = /^[aeiou]/i.test(p.name.trim()) ? 'an' : 'a';
  const category = (p.category ?? '').toLowerCase(), name = p.name;
  if (/risk curator|onchain capital allocator|capital allocator/.test(category)) return `deposit up to $5,000 into ${article} ${name} curated vault on ${chain}; check eligibility and vault risk limits first`;
  if (/lending|lend|cdp|collateral|uncollateralized/.test(category)) return `supply up to $5,000 of an accepted stable asset to ${name} on ${chain}, or the protocol minimum if higher`;
  if (/dex|yield|aggregator|liquidity manager|leveraged farming|farm/.test(category)) return `provide up to $5,000 of balanced assets to ${article} ${name} pool or vault on ${chain}; review impermanent-loss risk`;
  if (/rwa/.test(category)) return `check KYC, jurisdiction, and minimums, then subscribe up to $5,000 to an eligible ${name} asset on ${chain}`;
  if (/derivative|basis|interest rate/.test(category)) return `post a small portion of the $5,000 budget as ${name} collateral on ${chain}; hedge carefully and set a liquidation limit`;
  if (/prediction/.test(category)) return `place several small, diversified ${name} positions on ${chain}; read the market resolution rules before funding`;
  if (/insurance/.test(category)) return `review cover terms and exclusions, then quote a small ${name} policy on ${chain} within the $5,000 budget`;
  if (/payment|crypto card/.test(category)) return `make a small real payment through ${name} on ${chain}; check card fees and funding terms before using it`;
  if (/otc marketplace/.test(category)) return `review counterparty and settlement terms, then complete one small eligible ${name} marketplace action`;
  if (/governance incentives/.test(category)) return `delegate or vote through ${name} on ${chain} and document the proposal and transaction`;
  if (/cedefi/.test(category)) return `check custody and account eligibility, then make a small ${name} deposit on ${chain} within your $5,000 budget`;
  if (/cross chain bridge/.test(category)) return `transfer a small supported asset through ${name} to ${chain}; verify route, limits, and destination before signing`;
  if (/bridge/.test(category)) return `use ${name} for one small supported cross-chain transfer and verify the destination balance`;
  if (/index/.test(category)) return `buy a small amount of a diversified ${name} index product on ${chain} after reviewing its constituents and fees`;
  if (/privacy/.test(category)) return `make one small privacy-preserving transfer through ${name} on ${chain} and verify the receipt`;
  if (/stablecoin wrapper|dual-token stablecoin|anchor btc|decentralized btc/.test(category)) return `mint or use a small ${name} position on ${chain}; review redemption, peg, custody, and bridge risks first`;
  if (/restak|staking pool|staking/.test(category)) return `stake a small supported asset through ${name} on ${chain}; check lockup and unstaking terms`;
  if (/chain|ecosystem/.test(category)) return `use a supported ${name} dApp on ${chain} with a small real transaction and save its receipt`;
  return `make one supported ${name} deposit or transaction on ${chain} using a small amount, and save the receipt`;
}
function farmSteps(p: Protocol, age: number | null): string[] {
  const primary = p.chains[0] ?? 'primary chain', second = p.chains[1], weeks = cadenceWeeks(age);
  const [gasLow, gasHigh] = gasTier(primary), gas = `$${gasLow}–$${gasHigh}`;
  const secondaryRange = second ? gasTier(second) : null;
  const secondaryGas = secondaryRange ? `$${secondaryRange[0]}–$${secondaryRange[1]}` : gas;
  const hash = stableHash(p.slug, 0x19b4);
  const variation = (slot: number, options: string[]) => options[(hash + slot * 17) % options.length];
  const coreAction = farmAction(p, primary);
  const opening = variation(0, [
    `create a dedicated wallet and store its recovery phrase offline; confirm ${primary} is the selected network.`,
    `prepare a separate wallet for this activity, protect its recovery phrase, and verify ${primary}.`,
    `set up a clean wallet for ${primary} and check the network before sending funds.`,
  ]);
  const secondAction = second
    ? variation(2, [`use a supported ${second} app action with a small amount and compare its receipt.`, `check whether ${p.name} supports a real action on ${second}; if so, make one small test and record it.`, `repeat one eligible low-cost action on ${second} only if the protocol officially supports that deployment.`])
    : variation(2, [`review ${p.name}'s governance forum and published rewards page for current eligibility rules.`, `check ${p.name}'s official announcements and points page; do not act on an unverified campaign.`, `save the protocol's official campaign or governance page and verify any stated activity requirements.`]);
  const steps = [
    `${opening} Cost: ${gas} estimated gas. Time: 10–20 minutes.`,
    `fund the dedicated wallet on ${primary} with only the amount you intend to use; bridge only if the protocol's official route requires it. Cost: ${gas} plus any disclosed bridge fee. Time: 10–40 minutes.`,
    `${coreAction}. Cost: up to $5,000 capital at risk plus ${gas} gas; use less if that meets eligibility. Time: 15–30 minutes.`,
    `${secondAction} If a token launches, this activity is positioning only and no reward is assured. Cost: ${secondaryGas} gas${second ? ` on ${second}` : ''}. Time: 10–25 minutes.`,
    `${variation(3, [`for ${weeks} weeks, check the position weekly and transact only for a useful protocol action.`, `keep a ${weeks}-week review cadence: inspect balances weekly and avoid unnecessary transactions.`, `over ${weeks} weeks, make one weekly review and follow any official eligibility terms.`])} Cost: ${gas} only if a transaction is made. Time: 10 minutes each week.`,
    `${variation(4, ['monitor TVL, fees, and protocol-specific risks; exit if TVL drops 30% from entry or your own limit is reached.', 'track TVL and fee changes; reduce exposure if TVL falls 30% from entry or a risk limit is triggered.', 'review contract, custody, and asset risk weekly; use a 30% TVL decline as an exit review trigger.'])} Keep activity through a likely snapshot and do not withdraw before an announcement; verify claims independently. Cost: ${gas} to exit. Time: 10–20 minutes.`,
  ];
  return steps.map((step) => step.charAt(0).toUpperCase() + step.slice(1));
}
function farmEconomics(p: Protocol, implied: number, odds: number, age: number | null) {
  const weeks = cadenceWeeks(age), [lo, hi] = gasTier(p.chains[0] ?? 'primary chain');
  const hours = round2(FARM_SETUP_EXIT_HOURS + weeks * FARM_HOURS_PER_WEEK);
  const gas = round2((FARM_FIXED_TRANSACTIONS + FARM_TRANSACTIONS_PER_HALF_WEEK * Math.floor(weeks / 2)) * (lo + hi) / 2);
  const poolShare = Math.min(FARM_POOL_SHARE_CAP, FARM_REFERENCE_CAPITAL / Math.max(p.tvl_usd, FARM_TVL_FLOOR));
  const gross = implied * odds * FARM_AIRDROP_FRACTION * poolShare;
  const net = gross - gas;
  return { weeks, hours, gas, poolShare, gross, net: roundUsd(net), hourly: round2(net / hours) };
}

// ------------------------------ production board and bundled payload
function rankable(p: Protocol): boolean {
  return !isTokened(p) && !EXCLUDED_CATEGORIES.has(p.category ?? '')
    && !/\b(?:wrapped|staked|staking)\b/i.test(p.name)
    && !/\s(?:v\d+(?:\.\d+)?|\d+\.\d+)$/i.test(p.name)
    && !/^(?:Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/i.test(p.name);
}
function selectBoard(snapshot: Snapshot): Protocol[] {
  const selected = new Map<string, Protocol>();
  snapshot.protocols.filter(rankable).forEach((p) => selected.set(p.slug, p));
  for (const slug of snapshot.watchlist) { const p = snapshot.protocols.find((x) => x.slug === slug); if (p) selected.set(slug, p); }
  return [...selected.values()];
}
function makeConformalRecords(snapshot: Snapshot, peers: Protocol[]) {
  return peers.map((held) => {
    const trainPeers = peers.filter((p) => p.slug !== held.slug);
    const trainProtocols = snapshot.protocols.filter((p) => p.slug !== held.slug);
    const model = fitValueModel(trainProtocols, trainPeers, snapshot.as_of, 'both');
    const prediction = predictValue(held, snapshot.as_of, model);
    const variants = {} as Record<Ablation, number>;
    for (const variant of ['base_only', 'growth_only', 'age_only', 'both'] as Ablation[]) {
      const adjustment = fitAdjustment(
        trainPeers,
        snapshot.as_of,
        (peer) => predictValue(peer, snapshot.as_of, model, 'base_only').base,
        variant,
      );
      variants[variant] = predictValue(held, snapshot.as_of, { ...model, adjustment }, variant).implied;
    }
    return {
      protocol: held, model, prediction, variants,
      residual: log10(held.mcap_usd! / prediction.implied),
      normalized: log10(held.mcap_usd! / prediction.implied) / prediction.categoryDispersion,
    };
  });
}
function conformalBounds(implied: number, scale: number, qLow: number, qHigh: number) {
  const low = Math.max(1, roundUsd(implied * pow10(qLow * scale)));
  const high = Math.max(low, roundUsd(implied * pow10(qHigh * scale)));
  return { low: Math.min(low, implied), high: Math.max(high, implied) };
}
function rankBootstrap(snapshot: Snapshot, peers: Protocol[], board: Protocol[]): Map<string, { low: number; median: number; high: number }> {
  const rng = mulberry32(BOOTSTRAP_SEED), values = new Map(board.map((p) => [p.slug, [] as number[]]));
  for (let b = 0; b < BOOTSTRAP_RUNS; b++) {
    const sample = Array.from({ length: peers.length }, () => peers[Math.floor(rng() * peers.length)]);
    const model = fitValueModel(snapshot.protocols, sample, snapshot.as_of, 'both');
    const ranking = board.map((p) => ({ slug: p.slug, value: predictValue(p, snapshot.as_of, model).implied }))
      .sort((a, b) => b.value - a.value || a.slug.localeCompare(b.slug));
    ranking.forEach((row, i) => values.get(row.slug)!.push(i + 1));
  }
  const result = new Map<string, { low: number; median: number; high: number }>();
  for (const [slug, ranks] of values) result.set(slug, {
    low: clamp(Math.floor(quantile(ranks, BOOTSTRAP_LOW)), 1, board.length),
    median: clamp(Math.round(quantile(ranks, 0.5)), 1, board.length),
    high: clamp(Math.ceil(quantile(ranks, BOOTSTRAP_HIGH)), 1, board.length),
  });
  return result;
}

export function buildRadar(snapshot: Snapshot) {
  const peers = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const boardProtocols = selectBoard(snapshot);
  const productionValueFit = fitValueModel(snapshot.protocols, peers, snapshot.as_of, 'both');
  const loo = makeConformalRecords(snapshot, peers);
  const normalized = loo.map((x) => x.normalized).sort((a, b) => a - b), n = normalized.length;
  const qLowRank = clamp(Math.floor((n + 1) * 0.10), 1, n), qHighRank = clamp(Math.ceil((n + 1) * 0.90), 1, n);
  const qLow = normalized[qLowRank - 1], qHigh = normalized[qHighRank - 1];
  const conformalCoverage = loo.filter((x) => x.normalized >= qLow && x.normalized <= qHigh).length / n;
  const predictionRecords = loo.map((x) => x.prediction.implied), actuals = loo.map((x) => x.protocol.mcap_usd!);
  const errors = predictionRecords.map((p, i) => Math.abs(log10(p / actuals[i])));
  const ratios = predictionRecords.map((p, i) => p / actuals[i]);
  const withinShare = ratios.filter((r) => r >= 0.5 && r <= 2).length / n;
  const medianError = median(errors);
  const naive = loo.map((x) => x.protocol.tvl_usd * pow10(x.model.globalMedianLog));
  const naiveErrors = naive.map((p, i) => Math.abs(log10(p / actuals[i])));
  const naiveRatios = naive.map((p, i) => p / actuals[i]);
  const naiveError = median(naiveErrors), naiveWithin = naiveRatios.filter((r) => r >= 0.5 && r <= 2).length / n;
  const ablation = {} as Record<Ablation, { median_abs_log10_error: number; within_2x_share: number }>;
  for (const variant of ['base_only', 'growth_only', 'age_only', 'both'] as Ablation[]) {
    const values = loo.map((record) => record.variants[variant]);
    const e = values.map((p, i) => Math.abs(log10(p / actuals[i]))), r = values.map((p, i) => p / actuals[i]);
    ablation[variant] = { median_abs_log10_error: round3(median(e)), within_2x_share: round4(r.filter((x) => x >= 0.5 && x <= 2).length / n) };
  }
  const placeboRng = mulberry32(PLACEBO_SEED);
  let placeboBetter = 0; const placeboScores: number[] = [];
  for (let run = 0; run < PLACEBO_RUNS; run++) {
    const shuffled = [...actuals];
    for (let i = shuffled.length - 1; i > 0; i--) { const j = Math.floor(placeboRng() * (i + 1)); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    const score = median(predictionRecords.map((p, i) => Math.abs(log10(p / shuffled[i]))));
    placeboScores.push(score); if (score <= medianError) placeboBetter++;
  }
  const ranks = rankBootstrap(snapshot, peers, boardProtocols);
  const valuePredictions = boardProtocols.map((p) => ({ protocol: p, prediction: predictValue(p, snapshot.as_of, productionValueFit) }));
  const boardScales = valuePredictions.map((x) => x.prediction.categoryDispersion);
  const valueValidation = {
    loo_n: n, median_abs_log10_error: round3(medianError), typical_miss_x: round2(pow10(medianError)), median_ratio: round3(median(ratios)),
    within_2x_share: round4(withinShare), range_coverage: round4(conformalCoverage), conformal_target_coverage: CONFORMAL_TARGET,
    conformal_q_low: round4(qLow), conformal_q_high: round4(qHigh),
    conformal_median_width_x: round2(median(boardScales.map((s) => pow10((qHigh - qLow) * s)))),
    naive_median_abs_log10_error: round3(naiveError), naive_within_2x_share: round4(naiveWithin), naive_median_ratio: round3(median(naiveRatios)),
    error_lift_share: round4((naiveError - medianError) / naiveError), within_2x_lift_pp: round2((withinShare - naiveWithin) * 100),
    placebo_runs: PLACEBO_RUNS, placebo_median_abs_log10_error: round3(median(placeboScores)), placebo_p_value: round4((placeboBetter + 1) / (PLACEBO_RUNS + 1)),
    ablation,
  };

  const oddsCv = crossValidateOdds(snapshot.protocols, snapshot.as_of);
  const leakage = {
    pre_token_auc: round3(oddsCv.auc), pre_token_brier: round4(oddsCv.brier), mean_prediction: round4(oddsCv.mean_prediction),
    observed_rate: round4(oddsCv.observed_rate), calibration_error_10bin: round4(oddsCv.calibration_error_10bin),
  } as Record<string, unknown>;
  for (const [key, feature] of [['with_mcap_positive', 'mcap_positive'], ['with_symbol', 'symbol_present'], ['with_gecko', 'gecko_present']]) {
    const result = crossValidateOdds(snapshot.protocols, snapshot.as_of, [feature]);
    leakage[`${key}_auc`] = round3(result.auc); leakage[`${key}_brier`] = round4(result.brier);
  }
  const hazardModel = buildHazard(snapshot.protocols, boardProtocols, snapshot.as_of);
  const fullOdds = fullOddsFit(snapshot.protocols, snapshot.as_of);
  const boardOddsRaw = boardProtocols.map((p) => oddsLogitFor(p, snapshot.as_of, fullOdds));
  const hazardValues = boardProtocols.map((p) => {
    const age = ageDays(snapshot.as_of, p.listed_at);
    return hazardModel.hazard(age === null ? hazardModel.boardKnownAgeMedianYears : age / 365);
  });
  const hazardMean = hazardValues.reduce((a, b) => a + b, 0) / hazardValues.length;
  const oddsShift = bisectionShift(boardOddsRaw.map((x) => stableSigmoid(x.z)), hazardMean);
  const oddsDistribution = boardOddsRaw.map((x) => stableSigmoid(x.z + oddsShift));
  const categoryGroups = new Map<string, Protocol[]>();
  for (const protocol of snapshot.protocols) { const name = categoryOf(protocol), group = categoryGroups.get(name); if (group) group.push(protocol); else categoryGroups.set(name, [protocol]); }
  const categoryOutput = [...fullOdds.rates.categories].sort((a, b) => a[0].localeCompare(b[0])).map(([name, rate]) => {
    const group = categoryGroups.get(name) ?? [];
    return { name, peers: productionValueFit.categories.get(name)?.count ?? 0, median_multiple: +pow10(productionValueFit.categories.get(name)?.medianLog ?? productionValueFit.globalMedianLog).toFixed(3),
      q1_multiple: +pow10(productionValueFit.categories.get(name)?.lowLog ?? productionValueFit.globalLowLog).toFixed(3),
      q3_multiple: +pow10(productionValueFit.categories.get(name)?.highLog ?? productionValueFit.globalHighLog).toFixed(3),
      tokened: group.filter(isTokened).length, pre_token: group.filter((p) => !isTokened(p)).length, token_rate: round4(rate.rate) };
  });
  const live = [...peers].sort((a, b) => b.mcap_usd! - a.mcap_usd! || a.slug.localeCompare(b.slug)).slice(0, 24)
    .map((p) => ({ name: p.name, category: p.category, tvl: p.tvl_usd, mcap: p.mcap_usd, multiple: +((p.mcap_usd! / p.tvl_usd).toFixed(3)) }));
  const rowBySlug = new Map<string, typeof valuePredictions[number]>();
  for (const item of valuePredictions) rowBySlug.set(item.protocol.slug, item);
  const rows = boardProtocols.map((protocol, index) => {
    const prediction = rowBySlug.get(protocol.slug)!.prediction;
    const odds = boardOddsRaw[index], launchOdds = round4(oddsDistribution[index]);
    const interval = conformalBounds(prediction.implied, prediction.categoryDispersion, qLow, qHigh);
    const economics = farmEconomics(protocol, prediction.implied, launchOdds, prediction.age);
    return {
      slug: protocol.slug, name: protocol.name, rank: 0, implied_value_usd: prediction.implied,
      farm_steps: farmSteps(protocol, prediction.age), category: protocol.category, chains: protocol.chains,
      tvl_usd: protocol.tvl_usd, change_7d: protocol.change_7d, age_days: prediction.age,
      multiple_used: prediction.multiple, value_low_usd: interval.low, value_high_usd: interval.high,
      watchlist: snapshot.watchlist.includes(protocol.slug), peer_count: prediction.peerCount,
      base_value_usd: roundUsd(prediction.base), e1_usd: prediction.e1, e2_usd: prediction.e2,
      growth_factor: round4(prediction.growthFeature), age_factor: round4(prediction.ageFeature), adjustment_factor: round4(prediction.adjustmentFactor),
      rank_low: 1, rank_median: 1, rank_high: 1,
      launch_odds: launchOdds, expected_value_usd: Math.max(1, roundUsd(prediction.implied * launchOdds)),
      odds_parts: Object.fromEntries(Object.entries(odds.parts).map(([key, value]) => [key, round4(value)])),
      farm_capital_usd: FARM_REFERENCE_CAPITAL, farm_airdrop_pct: FARM_AIRDROP_FRACTION,
      farm_pool_share: economics.poolShare, farm_gross_ev_usd: economics.gross,
      farm_hours: economics.hours, farm_gas_usd: economics.gas, farm_ev_usd: economics.net, farm_usd_per_hour: economics.hourly,
    };
  }).sort((a, b) => b.implied_value_usd - a.implied_value_usd || b.tvl_usd - a.tvl_usd || a.slug.localeCompare(b.slug));
  rows.forEach((row, index) => {
    row.rank = index + 1;
    const rank = ranks.get(row.slug)!;
    row.rank_low = rank.low; row.rank_median = rank.median; row.rank_high = rank.high;
  });

  const validation = {
    ...valueValidation,
    range_coverage: round4(loo.filter((record) => {
      const interval = conformalBounds(record.prediction.implied, record.prediction.categoryDispersion, qLow, qHigh);
      return record.protocol.mcap_usd! >= interval.low && record.protocol.mcap_usd! <= interval.high;
    }).length / n),
    conformal_empirical_cross_coverage: round4(conformalCoverage),
    odds_oof_auc: round3(oddsCv.auc), odds_oof_brier: round4(oddsCv.brier),
    odds_oof_mean_prediction: round4(oddsCv.mean_prediction), odds_oof_observed_rate: round4(oddsCv.observed_rate),
    odds_oof_calibration_error: round4(oddsCv.calibration_error_10bin),
    leakage,
  };
    const data = {
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    stats: {
      protocols: snapshot.protocols.length, pre_token: snapshot.protocols.filter((p) => !isTokened(p)).length,
      watchlist: snapshot.watchlist.length, board_rows: rows.length, peers: peers.length,
      global_median_multiple: +pow10(productionValueFit.globalMedianLog).toFixed(3),
      odds_mean: round4(oddsDistribution.reduce((a, b) => a + b, 0) / oddsDistribution.length),
    },
    model: {
      value_adjustment: {
        intercept: productionValueFit.adjustment.intercept, growth_slope: productionValueFit.adjustment.growth, age_slope: productionValueFit.adjustment.age,
        growth_prior: ADJUSTMENT_PRIOR_GROWTH, age_prior: ADJUSTMENT_PRIOR_AGE, ridge_lambda: ADJUSTMENT_LAMBDA,
        feature_definitions: { growth: 'tanh(clamp(change_7d,-40,40)/15), missing=0', age: '(1-exp(-age_days/540))-0.5, missing=0' },
        factor_bounds: [ADJUSTMENT_MIN_FACTOR, ADJUSTMENT_MAX_FACTOR],
      },
      conformal: { method: 'LOO residual cross-conformal; finite sample 10th/90th normalized residual ranks', target_coverage: CONFORMAL_TARGET, q_low: round4(qLow), q_high: round4(qHigh), scale_clamp: [CONFORMAL_SCALE_MIN, CONFORMAL_SCALE_MAX], median_width_factor_board: validation.conformal_median_width_x },
      size_curve: { a: productionValueFit.sizeIntercept, b: productionValueFit.sizeSlope, blend: 'geometric mean of category multiple estimate and size curve estimate' },
      odds: {
        feature_names: [...ODDS_FEATURES], coefficients: Object.fromEntries(fullOdds.fit.names.map((name, i) => [name, fullOdds.fit.coefficients[i]])),
        intercept: fullOdds.fit.intercept, means: Object.fromEntries(fullOdds.fit.names.map((name, i) => [name, fullOdds.fit.means[i]])),
        sds: Object.fromEntries(fullOdds.fit.names.map((name, i) => [name, fullOdds.fit.sds[i]])), ridge_lambda: ODDS_LAMBDA,
        fold_method: `stratified ${ODDS_FOLDS}-fold CV; labels ordered by stable slug hash then assigned round-robin`,
        excluded_leaky_fields: ['mcap_usd', 'symbol', 'gecko_id'], hazard_intercept_shift: oddsShift,
        category_rate_shrink_k: ODDS_CATEGORY_K, chain_rate_shrink_k: ODDS_CHAIN_K,
        hazard_anchor: {
          age_bin_edges_years: HAZARD_BINS.map((x) => Number.isFinite(x) ? x : 'inf'), centers_years: HAZARD_CENTERS,
          token_prevalence: hazardModel.rawRates.map(round4), isotonic_prevalence: hazardModel.isotonicRates.map(round4),
          bin_counts: hazardModel.counts, board_known_age_median_years: round3(hazardModel.boardKnownAgeMedianYears),
          board_hazard_mean: round4(hazardMean), board_hazard_median: round4(median(hazardValues)),
          method: 'cross-sectional token prevalence, weighted PAVA, piecewise-linear cumulative prevalence converted to one-year hazard; not observed launch timing',
        },
      },
      bootstrap: { runs: BOOTSTRAP_RUNS, seed: BOOTSTRAP_SEED, rank_percentiles: [BOOTSTRAP_LOW, BOOTSTRAP_HIGH], method: 'peer bootstrap with replacement; refit base and adjustment per draw' },
      naive_baseline: 'held-out TVL multiplied by training-peer global median market-cap/TVL multiple',
      placebo: { runs: PLACEBO_RUNS, seed: PLACEBO_SEED, method: 'fixed LOO predictions versus shuffled actual market caps; lower-tail add-one p-value' },
      farm: {
        reference_capital_usd: FARM_REFERENCE_CAPITAL, airdrop_pool_fraction: FARM_AIRDROP_FRACTION, pool_share_cap: FARM_POOL_SHARE_CAP,
        tvl_floor_usd: FARM_TVL_FLOOR, setup_exit_hours: FARM_SETUP_EXIT_HOURS, hours_per_week: FARM_HOURS_PER_WEEK,
        fixed_transactions: FARM_FIXED_TRANSACTIONS, transactions_per_two_weeks: 1,
        hours_formula: '1.6 + weeks * 10/60', gas_transactions_formula: '8 + floor(weeks/2)',
      },
    },
    categories: categoryOutput, validation, rows, live,
  };
  return { board: rows, data };
}

export function parseSnapshot(text: string): Snapshot {
  const value = JSON.parse(text);
  if (!value || !Array.isArray(value.protocols) || !Array.isArray(value.watchlist) || typeof value.as_of !== 'string') {
    throw new Error('Invalid snapshot: expected as_of, protocols, and watchlist.');
  }
  return value as Snapshot;
}
