import {createHash, createHmac, randomBytes} from 'node:crypto';
import {closeSync, fsyncSync, mkdirSync, openSync, writeFileSync} from 'node:fs';
import {dirname, resolve} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {build} from 'vite';
import {buildProvenance} from './buildProvenance.mjs';

const GAME_COUNT = 100;
const OUTPUT_PATH = `src/ai/self-play-output/self-play-${new Date().toISOString().replace(/[:.]/g, '-')}.md`;
const RANDOM_SEED = undefined; // Set a string to repeat the opening and search random streams.
const MAX_PLIES = 300;

const {values: args} = parseArgs({options: {
  games: {type: 'string'},
  output: {type: 'string'},
  seed: {type: 'string'},
  'max-plies': {type: 'string'},
}});
const positiveInteger = (value, flag) => {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 1) throw new Error(`--${flag} must be a positive integer`);
  return number;
};
const gameCount = positiveInteger(args.games ?? GAME_COUNT, 'games');
const maxPlies = positiveInteger(args['max-plies'] ?? MAX_PLIES, 'max-plies');
const outputPath = resolve(args.output ?? OUTPUT_PATH);
const batchSeed = args.seed ?? RANDOM_SEED ?? randomBytes(32).toString('hex');
if (!/^[a-zA-Z0-9._-]{1,128}$/.test(batchSeed)) throw new Error('--seed must be 1–128 letters, digits, dots, underscores or hyphens');

const batchStarted = performance.now();
const elapsed = () => performance.now() - batchStarted;
const seconds = ms => `${(ms / 1000).toFixed(1)}s`;
const deriveSeed = (seed, label) => createHmac('sha256', seed).update(label).digest('hex');

// Buffer eight independent 32-bit draws per hash; only the derived stream
// is passed into the AI. The game seed and opening stream stay with the referee.
function randomStream(seed, label) {
  const key = deriveSeed(seed, label);
  let counter = 0, block, offset = 32;
  return () => {
    if (offset === 32) {
      block = createHash('sha256').update(key).update(String(counter++)).digest();
      offset = 0;
    }
    const value = block.readUInt32BE(offset);
    offset += 4;
    return value / 2**32;
  };
}

// Compile only the headless entry, in memory, using the project's Vite toolchain.
const compiled = await build({
  configFile: false,
  envFile: false,
  logLevel: 'error',
  define: {__SCHRODINGER_BUILD__: JSON.stringify(buildProvenance().identity)},
  build: {ssr: fileURLToPath(new URL('./selfPlay.ts', import.meta.url)), write: false, minify: false},
});
const [{code}] = compiled.output.filter(item => item.type === 'chunk' && item.isEntry);
const {playSelfPlayGame, buildGameExport, searchConfiguration} =
  await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);

const stats = {games: 0, white: 0, black: 0, draws: 0, incomplete: 0, plies: 0, depth: 0, ms: 0, fallbacks: 0};
function progress(current, detail) {
  const eta = stats.games ? seconds(elapsed() / stats.games * (gameCount - stats.games)) : '—';
  console.log(`Game ${current}/${gameCount} ${detail} | ${stats.games} recorded | White ${stats.white}, Black ${stats.black}, draws ${stats.draws}, incomplete ${stats.incomplete} | elapsed ${seconds(elapsed())}, ETA ${eta}`);
}

const average = (total, count) => count ? (total / count).toFixed(2) : '—';
function batchSummary() {
  return [
    '## Batch Summary', '',
    `- Total games recorded: ${stats.games} / ${gameCount} requested`,
    `- White wins: ${stats.white} | Black wins: ${stats.black} | Draws: ${stats.draws} | Incomplete: ${stats.incomplete}`,
    `- Average game length: ${average(stats.plies, stats.games)} plies (includes incomplete games)`,
    `- Average completed search depth: ${average(stats.depth, stats.plies)}`,
    `- Average computation time per executed move: ${average(stats.ms, stats.plies)} ms (engine call wall time)`,
    `- Fallback frequency: ${stats.fallbacks} / ${stats.plies} executed moves (${stats.plies ? `${average(stats.fallbacks * 100, stats.plies)}%` : '—'})`,
    `- Total execution time: ${seconds(elapsed())}`, '',
  ].join('\n');
}

let interrupted = false;
for (const [signal, exitCode] of [['SIGINT', 130], ['SIGTERM', 143]]) {
  process.on(signal, () => {
    interrupted = true;
    process.exitCode = exitCode;
  });
}

mkdirSync(dirname(outputPath), {recursive: true});
const output = openSync(outputPath, 'wx');
const write = markdown => {
  writeFileSync(output, markdown, 'utf8');
  fsyncSync(output);
};
const configuration = `${searchConfiguration} ${process.version} on ${process.platform}/${process.arch}; maximum ${maxPlies} plies`;
console.log(`Writing ${outputPath} (batch seed ${batchSeed})`);
try {
  write(`# Schrödinger's Chess — Self-Play Batch\n\n- Batch seed: ${batchSeed}\n- Games requested: ${gameCount}\n- Engine configuration: ${configuration}\n\n`);
  for (let gameNumber = 1; gameNumber <= gameCount && !interrupted; gameNumber++) {
    const seed = deriveSeed(batchSeed, `game-${gameNumber}`);
    const started = performance.now();
    let lastProgress = started;
    progress(gameNumber, 'starting');
    const {state, endReason, telemetry, explanations} = await playSelfPlayGame({
      openingRandom: randomStream(seed, 'opening'),
      searchRandom: {white: randomStream(seed, 'search-white'), black: randomStream(seed, 'search-black')},
      maxPlies,
      async beforePly(ply) {
        await setImmediate();
        if (performance.now() - lastProgress >= 15_000) {
          progress(gameNumber, `ply ${ply}`);
          lastProgress = performance.now();
        }
        return !interrupted;
      },
    });

    write(`---\n\n${buildGameExport(state, {
      selfPlay: {gameNumber, seed, endReason, elapsedMs: performance.now() - started, configuration},
      telemetry, explanations,
    })}\n`);
    const outcome = state.status === 'over' ? state.winner ?? 'draws' : 'incomplete';
    stats.games++;
    stats[outcome]++;
    stats.plies += state.history.length;
    for (const report of telemetry) {
      if (!report.selectedMove) continue;
      stats.depth += report.completedDepth;
      stats.ms += report.computationMs;
      stats.fallbacks += Number(report.source?.endsWith('_FALLBACK') ?? false);
    }
    progress(gameNumber, endReason ?? state.reason ?? 'finished');
  }
} finally {
  try {
    write(`---\n\n${batchSummary()}`);
  } finally {
    closeSync(output);
  }
}
