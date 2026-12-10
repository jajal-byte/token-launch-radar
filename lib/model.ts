/** DefiLlama fields admitted into the model. All scored facts come from this sealed snapshot. */
export interface Protocol {
  slug: string; name: string; category: string | null; chains: string[]; tvl_usd: number;
  change_7d: number | null; mcap_usd: number | null; listed_at: string | null;
  gecko_id: string | null; symbol: string | null;
}
export interface Snapshot {
  as_of: string; source: string; floor_usd: number; protocols: Protocol[]; watchlist: string[];
}

// Category rates use k=8: sparse categories are pulled more strongly to the snapshot-wide base rate.
const ODDS_SHRINK_K = 8;
// These are stated judgement weights in logit space; only the intercept is calibrated from the board.
const ODDS_AGE_COEFFICIENT = 0.55;
const ODDS_SIZE_COEFFICIENT = 0.45;
const ODDS_GROWTH_COEFFICIENT = 0.35;
const ODDS_CATEGORY_COEFFICIENT = 1.60;
const ODDS_TARGET_MEAN = 0.30;
const ODDS_CALIBRATION_ITERATIONS = 60;
const ODDS_GROWTH_CAP = 40;
const ODDS_GROWTH_SCALE = 15;
// Peer multiples shrink with k=4; the same prior also shrinks category size-curve residuals toward zero.
const MULTIPLE_SHRINK_K = 4;
const QUARTILE_LOW = 0.25;
const QUARTILE_HIGH = 0.75;
// Growth saturates at ±40% weekly change; its tanh scale is 15 percentage points and weight is 30%.
const VALUE_GROWTH_CAP = 40;
const VALUE_GROWTH_SCALE = 15;
const VALUE_GROWTH_WEIGHT = 0.30;
// The age multiplier starts at .85 and approaches 1.15 with a 540-day time constant.
const VALUE_AGE_FLOOR = 0.85;
const VALUE_AGE_RANGE = 0.30;
const VALUE_AGE_DAYS = 540;
// Assume a farmer captures five millionths of launch value (0.0005%); this is an assumption, not data.
const FARM_SHARE = 0.000005;
// Planned hours include 1.7 hours setup/exit plus twenty minutes of work per cadence week.
const FARM_FIXED_HOURS = 1.7;
const FARM_HOURS_PER_WEEK = 20 / 60;
// Estimated gas uses six setup/position/exit transactions plus two per cadence week.
const FARM_FIXED_TRANSACTIONS = 6;
const FARM_TRANSACTIONS_PER_WEEK = 2;
const DAY_MS = 86_400_000;
const EXCLUDED_CATEGORIES = new Set(['Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX']);
const log10 = (n: number) => Math.log10(n);
const fromLog10 = (n: number) => 10 ** n;
const roundUsd = (n: number) => Math.round(n);
const round2 = (n: number) => Math.round(n * 100) / 100;
const round3 = (n: number) => Math.round(n * 1000) / 1000;
const round4 = (n: number) => Math.round(n * 10000) / 10000;

function median(values: number[]): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}
function quantile(values: number[], p: number): number {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * p;
  const lower = Math.floor(position);
  const upper = Math.min(lower + 1, sorted.length - 1);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}
function shrink(value: number, prior: number, count: number, k: number): number {
  const weight = count / (count + k);
  return weight * value + (1 - weight) * prior;
}
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  return Number.isFinite(end) && Number.isFinite(start) ? Math.max(0, Math.floor((end - start) / DAY_MS)) : null;
}
function tokened(p: Protocol): boolean { return p.gecko_id !== null || p.symbol !== null; }
function categoryName(p: Protocol): string { return p.category ?? 'Uncategorised'; }

interface CategoryFit {
  name: string; count: number; medianLogMultiple: number; lowLogMultiple: number;
  highLogMultiple: number; residual: number; tokenedCount: number; preTokenCount: number; tokenRate: number;
}
interface FittedModel {
  peers: Protocol[]; globalMedianLog: number; globalLowLog: number; globalHighLog: number;
  globalTokenRate: number; intercept: number; slope: number; categories: Map<string, CategoryFit>;
}

