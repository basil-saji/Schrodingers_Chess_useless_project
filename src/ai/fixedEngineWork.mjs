// Run from src or the repository root: node src/ai/fixedEngineWork.mjs 463e3eb
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const [reference='463e3eb',trials='5',active='working']=process.argv.slice(2);
const sourceFor=ref=>ref==='working'?readFileSync(new URL('../game/engine.ts',import.meta.url),'utf8'):
  execFileSync('git',['show',`${ref}:src/game/engine.ts`],{encoding:'utf8'});
const baselineSource=sourceFor(reference), activeSource=sourceFor(active);
const load=source=>import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},
}).outputText).toString('base64'));
const hash=source=>createHash('sha256').update(source.replaceAll('\r\n','\n')).digest('hex');
const engines={baseline:await load(baselineSource),working:await load(activeSource)};
const randomFor=seed=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
const samples=[8,29,137,282,3817,6911,17359,29717].flatMap(seed=>{
  const random=randomFor(seed), engine=engines.baseline;
  let state=engine.createGame(random);
  const positions=[];
  for(let ply=0;state.status==='playing'&&ply<=54;ply++) {
    if(ply===0||ply===24||ply===54) positions.push([seed,ply,state]);
    const moves=engine.allLegalMoves(state,state.turn);
    state=engine.applyMove(state,moves[Math.floor(random()*moves.length)]);
  }
  return positions;
});

function rules(engine) {
  const digest=createHash('sha256');
  let moves=0;
  function visit(state,depth) {
    digest.update(`${engine.positionHash(state)} ${state.reason??''}\n`);
    if(!depth||state.status==='over') return;
    for(const move of engine.allLegalMoves(state,state.turn)) {
      moves++;
      digest.update(engine.moveKey(move));
      visit(engine.applyMove(state,move),depth-1);
    }
  }
  for(const [, , position] of samples) visit(structuredClone(position),2);
  return {moves,digest:digest.digest('hex')};
}

function search(engine) {
  const telemetry={nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0};
  const scores=samples.filter(([,ply])=>ply>0).map(([seed,ply,position])=>{
    const context={deadline:Infinity,table:new Map(),timedOut:false,aiSide:position.turn,
      killers:new Map(),history:new Map(),telemetry};
    return [seed,ply,engine.search(structuredClone(position),2,-Infinity,Infinity,context)];
  });
  return {telemetry,scores};
}

const output={reference,active,baselineHash:hash(baselineSource),workingHash:hash(activeSource),node:process.version,positions:samples.length,rules:[],search:[]};
const measure=(run,engine)=>{
  global.gc?.();
  const heap=process.memoryUsage().heapUsed, start=performance.now(), cpu=process.cpuUsage();
  const result=run(engine);
  const ms=performance.now()-start, used=process.cpuUsage(cpu);
  const heapDeltaBytes=process.memoryUsage().heapUsed-heap;
  global.gc?.();
  return {ms,cpuMs:(used.user+used.system)/1000,heapDeltaBytes,
    retainedBytes:global.gc?process.memoryUsage().heapUsed-heap:undefined,result};
};
for(const run of [rules,search]) {
  for(const engine of Object.values(engines)) run(engine);
  for(let trial=0;trial<Number(trials);trial++) {
    const measured=Object.fromEntries((trial%2?['working','baseline']:['baseline','working']).map(name=>[name,measure(run,engines[name])]));
    if(run===rules) assert.deepEqual(measured.baseline.result,measured.working.result);
    output[run.name].push(measured);
  }
}
console.log(JSON.stringify(output));
