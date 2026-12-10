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

/** Accept both common command-line spellings and leave path defaults explicit. */
function readOption(name: string, fallback: string): string {
  const flag = `--${name}`;
  const at = process.argv.indexOf(flag);
  if (at >= 0 && process.argv[at + 1]) return process.argv[at + 1];
  const equals = process.argv.find((arg) => arg.startsWith(`${flag}=`));
  return equals ? equals.slice(flag.length + 1) : fallback;
}
function resolveSnapshot(input: string): string {
  return input.endsWith('.json') ? input : join(input, 'snapshot.json');
}

/** Gate the full output schema before any generated artifact is written. */
function validateBoard(rows: ReturnType<typeof buildRadar>['board'], watchlist: string[]): void {
  const present = new Set(rows.map((row) => row.slug));
  const missing = watchlist.filter((slug) => !present.has(slug));
  if (missing.length) {
    throw new Error(`Board gate: missing ${missing.length} watchlist protocol(s): ${missing.slice(0, 5).join(', ')}.`);
  }
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row.rank !== index + 1) throw new Error(`Board gate: ${row.slug} rank is ${row.rank}; expected ${index + 1}.`);
    if (index && row.implied_value_usd > rows[index - 1].implied_value_usd) {
      throw new Error(`Board gate: implied value rises at rank ${row.rank} (${row.slug}).`);
    }
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd < 1) {
      throw new Error(`Board gate: ${row.slug} has invalid implied_value_usd.`);
    }
    if (!(row.launch_odds > 0 && row.launch_odds < 1)) {
      throw new Error(`Board gate: ${row.slug} launch_odds must be between zero and one.`);
    }
    if (!Number.isSafeInteger(row.expected_value_usd) || row.expected_value_usd <= 0) {
      throw new Error(`Board gate: ${row.slug} expected_value_usd must be a positive integer.`);
    }
    for (const field of ['farm_hours', 'farm_gas_usd', 'farm_ev_usd', 'farm_usd_per_hour'] as const) {
      if (!Number.isFinite(row[field])) throw new Error(`Board gate: ${row.slug} ${field} must be finite.`);
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      throw new Error(`Board gate: ${row.slug} has ${row.farm_steps.length} farm steps; expected 3–12.`);
    }
    for (const [stepIndex, step] of row.farm_steps.entries()) {
      const size = step.trim().length;
      if (size < 20 || size > 600) throw new Error(`Board gate: ${row.slug} step ${stepIndex + 1} length is ${size}; expected 20–600.`);
      if (step.includes('${')) throw new Error(`Board gate: ${row.slug} step ${stepIndex + 1} has an unresolved template marker.`);
    }
  }
}

function copyDirectoryFiles(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  for (const filename of readdirSync(source)) {
    const path = join(source, filename);
    if (statSync(path).isFile()) copyFileSync(path, join(destination, filename));
  }
}

const inputPath = resolveSnapshot(readOption('input', '/input/snapshot.json'));
if (!existsSync(inputPath)) {
  console.error(`token radar: snapshot not found at ${inputPath}; use --input <file|directory>.`);
  process.exit(2);
}
const outputPath = readOption('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');
let snapshot;
try {
  snapshot = parseSnapshot(readFileSync(inputPath, 'utf8'));
} catch (error) {
  console.error(`token radar: snapshot could not be read: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

const { board, data } = buildRadar(snapshot);
validateBoard(board, snapshot.watchlist);
mkdirSync(outputPath, { recursive: true });
writeFileSync(join(outputPath, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outputPath, 'data.js'), `window.RADAR=${JSON.stringify(data)};\n`);
copyDirectoryFiles(join(ROOT, 'dashboard'), join(outputPath, 'dashboard'));
copyDirectoryFiles(join(ROOT, 'screenshots'), join(outputPath, 'screenshots'));
// Build this last so the dossier captures the exact dashboard and screenshots just written.
writeFileSync(join(outputPath, 'dossier.json'), buildDossier(outputPath, DOSSIER_CAPS));
console.log(`token radar: ${snapshot.protocols.length} scanned, ${board.length} ranked, ${data.stats.peers} peers; `
  + `watchlist ${snapshot.watchlist.length}/${snapshot.watchlist.length}; `
  + `LOO median log error ${data.validation.median_abs_log10_error}; proxy AUC ${data.validation.odds_proxy_auc}.`);