/** A single fit entry point is shared by production predictions, LOO validation, and AUC scoring. */
function fitModel(protocols: Protocol[], peers: Protocol[]): FittedModel {
  const validPeers = peers.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const logMultiples = validPeers.map((p) => log10(p.mcap_usd! / p.tvl_usd));
  const globalMedianLog = median(logMultiples);
  const globalLowLog = quantile(logMultiples, QUARTILE_LOW);
  const globalHighLog = quantile(logMultiples, QUARTILE_HIGH);
  const tokenedCount = protocols.filter(tokened).length;
  const globalTokenRate = protocols.length ? tokenedCount / protocols.length : 0;
  const names = new Set(protocols.map(categoryName));
  const categories = new Map<string, CategoryFit>();

  for (const name of names) {
    const members = protocols.filter((p) => categoryName(p) === name);
    const categoryPeers = validPeers.filter((p) => categoryName(p) === name);
    const multiples = categoryPeers.map((p) => log10(p.mcap_usd! / p.tvl_usd));
    const categoryTokens = members.filter(tokened).length;
    const categoryPreTokens = members.length - categoryTokens;
    const rawRate = members.length ? categoryTokens / members.length : globalTokenRate;
    const categoryRate = shrink(rawRate, globalTokenRate, members.length, ODDS_SHRINK_K);
    categories.set(name, {
      name,
      count: categoryPeers.length,
      medianLogMultiple: multiples.length ? shrink(median(multiples), globalMedianLog, multiples.length, MULTIPLE_SHRINK_K) : globalMedianLog,
      lowLogMultiple: multiples.length ? shrink(quantile(multiples, QUARTILE_LOW), globalLowLog, multiples.length, MULTIPLE_SHRINK_K) : globalLowLog,
      highLogMultiple: multiples.length ? shrink(quantile(multiples, QUARTILE_HIGH), globalHighLog, multiples.length, MULTIPLE_SHRINK_K) : globalHighLog,
      residual: 0,
      tokenedCount: categoryTokens,
      preTokenCount: categoryPreTokens,
      tokenRate: categoryRate,
    });
  }

  // Refit the market-cap-on-TVL OLS line in log space for the selected peer set.
  const xs = validPeers.map((p) => log10(p.tvl_usd));
  const ys = validPeers.map((p) => log10(p.mcap_usd!));
  const xMean = xs.reduce((sum, x) => sum + x, 0) / (xs.length || 1);
  const yMean = ys.reduce((sum, y) => sum + y, 0) / (ys.length || 1);
  const denominator = xs.reduce((sum, x) => sum + (x - xMean) ** 2, 0);
  const slope = denominator ? xs.reduce((sum, x, i) => sum + (x - xMean) * (ys[i] - yMean), 0) / denominator : 1;
  const intercept = yMean - slope * xMean;

  for (const stats of categories.values()) {
    const categoryPeers = validPeers.filter((p) => categoryName(p) === stats.name);
    const residuals = categoryPeers.map((p) => log10(p.mcap_usd!) - (intercept + slope * log10(p.tvl_usd)));
    stats.residual = residuals.length ? shrink(median(residuals), 0, residuals.length, MULTIPLE_SHRINK_K) : 0;
  }
  return { peers: validPeers, globalMedianLog, globalLowLog, globalHighLog, globalTokenRate, intercept, slope, categories };
}

function valueGrowth(change: number | null): number {
  if (change === null) return 1;
  return 1 + VALUE_GROWTH_WEIGHT * Math.tanh(Math.max(-VALUE_GROWTH_CAP, Math.min(VALUE_GROWTH_CAP, change)) / VALUE_GROWTH_SCALE);
}
function valueAge(age: number | null): number {
  return age === null ? 1 : VALUE_AGE_FLOOR + VALUE_AGE_RANGE * (1 - Math.exp(-age / VALUE_AGE_DAYS));
}

