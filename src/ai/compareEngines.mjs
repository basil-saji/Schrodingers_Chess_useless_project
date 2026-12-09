// Run from the repository root: node --expose-gc src/ai/compareEngines.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

const baselineRef = process.argv[2] ?? 'cdf2354';
const budgets = (process.argv[3] ?? '80,450').split(',').map(Number);
const plies = Number(process.argv[4] ?? 20);
const seeds = (process.argv[5] ?? '8,29,137,282').split(',').map(Number);
const ablation = process.argv.includes('--no-planner');
const fullInformationReference = process.argv.includes('--reference');
const seed = (value) => () => ((value = (Math.imul(value, 1664525) + 1013904223) >>> 0) / 2 ** 32);
const other = (side) => side === 'white' ? 'black' : 'white';
const load = (source) => import('data:text/javascript;base64,' + Buffer.from(ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
}).outputText).toString('base64'));
const current = await load(readFileSync(new URL('../game/engine.ts', import.meta.url), 'utf8'));
const baseline = await load(execFileSync('git', ['show', `${baselineRef}:src/game/engine.ts`], { encoding: 'utf8' }));
const engines = { baseline, current };

function initialBeliefs(game, engine, side) {
  return engine.createBeliefs(engine.toPublicState(game, side), side);
}

function describe(scores) {
  const ordered = [...scores].sort((a, b) => a - b);
  const percentile = (p) => ordered[Math.max(0, Math.ceil(p * ordered.length) - 1)] ?? 0;
  return { mean: scores.reduce((sum, score) => sum + score, 0) / Math.max(1, scores.length), p50: percentile(0.5), p95: percentile(0.95) };
}

for (const timeBudgetMs of budgets) {
  globalThis.gc?.();
  const games=[];
  const observations={ baseline:[], current:[] };
  for (const boardSeed of seeds) for (const currentSide of ['white','black']) {
    const teams = { [currentSide]: 'current', [other(currentSide)]: 'baseline' };
    let game = current.createGame(seed(boardSeed));
    const beliefs = Object.fromEntries(['white','black'].map(side => [side,initialBeliefs(game,engines[teams[side]],side)]));
    const posterior={ particles:[] };
    for (let ply=0; ply<plies && game.status==='playing'; ply++) {
      const side=game.turn, observer=other(side), team=teams[side], engine=engines[team], opponent=engines[teams[observer]];
      const view=engine.toPublicState(game,side);
      const input=fullInformationReference&&team==='baseline'
        ?{...view,pieces:game.pieces,castling:game.castling}:view;
      const start=performance.now(), cpu=process.cpuUsage();
      const heapBefore=process.memoryUsage().heapUsed;
      const report=await engine.chooseAiMoveReport(input,beliefs[side],{
        timeBudgetMs,random:seed(boardSeed*4099+ply+1),posterior:team==='current'?posterior:undefined,
        planning:team==='current'&&ablation?false:undefined,
      });
      const elapsed=performance.now()-start, used=process.cpuUsage(cpu);
      const heapDelta=(process.memoryUsage().heapUsed-heapBefore)/1024;
      const result=current.applyAiIntent(game,view,report.finalCandidateScores.map(item=>item.move));
      const next=result?.next;
      observations[team].push({ elapsed, cpu:(used.user+used.system)/1000, heapDelta, nodes:report.nodes+report.quiescenceNodes,
        completed:Number(report.completedDepth>0), fallback:Number(!result||result.fallback),
        overBudget:Number(elapsed>timeBudgetMs+20) });
      if(!next) break;
      beliefs[observer]=opponent.updateBeliefs(beliefs[observer],opponent.toPublicState(game,observer),opponent.toPublicState(next,observer));
      game=next;
    }
    const result=game.status==='playing'?'unfinished':game.winner?teams[game.winner]:'draw';
    games.push({seed:boardSeed,currentSide,plies:game.history.length,result,reason:game.reason});
  }
  const summary=Object.fromEntries(Object.entries(observations).map(([team,rows])=>[
    team,Object.fromEntries(['elapsed','cpu','heapDelta','nodes','completed','fallback','overBudget'].map(key=>[key,describe(rows.map(row=>row[key]))])),
  ]));
  console.log(JSON.stringify({ baselineRef,timeBudgetMs,plies,ablation,fullInformationReference,summary,games }));
}
