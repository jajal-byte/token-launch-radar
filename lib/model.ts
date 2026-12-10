/** Snapshot records are the only protocol facts used by the radar. */
export interface Protocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: Protocol[];
  watchlist: string[];
}

/** Peer-category estimates use k=4 so small categories move, but do not dominate, the global prior. */
const SHRINKAGE_K = 4;
/** Growth is capped at ±40 percentage points before tanh to limit one-week noise. */
const GROWTH_CAP_PCT = 40;
/** tanh scale is 15 percentage points, with a maximum 30% multiplier adjustment. */
const GROWTH_SCALE_PCT = 15;
const GROWTH_WEIGHT = 0.30;
/** The age curve starts at .85 and asymptotes to 1.15 over a 540-day time constant. */
const AGE_FLOOR = 0.85;
const AGE_RANGE = 0.30;
const AGE_TIME_CONSTANT_DAYS = 540;
/** Low/high values substitute shrunk category quartiles while leaving the size estimate fixed. */
const RANGE_Q1 = 0.25;
const RANGE_Q3 = 0.75;
const DAY_MS = 86_400_000;
const EXCLUDED_CATEGORIES = new Set([
  'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC', 'CEX',
]);

const log10 = (n: number): number => Math.log10(n);
const fromLog10 = (n: number): number => 10 ** n;
const roundedDollars = (n: number): number => Math.round(n);