interface ValuePrediction {
  implied: number; low: number; high: number; e1: number; e2: number; base: number;
  age: number | null; growthFactor: number; ageFactor: number; multiple: number; peerCount: number;
}
/** The one-protocol prediction used by the board and every held-out peer evaluation. */
function predictValue(protocol: Protocol, asOf: string, model: FittedModel): ValuePrediction {
  const category = model.categories.get(categoryName(protocol));
  const tvl = protocol.tvl_usd || 1;
  const age = ageDays(asOf, protocol.listed_at);
  const growthFactor = valueGrowth(protocol.change_7d);
  const ageFactor = valueAge(age);
  const residual = category?.residual ?? 0;
  const sizeEstimate = fromLog10(model.intercept + model.slope * log10(tvl) + residual);
  const withMultiple = (logMultiple: number) => Math.max(1, roundUsd(
    Math.sqrt((tvl * fromLog10(logMultiple)) * sizeEstimate) * growthFactor * ageFactor,
  ));
  const medianLog = category?.medianLogMultiple ?? model.globalMedianLog;
  const lowLog = category?.lowLogMultiple ?? model.globalLowLog;
  const highLog = category?.highLogMultiple ?? model.globalHighLog;
  const implied = withMultiple(medianLog);
  // Preserve the whole interquartile log-width around the blended value instead of halving it
  // by blending each quartile estimate with the unchanged size-curve estimate a second time.
  const low = Math.max(1, roundUsd(implied * fromLog10(lowLog - medianLog)));
  const high = Math.max(low, roundUsd(implied * fromLog10(highLog - medianLog)));
  return {
    implied,
    low,
    high,
    e1: roundUsd(tvl * fromLog10(medianLog)),
    e2: roundUsd(sizeEstimate),
    base: roundUsd(Math.sqrt((tvl * fromLog10(medianLog)) * sizeEstimate)),
    age,
    growthFactor,
    ageFactor,
    multiple: +fromLog10(medianLog).toFixed(3),
    peerCount: category?.count ?? 0,
  };
}

interface OddsParts { age: number; size: number; growth: number; category: number }
function oddsParts(protocol: Protocol, asOf: string, model: FittedModel, globalRate: number, categoryRate?: number): OddsParts {
  const age = ageDays(asOf, protocol.listed_at);
  const ageYears = age === null ? 1 : age / 365;
  const categoryStats = model.categories.get(categoryName(protocol));
  const rate = categoryRate ?? categoryStats?.tokenRate ?? globalRate;
  const boundedGrowth = protocol.change_7d === null ? 0 : Math.max(-ODDS_GROWTH_CAP, Math.min(ODDS_GROWTH_CAP, protocol.change_7d));
  return {
    age: ODDS_AGE_COEFFICIENT * Math.log1p(ageYears),
    size: ODDS_SIZE_COEFFICIENT * (log10(Math.max(protocol.tvl_usd, 1)) - 8),
    growth: ODDS_GROWTH_COEFFICIENT * Math.tanh(boundedGrowth / ODDS_GROWTH_SCALE),
    category: ODDS_CATEGORY_COEFFICIENT * (rate - globalRate),
  };
}
function sigmoid(logit: number): number { return 1 / (1 + Math.exp(-logit)); }
function oddsFromParts(parts: OddsParts, intercept: number): number {
  return sigmoid(intercept + parts.age + parts.size + parts.growth + parts.category);
}
function calibrateIntercept(board: Protocol[], asOf: string, model: FittedModel): number {
  let low = -30;
  let high = 30;
  for (let iteration = 0; iteration < ODDS_CALIBRATION_ITERATIONS; iteration++) {
    const midpoint = (low + high) / 2;
    const mean = board.reduce((sum, p) => sum + oddsFromParts(oddsParts(p, asOf, model, model.globalTokenRate), midpoint), 0) / board.length;
    if (mean < ODDS_TARGET_MEAN) low = midpoint;
    else high = midpoint;
  }
  return (low + high) / 2;
}

