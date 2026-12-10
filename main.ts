import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRadar, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const REPOSITORY_ROOT = fileURLToPath(new URL('.', import.meta.url));
const DOSSIER_LIMITS = {
  text_max_bytes: 65_536,
  screenshots: { max: 4, max_bytes: 524_288 },
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
};

/** Read --option value in either --option value or --option=value form. */
function option(name: string, fallback: string): string {
  const flag = `--${name}`;
  const position = process.argv.indexOf(flag);
  if (position >= 0 && process.argv[position + 1]) return process.argv[position + 1];
  const equalsForm = process.argv.find((argument) => argument.startsWith(`${flag}=`));
  return equalsForm ? equalsForm.slice(flag.length + 1) : fallback;
}

function snapshotPath(input: string): string {
  return input.endsWith('.json') ? input : join(input, 'snapshot.json');
}

function validateBoard(rows: ReturnType<typeof buildRadar>['board'], watchlist: string[]): void {
  const includedSlugs = new Set(rows.map((row) => row.slug));
  const missing = watchlist.filter((slug) => !includedSlugs.has(slug));
  if (missing.length) {
    throw new Error(`Board validation failed: ${missing.length} watchlist slug(s) missing (${missing.slice(0, 5).join(', ')}).`);
  }

  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row.rank !== index + 1) {
      throw new Error(`Board validation failed: ${row.slug} has rank ${row.rank}; expected ${index + 1}.`);
    }
    if (index > 0 && row.implied_value_usd > rows[index - 1].implied_value_usd) {
      throw new Error(`Board validation failed: ${row.slug} is above the preceding row in implied value.`);
    }
    if (!Number.isSafeInteger(row.implied_value_usd) || row.implied_value_usd < 1) {
      throw new Error(`Board validation failed: ${row.slug} has invalid implied value ${row.implied_value_usd}.`);
    }
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) {
      throw new Error(`Board validation failed: ${row.slug} has ${row.farm_steps.length} farm steps; expected 3–12.`);
    }
    for (const [stepIndex, step] of row.farm_steps.entries()) {
      const length = step.trim().length;
      if (length < 20 || length > 600) {
        throw new Error(`Board validation failed: ${row.slug} step ${stepIndex + 1} has ${length} characters; expected 20–600.`);
      }
      if (step.includes('${')) {
        throw new Error(`Board validation failed: ${row.slug} step ${stepIndex + 1} contains an unresolved template placeholder.`);
      }
    }
  }
}

/** Copy each regular file from a flat source folder, creating its destination if needed. */
function copyFlatDirectory(source: string, destination: string): void {
  mkdirSync(destination, { recursive: true });
  for (const name of readdirSync(source)) {
    const sourceFile = join(source, name);
    if (statSync(sourceFile).isFile()) copyFileSync(sourceFile, join(destination, name));
  }
}

const input = option('input', '/input/snapshot.json');
const inputFile = snapshotPath(input);
if (!existsSync(inputFile)) {
  console.error(`token radar: snapshot not found at ${inputFile}; pass --input <file|directory>.`);
  process.exit(2);
}
const outputDirectory = option('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

let snapshot;
try {
  snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
} catch (error) {
  console.error(`token radar: unable to read snapshot: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(2);
}

const { board, data } = buildRadar(snapshot);
validateBoard(board, snapshot.watchlist);

mkdirSync(outputDirectory, { recursive: true });
writeFileSync(join(outputDirectory, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
writeFileSync(join(outputDirectory, 'data.js'), `window.RADAR=${JSON.stringify(data)};\n`);
copyFlatDirectory(join(REPOSITORY_ROOT, 'dashboard'), join(outputDirectory, 'dashboard'));
copyFlatDirectory(join(REPOSITORY_ROOT, 'screenshots'), join(outputDirectory, 'screenshots'));

// The dossier is deliberately last because it fingerprints the dashboard and screenshots just copied.
writeFileSync(
  join(outputDirectory, 'dossier.json'),
  buildDossier(outputDirectory, DOSSIER_LIMITS),
);

console.log(
  `token radar: ${snapshot.protocols.length} protocols scanned, ${snapshot.watchlist.length} watchlist slugs covered, `
  + `${board.length} board rows, ${data.stats.peers} valuation peers; wrote outputs to ${outputDirectory}.`,
);
