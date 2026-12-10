import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const DOSSIER_CAPS = {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
};
function option(name: string, fallback: string): string {
  const flag = `--${name}`;
  const at = process.argv.indexOf(flag);
  if (at >= 0 && process.argv[at + 1]) return process.argv[at + 1];
  const equals = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  return equals ? equals.slice(flag.length + 1) : fallback;
}
function snapshotFile(input: string): string { return input.endsWith('.json') ? input : join(input, 'snapshot.json'); }

/** Fail before writing any artifacts if a row no longer satisfies the board contract. */
function validateBoard(rows: ReturnType<typeof buildRadar>['board'], watchlist: string[], shareCap: number): void {
  const slugs = new Set(rows.map((row) => row.slug));
  const missing = watchlist.filter((slug) => !slugs.has(slug));
  if (missing.length) throw new Error(`Board gate: ${missing.length} watchlist slugs missing: ${missing.slice(0, 5).join(', ')}.`);
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.rank !== i + 1 || row.rank_low < 1 || row.rank_high > rows.length || row.rank_low > row.rank_high
        || row.rank_median < row.rank_low || row.rank_median > row.rank_high) {
      throw new Error(`Board gate: ${row.slug} has an invalid point or bootstrap rank interval.`);
    }
    if (i > 0 && row.implied_value_usd > rows[i - 1].implied_value_usd) {
      throw new Error(`Board gate: implied value increases at rank ${row.rank} (${row.slug}).`);
    }
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd < 1) {
      throw new Error(`Board gate: ${row.slug} implied_value_usd must be a positive integer.`);
    }
    if (!(row.launch_odds > 0 && row.launch_odds < 1)) throw new Error(`Board gate: ${row.slug} launch_odds must be in (0,1).`);
    if (!Number.isSafeInteger(row.expected_value_usd) || row.expected_value_usd <= 0) {
      throw new Error(`Board gate: ${row.slug} expected_value_usd must be a positive integer.`);
    }
    for (const field of ['adjustment_factor', 'farm_capital_usd', 'farm_airdrop_pct', 'farm_hours', 'farm_gas_usd', 'farm_ev_usd', 'farm_usd_per_hour', 'farm_pool_share', 'farm_gross_ev_usd'] as const) {
      if (!Number.isFinite(row[field])) throw new Error(`Board gate: ${row.slug} ${field} must be finite.`);
    }
    if (row.farm_pool_share <= 0 || row.farm_pool_share > shareCap || row.farm_gross_ev_usd < 0) {
      throw new Error(`Board gate: ${row.slug} farm pool share or gross EV is outside its valid range.`);
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) throw new Error(`Board gate: ${row.slug} must have 3–12 farm steps.`);
    for (const [stepIndex, step] of row.farm_steps.entries()) {
      const length = step.trim().length;
      if (length < 20 || length > 600) throw new Error(`Board gate: ${row.slug} farm step ${stepIndex + 1} is ${length} characters; expected 20–600.`);
      if (step.includes('${')) throw new Error(`Board gate: ${row.slug} farm step ${stepIndex + 1} has an unresolved template marker.`);
    }
  }
}
function copyFlatFiles(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  for (const name of readdirSync(source)) {
    const fullPath = join(source, name);
    if (statSync(fullPath).isFile()) copyFileSync(fullPath, join(destination, name));
  }
}

const input = snapshotFile(option('input', '/input/snapshot.json'));
if (!existsSync(input)) {
  console.error(`token radar: snapshot missing at ${input}; use --input <file|directory>.`);
  process.exit(2);
}
const output = option('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
let snapshot;
try { snapshot = parseSnapshot(readFileSync(input, 'utf8')); }
catch (error) {
  console.error(`token radar: could not parse snapshot: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}
const { board, data } = buildRadar(snapshot);
validateBoard(board, snapshot.watchlist, data.model.farm.pool_share_cap);
mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(output, 'data.js'), `window.RADAR=${JSON.stringify(data)};\n`);
copyFlatFiles(join(ROOT, 'dashboard'), join(output, 'dashboard'));
copyFlatFiles(join(ROOT, 'screenshots'), join(output, 'screenshots'));
writeFileSync(join(output, 'dossier.json'), buildDossier(output, DOSSIER_CAPS));
console.log(`Token Launch Radar: peers ${data.stats.peers}; watchlist ${snapshot.watchlist.length}/${snapshot.watchlist.length}; `
  + `conformal coverage ${data.validation.range_coverage}; error lift vs naive ${data.validation.error_lift_share}; `
  + `placebo p ${data.validation.placebo_p_value}; odds OOF AUC/Brier ${data.validation.odds_oof_auc}/${data.validation.odds_oof_brier}.`);