/** Stable slug hashing gives deterministic copy variety without making output depend on runtime randomness. */
function slugHash(slug: string): number {
  let value = 2_166_136_261;
  for (const character of slug) value = Math.imul(value ^ character.charCodeAt(0), 16_777_619);
  return value >>> 0;
}
function variant(hash: number, slot: number, options: string[]): string { return options[(hash + slot * 31) % options.length]; }
function gasTier(chain: string): [number, number] {
  if (chain === 'Ethereum') return [6, 25];
  if (['Base', 'Arbitrum', 'Optimism', 'Polygon', 'Binance', 'Avalanche'].includes(chain)) return [0.05, 0.6];
  if (chain === 'Solana') return [0.01, 0.05];
  if (chain === 'Tron') return [1, 3];
  return [0.1, 2];
}
function capitalFor(tvl: number): number { return tvl >= 1e9 ? 5000 : tvl >= 1e8 ? 1000 : 250; }
function cadenceWeeks(age: number | null): number { return age === null || age < 180 ? 8 : age < 540 ? 6 : 4; }
function protocolAction(p: Protocol, amount: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const usd = `$${amount.toLocaleString('en-US')}`;
  if (/risk curator|capital allocator/.test(c)) return `Supply ${usd} to a ${p.name} curated vault on ${chain}, then save the vault share and risk limits.`;
  if (/lending|lend|cdp|collateral/.test(c)) return `Supply ${usd} of a supported stable asset to ${p.name} on ${chain} and save the receipt.`;
  if (/dex|yield|aggregator/.test(c)) return `Add about ${usd} of balanced assets to a ${p.name} pool or vault on ${chain}.`;
  if (/rwa/.test(c)) return `Check eligibility, then subscribe with ${usd} to an available ${p.name} asset on ${chain}.`;
  if (/derivative|perpetual/.test(c)) return `Fund ${p.name} with ${usd} collateral on ${chain} and place one small hedged test position.`;
  if (/basis/.test(c)) return `Open a small ${usd} delta-neutral basis position through ${p.name} on ${chain}.`;
  if (/privacy/.test(c)) return `Make one ${usd} privacy-preserving transfer through ${p.name} on ${chain}, then verify it in the app.`;
  if (/chain|ecosystem/.test(c)) return `Use a supported ${p.name} dApp on ${chain} with ${usd} of activity and save the transaction record.`;
  if (/restak|staking/.test(c)) return `Stake or restake ${usd} of a supported asset through ${p.name} on ${chain}; keep the receipt.`;
  return `Deposit ${usd} into ${p.name} on ${chain} and retain the position receipt.`;
}
function farmPlan(p: Protocol, age: number | null): string[] {
  const chain = p.chains[0] ?? 'main chain';
  const second = p.chains[1];
  const capital = capitalFor(p.tvl_usd);
  const weeks = cadenceWeeks(age);
  const [gasLow, gasHigh] = gasTier(chain);
  const gas = `$${gasLow}–$${gasHigh}`;
  const hash = slugHash(p.slug);
  const secondAction = second ? `Repeat one small supported action on ${second} and compare the receipt; ` : '';
  const action = protocolAction(p, capital, chain);
  return [
    `${variant(hash, 0, [
      `Create a dedicated wallet, save its recovery phrase offline, and add the ${chain} network.`,
      `Set up a separate wallet for this activity; verify ${chain} before funding it.`,
      `Prepare a clean wallet for ${chain}, store the recovery phrase offline, and check the network label.`,
    ])} Cost: ${gas} gas per transaction. Time: 10–20 minutes.`,
    `${variant(hash, 1, ['Bridge', 'Transfer', 'Move'])} $${capital.toLocaleString('en-US')} of working capital to ${chain}${second ? ` from ${second}` : ''}; wait for finality and check the destination balance. Cost: ${gas} plus any bridge fee shown before signing. Time: 10–40 minutes.`,
    `${action} Cost: $${capital.toLocaleString('en-US')} capital at risk and ${gas} gas. Time: 15–30 minutes.`,
    `${secondAction}${variant(hash, 2, [
      'check the governance forum and points dashboard for a published campaign.',
      'review governance proposals and the official rewards page for eligible activity.',
      'inspect protocol announcements and any published points dashboard.',
    ])} If a token launches, this is positioning only; no reward is assured. Cost: ${gas}. Time: 15–30 minutes.`,
    `${variant(hash, 3, [
      `For ${weeks} weeks, review the position weekly and make one useful protocol action only when needed.`,
      `Use a ${weeks}-week cadence: check balances weekly and avoid unnecessary transactions.`,
      `Over ${weeks} weeks, check the position once each week and transact only for a real protocol use.`,
    ])} Cost: ${gas} per week if transacting. Time: about 10 minutes weekly.`,
    `${variant(hash, 4, [
      'Monitor TVL, asset risk, and fees; exit if TVL falls 30% from entry or your risk limit is hit.',
      'Set an exit alert at a 30% TVL decline and review contract and asset risk before adding funds.',
      'Track TVL and fees; unwind if TVL drops 30% from entry or your own risk limit is reached.',
    ])} Keep the position through any likely snapshot and do not withdraw before an announcement; verify claim links independently. Cost: ${gas} to exit. Time: 10 minutes weekly.`,
  ];
}

