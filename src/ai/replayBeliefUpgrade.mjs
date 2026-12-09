import {execFileSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {loadEngineSource} from './loadEngineSource.mjs';

const [path, reference='3dbb533', budgetArg='1800'] = process.argv.slice(2);
if (!path) throw new Error('Usage: node ai/replayBeliefUpgrade.mjs <self-play markdown> [baseline ref] [budget ms]');
const budget = Number(budgetArg);
const raw = readFileSync(new URL('../game/engine.ts',import.meta.url),'utf8');
const baseline = await loadEngineSource(execFileSync('git',['show',`${reference}:src/game/engine.ts`],{encoding:'utf8'}),reference);
const current = await loadEngineSource(raw+'\nexport {immediateReplyLoss};');
const seedFor = seed => () => ((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
const square = key => ({row:8-Number(key[1]),col:'ABCDEFGH'.indexOf(key[0])});
const label = ({row,col}) => 'ABCDEFGH'[col]+(8-row);
const format = move => move ? label(move.from)+'-'+label(move.to)+(move.promotion?'='+move.promotion:'') : null;
const ref = engine => ({engine, beliefs:{}});
const active = {baseline:ref(baseline), current:ref(current)};
const started = performance.now();
const result = [];

for (const number of [14,16]) {
  const game = readFileSync(path,'utf8').split(/^# .* — Game (\d+)\r?$/m);
  const header = game.findIndex((numberText,index)=>index%2===1&&Number(numberText)===number);
  if (header<0) throw new Error(`Missing game ${number}`);
  const section = game[header+1];
  const mapping = section.split('## Move History')[0];
  const moves = section.split('## Move History')[1].split(/^## /m)[0];
  const powers = new Map(Array.from(mapping.matchAll(/^(White|Black) \| ([A-H][1-8]) \| (\w+) \| (\w+)\r?$/gm),
    ([, side, at, visual, power]) => [side.toLowerCase()+at,{visual:visual.toLowerCase(),power:power.toLowerCase()}]));
  if (powers.size!==32) throw new Error(`Malformed mapping in game ${number}`);
  const intents = Array.from(moves.matchAll(/^\d+ \| (?:White|Black) \| [A-H][1-8] \| ([A-H][1-8]) → ([A-H][1-8])(.*)$/gm),
    ([,from,to,events])=>({from:square(from),to:square(to),promotion:events.match(/Promotion to (\w+)/)?.[1].toLowerCase()}));
  const seeded = current.createGame(seedFor(number));
  const pieces = seeded.pieces.map(piece=>({...piece,...powers.get(piece.side+label(piece.square))}));
  let position={...seeded,pieces,initialPieces:structuredClone(pieces),positionCounts:undefined};
  position.checkHistory=[current.inCheck(position,'white')];
  for (const {engine,beliefs} of Object.values(active)) for (const side of ['white','black']) {
    beliefs[side]=engine.createBeliefs(engine.toPublicState(position,side),side);
  }

  const probe = (engine, beliefs, before, rng) => {
    const view=engine.toPublicState(before,before.turn);
    return engine.chooseAiMoveReport(view,beliefs,{timeBudgetMs:budget,random:rng,diagnostics:true})
      .then(report=>{
        const accepted=engine.applyAiIntent(before,view,report.finalCandidateScores.map(candidate=>candidate.move));
        return {report, move:accepted?.next.lastMove,
          loss:accepted?.next.status==='playing'?current.immediateReplyLoss(accepted.next):null};
      });
  };
  let cases=0;
  for (const [index,intent] of intents.entries()) {
    const next=current.applyMove(position,intent);
    if (!next) throw new Error(`Game ${number}, ply ${index+1}: illegal export move`);
    const following=intents[index+1];
    const reply=following && next.status==='playing' ? current.applyMove(next,following) : null;
    const queen=reply?.lastMove?.capturedPieceId&&next.pieces.find(piece=>piece.id===reply.lastMove.capturedPieceId&&piece.power==='queen');
    if (queen && cases<4) {
      cases++;
      const view=current.toPublicState(position,position.turn);
      const actualAttacker=next.pieces.find(piece=>piece.id===reply.lastMove.pieceId);
      const threats=current.inspectPublicThreats(view,active.current.beliefs[position.turn],intent);
      const matched=threats.find(threat=>threat.id===actualAttacker?.id&&threat.power===actualAttacker?.power&&threat.target===queen.id);
      const row={game:number,ply:index+1,loggedMove:format(intent),queenCapture:format(following),
        attackerPower:actualAttacker?.power, detectedMarginal:matched?.marginal??0};
      for (const [name,{engine,beliefs}] of Object.entries(active)) {
        const heap=process.memoryUsage().heapUsed;
        const {report,move,loss}=await probe(engine,beliefs[position.turn],position,seedFor(3100+index));
        row[name]={move:format(move),loss,ms:Math.round(report.elapsedMs),depth:report.completedDepth,
          heapDeltaKiB:Math.round((process.memoryUsage().heapUsed-heap)/1024),
          beliefStageMs:report.stages?.belief,inferenceMs:report.diagnostics?.belief?.inferenceMs,
          samplingMs:report.diagnostics?.belief?.samplingMs,threatMs:report.diagnostics?.belief?.threatMs,worlds:report.distinctWorlds};
      }
      result.push(row);
    }
    for (const {engine,beliefs} of Object.values(active)) for (const side of ['white','black']) {
      beliefs[side]=engine.updateBeliefs(beliefs[side],engine.toPublicState(position,side),engine.toPublicState(next,side));
    }
    position=next;
  }
}
console.log(JSON.stringify({reference,budget,elapsedMs:Math.round(performance.now()-started),cases:result},null,2));