/** Linear-interpolated quantiles make the quartiles stable for both odd and even peer counts. */
function quantile(values: number[], probability: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const position = (sorted.length - 1) * probability;
  const lower = Math.floor(position);
  const upper = Math.min(lower + 1, sorted.length - 1);
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

function median(values: number[]): number {
  return quantile(values, 0.5);
}

/** Missing or invalid dates remain unknown instead of being assigned an invented protocol age. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (!listedAt) return null;
  const end = Date.parse(`${asOf}T00:00:00Z`);
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  return Number.isFinite(end) && Number.isFinite(start)
    ? Math.max(0, Math.floor((end - start) / DAY_MS))
    : null;
}

/** A stable slug hash selects copy variants without random state or run-to-run drift. */
function slugHash(slug: string): number {
  let value = 2_166_136_261;
  for (const character of slug) value = Math.imul(value ^ character.charCodeAt(0), 16_777_619);
  return value >>> 0;
}

function chooseVariant(hash: number, slot: number, choices: string[]): string {
  return choices[(hash + slot * 31) % choices.length];
}

/** Approximate transaction costs follow the requested chain tiers, not live gas quotes. */
function gasRange(chain: string): [number, number] {
  if (chain === 'Ethereum') return [6, 25];
  if (['Base', 'Arbitrum', 'Optimism', 'Polygon', 'Binance', 'Avalanche'].includes(chain)) return [0.05, 0.6];
  if (chain === 'Solana') return [0.01, 0.05];
  if (chain === 'Tron') return [1, 3];
  return [0.1, 2];
}

function capitalBand(tvl: number): number {
  if (tvl >= 1_000_000_000) return 5_000;
  if (tvl >= 100_000_000) return 1_000;
  return 250;
}

function categoryAction(protocol: Protocol, capital: number, chain: string): string {
  const category = (protocol.category ?? '').toLowerCase();
  const name = protocol.name;
  const amount = `$${capital.toLocaleString('en-US')}`;
  if (/risk curator|capital allocator/.test(category)) {
    return `Supply ${amount} to a ${name} curated vault on ${chain}, then record its vault share and risk limits.`;
  }
  if (/lending|lend|cdp|collateral/.test(category)) {
    return `Supply ${amount} of a supported stable asset to ${name} on ${chain} and save the position receipt.`;
  }
  if (/dex|yield|aggregator/.test(category)) {
    return `Add about ${amount} of balanced assets to a ${name} pool or vault on ${chain}.`;
  }
  if (/rwa/.test(category)) {
    return `Check eligibility, then subscribe with ${amount} to an available ${name} asset on ${chain}.`;
  }
  if (/derivative|perpetual/.test(category)) {
    return `Fund ${name} with ${amount} collateral on ${chain} and place one small, hedged test position.`;
  }
  if (/basis/.test(category)) {
    return `Open a small ${amount} delta-neutral basis position through ${name} on ${chain}.`;
  }
  if (/privacy/.test(category)) {
    return `Make one ${amount} privacy-preserving transfer through ${name} on ${chain}, then verify it in the app.`;
  }
  if (/chain|ecosystem/.test(category)) {
    return `Use a supported ${name} dApp on ${chain} with ${amount} of activity and save the transaction record.`;
  }
  if (/restak|staking/.test(category)) {
    return `Stake or restake ${amount} of a supported asset through ${name} on ${chain}; retain the receipt.`;
  }
  return `Deposit ${amount} into ${name} on ${chain} and retain the position receipt.`;
}

/** Six practical actions; each states costs and time, and none suggests a reward is guaranteed. */
function farmPlan(protocol: Protocol, age: number | null): string[] {
  const chain = protocol.chains[0] ?? 'main chain';
  const secondChain = protocol.chains[1];
  const capital = capitalBand(protocol.tvl_usd);
  const [gasLow, gasHigh] = gasRange(chain);
  const hash = slugHash(protocol.slug);
  const weeks = age === null || age < 180 ? 8 : age < 540 ? 6 : 4;
  const fee = `$${gasLow}–$${gasHigh} per transaction`;
  const bridgeOrigin = secondChain ? ` from ${secondChain}` : '';
  const activity = categoryAction(protocol, capital, chain);

  return [
    `${chooseVariant(hash, 0, [
      `Create a dedicated wallet, secure its recovery phrase offline, and add the ${chain} network.`,
      `Set up a separate wallet for this activity and verify the ${chain} network before funding.`,
      `Prepare a clean wallet for ${chain}; store its recovery phrase offline and check the network name.`,
    ])} Cost: ${fee}. Time: 10–20 minutes.`,
    `${chooseVariant(hash, 1, ['Bridge', 'Transfer', 'Move'])} $${capital.toLocaleString('en-US')} of working capital to ${chain}${bridgeOrigin}; wait for finality and check the destination balance. Cost: ${fee} plus any bridge fee shown before signing. Time: 10–40 minutes.`,
    `${activity} Cost: $${capital.toLocaleString('en-US')} capital at risk; ${fee}. Time: 15–30 minutes.`,
    `${secondChain ? `Repeat a small supported action on ${secondChain} and compare its receipt; ` : ''}${chooseVariant(hash, 2, [
      'check the governance forum and points dashboard for an announced campaign.',
      'review governance proposals and the official rewards page for eligible activity.',
      'inspect the protocol announcement page and any published points dashboard.',
    ])} If a token launches, this activity is positioning only; no reward is assured. Cost: ${fee}. Time: 15–30 minutes.`,
    `${chooseVariant(hash, 3, [
      `For ${weeks} weeks, check the position weekly and make one useful protocol action only when needed; younger protocols get a longer observation window.`,
      `Over ${weeks} weeks, review the position each week and transact only when the app offers a real use for it.`,
      `Keep a ${weeks}-week review cadence: inspect balances weekly and avoid unnecessary transactions.`,
    ])} Cost: $${gasLow}–$${gasHigh} per week if transacting. Time: about 10 minutes weekly.`,
    `${chooseVariant(hash, 4, [
      'Monitor TVL, asset risk and fees; exit if TVL falls 30% from entry or your risk limit is hit.',
      'Set an exit alert for a 30% TVL decline and review asset and contract risk before adding funds.',
      'Track TVL and fees; unwind if TVL drops 30% from entry or your own risk limit is reached.',
    ])} Keep the position through any likely snapshot and do not withdraw before an announcement; never rely on an unverified claim link. Cost: $${gasLow}–$${gasHigh} to exit. Time: 10 minutes weekly.`,
  ];
}

interface PeerStats {
  name: string;
  peers: number;
  medianLog: number;
  q1Log: number;
  q3Log: number;
  residual: number;
}

/** Shrink any peer statistic toward a prior according to n/(n+k). */
function shrink(value: number, prior: number, sampleSize: number): number {
  const weight = sampleSize / (sampleSize + SHRINKAGE_K);
  return weight * value + (1 - weight) * prior;
}

function hasNoRecordedToken(protocol: Protocol): boolean {
  return protocol.gecko_id === null && protocol.symbol === null;
}

function isRankable(protocol: Protocol): boolean {
  const versionSuffix = /\s(?:v\d+(?:\.\d+)?|\d+\.\d+)$/i;
  const wrappedName = /\b(?:wrapped|staked|staking)\b/i;
  const exchangePrefix = /^(?:Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)/i;
  return hasNoRecordedToken(protocol)
    && !EXCLUDED_CATEGORIES.has(protocol.category ?? '')
    && !wrappedName.test(protocol.name)
    && !versionSuffix.test(protocol.name)
    && !exchangePrefix.test(protocol.name);
}

function growthMultiplier(change7d: number | null): number {
  if (change7d === null) return 1;
  const boundedChange = Math.max(-GROWTH_CAP_PCT, Math.min(GROWTH_CAP_PCT, change7d));
  return 1 + GROWTH_WEIGHT * Math.tanh(boundedChange / GROWTH_SCALE_PCT);
}

function ageMultiplier(age: number | null): number {
  if (age === null) return 1;
  return AGE_FLOOR + AGE_RANGE * (1 - Math.exp(-age / AGE_TIME_CONSTANT_DAYS));
}

export function buildRadar(snapshot: Snapshot) {
  const peers = snapshot.protocols.filter((protocol) => protocol.mcap_usd! > 0 && protocol.tvl_usd > 0);
  const peerMultiples = peers.map((protocol) => log10(protocol.mcap_usd! / protocol.tvl_usd));
  const globalMedian = median(peerMultiples);
  const globalQ1 = quantile(peerMultiples, RANGE_Q1);
  const globalQ3 = quantile(peerMultiples, RANGE_Q3);
  const byCategory = new Map<string, Protocol[]>();

  for (const peer of peers) {
    const category = peer.category ?? 'Uncategorised';
    byCategory.set(category, [...(byCategory.get(category) ?? []), peer]);
  }

  const categoryStats: PeerStats[] = [...new Set(snapshot.protocols.map((p) => p.category ?? 'Uncategorised'))]
    .sort()
    .map((name) => {
      const categoryPeers = byCategory.get(name) ?? [];
      const multiples = categoryPeers.map((p) => log10(p.mcap_usd! / p.tvl_usd));
      return {
        name,
        peers: categoryPeers.length,
        medianLog: multiples.length ? shrink(median(multiples), globalMedian, multiples.length) : globalMedian,
        q1Log: multiples.length ? shrink(quantile(multiples, RANGE_Q1), globalQ1, multiples.length) : globalQ1,
        q3Log: multiples.length ? shrink(quantile(multiples, RANGE_Q3), globalQ3, multiples.length) : globalQ3,
        residual: 0,
      };
    });

  // OLS in log space prevents large dollar protocols from dominating the size relationship.
  const xValues = peers.map((p) => log10(p.tvl_usd));
  const yValues = peers.map((p) => log10(p.mcap_usd!));
  const xMean = xValues.reduce((sum, x) => sum + x, 0) / xValues.length;
  const yMean = yValues.reduce((sum, y) => sum + y, 0) / yValues.length;
  const slope = xValues.reduce((sum, x, i) => sum + (x - xMean) * (yValues[i] - yMean), 0)
    / xValues.reduce((sum, x) => sum + (x - xMean) ** 2, 0);
  const intercept = yMean - slope * xMean;

  for (const stats of categoryStats) {
    const residuals = (byCategory.get(stats.name) ?? []).map((p) =>
      log10(p.mcap_usd!) - (intercept + slope * log10(p.tvl_usd)));
    stats.residual = residuals.length ? shrink(median(residuals), 0, residuals.length) : 0;
  }

  const categoryIndex = new Map(categoryStats.map((stats) => [stats.name, stats]));
  const watchlist = new Set(snapshot.watchlist);
  const chosen = new Map<string, Protocol>();
  snapshot.protocols.filter(isRankable).forEach((p) => chosen.set(p.slug, p));
  for (const slug of snapshot.watchlist) {
    const protocol = snapshot.protocols.find((p) => p.slug === slug);
    if (protocol) chosen.set(slug, protocol);
  }

  const score = (protocol: Protocol) => {
    const stats = categoryIndex.get(protocol.category ?? 'Uncategorised')!;
    const tvl = protocol.tvl_usd || 1;
    const age = ageDays(snapshot.as_of, protocol.listed_at);
    const growth = growthMultiplier(protocol.change_7d);
    const ageFactor = ageMultiplier(age);
    const sizeEstimate = fromLog10(intercept + slope * log10(tvl) + stats.residual);
    const estimateForMultiple = (multipleLog: number) => {
      const multipleEstimate = tvl * fromLog10(multipleLog);
      return Math.max(1, roundedDollars(Math.sqrt(multipleEstimate * sizeEstimate) * growth * ageFactor));
    };
    return {
      implied: estimateForMultiple(stats.medianLog),
      low: estimateForMultiple(stats.q1Log),
      high: estimateForMultiple(stats.q3Log),
      age,
      growthFactor: +growth.toFixed(5),
      ageFactor: +ageFactor.toFixed(5),
      baseValue: roundedDollars(Math.sqrt((tvl * fromLog10(stats.medianLog)) * sizeEstimate)),
      e1: roundedDollars(tvl * fromLog10(stats.medianLog)),
      e2: roundedDollars(sizeEstimate),
      multiple: +fromLog10(stats.medianLog).toFixed(3),
      peerCount: stats.peers,
    };
  };

  const rows = [...chosen.values()]
    .map((protocol) => ({ protocol, score: score(protocol) }))
    .sort((left, right) => right.score.implied - left.score.implied
      || right.protocol.tvl_usd - left.protocol.tvl_usd
      || left.protocol.slug.localeCompare(right.protocol.slug))
    .map(({ protocol, score: value }, index) => ({
      slug: protocol.slug,
      name: protocol.name,
      rank: index + 1,
      implied_value_usd: value.implied,
      farm_steps: farmPlan(protocol, value.age),
      category: protocol.category,
      chains: protocol.chains,
      tvl_usd: protocol.tvl_usd,
      change_7d: protocol.change_7d,
      age_days: value.age,
      multiple_used: value.multiple,
      value_low_usd: Math.min(value.low, value.high),
      value_high_usd: Math.max(value.low, value.high),
      watchlist: watchlist.has(protocol.slug),
      peer_count: value.peerCount,
      base_value_usd: value.baseValue,
      e1_usd: value.e1,
      e2_usd: value.e2,
      growth_factor: value.growthFactor,
      age_factor: value.ageFactor,
    }));

  const live = [...peers]
    .sort((left, right) => right.mcap_usd! - left.mcap_usd! || left.slug.localeCompare(right.slug))
    .slice(0, 24)
    .map((p) => ({
      name: p.name,
      category: p.category,
      tvl: p.tvl_usd,
      mcap: p.mcap_usd,
      multiple: +((p.mcap_usd! / p.tvl_usd).toFixed(3)),
    }));

  const data = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    stats: {
      protocols: snapshot.protocols.length,
      pre_token: snapshot.protocols.filter(hasNoRecordedToken).length,
      watchlist: snapshot.watchlist.length,
      board_rows: rows.length,
      peers: peers.length,
      global_median_multiple: +fromLog10(globalMedian).toFixed(3),
    },
    model: {
      growth: GROWTH_WEIGHT,
      growth_clamp: [-GROWTH_CAP_PCT, GROWTH_CAP_PCT],
      growth_scale: GROWTH_SCALE_PCT,
      age_floor: AGE_FLOOR,
      age_range: AGE_RANGE,
      age_days: AGE_TIME_CONSTANT_DAYS,
      size_curve: { a: intercept, b: slope },
      blend: 'geometric mean of category multiple and size curve',
    },
    categories: categoryStats.map((stats) => ({
      name: stats.name,
      peers: stats.peers,
      median_multiple: +fromLog10(stats.medianLog).toFixed(3),
      q1_multiple: +fromLog10(stats.q1Log).toFixed(3),
      q3_multiple: +fromLog10(stats.q3Log).toFixed(3),
    })),
    rows,
    live,
  };
  return { board: rows, data };
}

/** Reject malformed input early; the sealed snapshot otherwise passes through unchanged. */
export function parseSnapshot(text: string): Snapshot {
  const snapshot = JSON.parse(text);
  if (!snapshot || !Array.isArray(snapshot.protocols) || !Array.isArray(snapshot.watchlist)
      || typeof snapshot.as_of !== 'string') {
    throw new Error('Invalid snapshot: expected as_of, protocols, and watchlist fields.');
  }
  return snapshot as Snapshot;
}