function rankable(p: Protocol): boolean {
  const versionSuffix = /\s(?:v\d+(?:\.\d+)?|\d+\.\d+)$/i;
  const wrappedName = /\b(?:wrapped|staked|staking)\b/i;
  const exchangePrefix = /^(?:Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/i;
  return !tokened(p) && !EXCLUDED_CATEGORIES.has(p.category ?? '') && !wrappedName.test(p.name)
    && !versionSuffix.test(p.name) && !exchangePrefix.test(p.name);
}

function boardProtocols(snapshot: Snapshot): Protocol[] {
  const chosen = new Map<string, Protocol>();
  snapshot.protocols.filter(rankable).forEach((p) => chosen.set(p.slug, p));
  for (const slug of snapshot.watchlist) {
    const protocol = snapshot.protocols.find((p) => p.slug === slug);
    if (protocol) chosen.set(slug, protocol);
  }
  return [...chosen.values()];
}

function leaveOneOut(snapshot: Snapshot, peers: Protocol[]): Record<string, number> {
  const errors: number[] = [];
  const ratios: number[] = [];
  let withinTwo = 0;
  let covered = 0;
  for (const heldOut of peers) {
    const reducedPeers = peers.filter((p) => p.slug !== heldOut.slug);
    const reducedProtocols = snapshot.protocols.filter((p) => p.slug !== heldOut.slug);
    const fit = fitModel(reducedProtocols, reducedPeers);
    const prediction = predictValue(heldOut, snapshot.as_of, fit);
    const actual = heldOut.mcap_usd!;
    const ratio = prediction.implied / actual;
    ratios.push(ratio);
    errors.push(Math.abs(log10(ratio)));
    if (ratio >= 0.5 && ratio <= 2) withinTwo++;
    if (actual >= prediction.low && actual <= prediction.high) covered++;
  }
  return {
    loo_n: peers.length,
    median_abs_log10_error: round3(median(errors)),
    median_ratio: round3(median(ratios)),
    within_2x_share: round4(withinTwo / peers.length),
    range_coverage: round4(covered / peers.length),
  };
}

function auc(scores: Array<{ score: number; label: number }>): number {
  const positives = scores.filter((item) => item.label === 1).length;
  const negatives = scores.length - positives;
  if (!positives || !negatives) return 0.5;
  const sorted = [...scores].sort((a, b) => a.score - b.score);
  let rankSum = 0;
  for (let i = 0; i < sorted.length;) {
    let end = i + 1;
    while (end < sorted.length && sorted[end].score === sorted[i].score) end++;
    const averageRank = ((i + 1) + end) / 2;
    for (let j = i; j < end; j++) if (sorted[j].label === 1) rankSum += averageRank;
    i = end;
  }
  return (rankSum - positives * (positives + 1) / 2) / (positives * negatives);
}
function oddsAuc(snapshot: Snapshot): number {
  const fitted = fitModel(snapshot.protocols, snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0));
  const observations = snapshot.protocols.map((p) => {
    const members = snapshot.protocols.filter((other) => other.slug !== p.slug && categoryName(other) === categoryName(p));
    const count = members.length;
    const rate = count ? members.filter(tokened).length / count : fitted.globalTokenRate;
    const shrunkRate = shrink(rate, fitted.globalTokenRate, count, ODDS_SHRINK_K);
    const contributions = oddsParts(p, snapshot.as_of, fitted, fitted.globalTokenRate, shrunkRate);
    return { score: contributions.age + contributions.size + contributions.growth + contributions.category, label: tokened(p) ? 1 : 0 };
  });
  return round3(auc(observations));
}

export function buildRadar(snapshot: Snapshot) {
  const peers = snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd > 0 && p.tvl_usd > 0);
  const model = fitModel(snapshot.protocols, peers);
  const protocols = boardProtocols(snapshot);
  const intercept = (() => {
    let low = -30;
    let high = 30;
    for (let i = 0; i < ODDS_CALIBRATION_ITERATIONS; i++) {
      const middle = (low + high) / 2;
      const mean = protocols.reduce((sum, p) => sum + oddsFromParts(oddsParts(p, snapshot.as_of, model, model.globalTokenRate), middle), 0) / protocols.length;
      if (mean < ODDS_TARGET_MEAN) low = middle; else high = middle;
    }
    return (low + high) / 2;
  })();
  const validation = { ...leaveOneOut(snapshot, peers), odds_proxy_auc: oddsAuc(snapshot) };
  const rows = protocols.map((protocol) => {
    const value = predictValue(protocol, snapshot.as_of, model);
    const contributions = oddsParts(protocol, snapshot.as_of, model, model.globalTokenRate);
    const launchOdds = oddsFromParts(contributions, intercept);
    const expected = roundUsd(value.implied * launchOdds);
    const weeks = cadenceWeeks(value.age);
    const [gasLow, gasHigh] = gasTier(protocol.chains[0] ?? 'main chain');
    const transactions = FARM_FIXED_TRANSACTIONS + FARM_TRANSACTIONS_PER_WEEK * weeks;
    const gasCost = transactions * ((gasLow + gasHigh) / 2);
    const hours = FARM_FIXED_HOURS + weeks * FARM_HOURS_PER_WEEK;
    const farmEv = roundUsd(expected * FARM_SHARE - gasCost);
    return {
      protocol, value, launchOdds, expected, contributions, weeks,
      farmHours: round2(hours), farmGas: round2(gasCost), farmEv,
      farmPerHour: round2(farmEv / hours),
    };
  }).sort((a, b) => b.value.implied - a.value.implied || b.protocol.tvl_usd - a.protocol.tvl_usd || a.protocol.slug.localeCompare(b.protocol.slug))
    .map((item, index) => ({
      slug: item.protocol.slug, name: item.protocol.name, rank: index + 1,
      implied_value_usd: item.value.implied,
      farm_steps: farmPlan(item.protocol, item.value.age),
      category: item.protocol.category, chains: item.protocol.chains, tvl_usd: item.protocol.tvl_usd,
      change_7d: item.protocol.change_7d, age_days: item.value.age, multiple_used: item.value.multiple,
      value_low_usd: Math.min(item.value.low, item.value.high), value_high_usd: Math.max(item.value.low, item.value.high),
      watchlist: snapshot.watchlist.includes(item.protocol.slug), peer_count: item.value.peerCount,
      base_value_usd: item.value.base, e1_usd: item.value.e1, e2_usd: item.value.e2,
      growth_factor: +item.value.growthFactor.toFixed(5), age_factor: +item.value.ageFactor.toFixed(5),
      launch_odds: round4(item.launchOdds), expected_value_usd: item.expected,
      odds_parts: { age: round3(item.contributions.age), size: round3(item.contributions.size), growth: round3(item.contributions.growth), category: round3(item.contributions.category) },
      farm_hours: item.farmHours, farm_gas_usd: item.farmGas, farm_ev_usd: item.farmEv, farm_usd_per_hour: item.farmPerHour,
    }));

  const live = [...peers].sort((a, b) => b.mcap_usd! - a.mcap_usd! || a.slug.localeCompare(b.slug)).slice(0, 24)
    .map((p) => ({ name: p.name, category: p.category, tvl: p.tvl_usd, mcap: p.mcap_usd, multiple: +((p.mcap_usd! / p.tvl_usd).toFixed(3)) }));
  const categoryList = [...model.categories.values()].sort((a, b) => a.name.localeCompare(b.name)).map((c) => ({
    name: c.name, peers: c.count, median_multiple: +fromLog10(c.medianLogMultiple).toFixed(3),
    q1_multiple: +fromLog10(c.lowLogMultiple).toFixed(3), q3_multiple: +fromLog10(c.highLogMultiple).toFixed(3),
    tokened: c.tokenedCount, pre_token: c.preTokenCount, token_rate: round4(c.tokenRate),
  }));
  const data = {
    as_of: snapshot.as_of, source: snapshot.source, floor_usd: snapshot.floor_usd,
    stats: {
      protocols: snapshot.protocols.length, pre_token: snapshot.protocols.filter((p) => !tokened(p)).length,
      watchlist: snapshot.watchlist.length, board_rows: rows.length, peers: peers.length,
      global_median_multiple: +fromLog10(model.globalMedianLog).toFixed(3),
    },
    model: {
      growth: VALUE_GROWTH_WEIGHT, growth_clamp: [-VALUE_GROWTH_CAP, VALUE_GROWTH_CAP], growth_scale: VALUE_GROWTH_SCALE,
      age_floor: VALUE_AGE_FLOOR, age_range: VALUE_AGE_RANGE, age_days: VALUE_AGE_DAYS,
      size_curve: { a: model.intercept, b: model.slope }, blend: 'geometric mean of category multiple and size curve',
      odds: {
        intercept, age_coefficient: ODDS_AGE_COEFFICIENT, size_coefficient: ODDS_SIZE_COEFFICIENT,
        growth_coefficient: ODDS_GROWTH_COEFFICIENT, category_coefficient: ODDS_CATEGORY_COEFFICIENT,
        category_shrink_k: ODDS_SHRINK_K, target_mean: ODDS_TARGET_MEAN,
        calibration_iterations: ODDS_CALIBRATION_ITERATIONS,
      },
      farm_share: FARM_SHARE, farm_fixed_hours: FARM_FIXED_HOURS, farm_hours_per_week: FARM_HOURS_PER_WEEK,
      farm_fixed_transactions: FARM_FIXED_TRANSACTIONS, farm_transactions_per_week: FARM_TRANSACTIONS_PER_WEEK,
    },
    categories: categoryList,
    validation,
    rows,
    live,
  };
  return { board: rows, data };
}

export function parseSnapshot(text: string): Snapshot {
  const snapshot = JSON.parse(text);
  if (!snapshot || !Array.isArray(snapshot.protocols) || !Array.isArray(snapshot.watchlist) || typeof snapshot.as_of !== 'string') {
    throw new Error('Invalid snapshot: expected as_of, protocols, and watchlist fields.');
  }
  return snapshot as Snapshot;
}
