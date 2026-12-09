// From the repository root: node src/ai/compareEngines.mjs 92682ff,cdf2354 80,1800 0 8,29
// A ply cap of 0 runs to a rules result. Run tactical fixtures with --tactics-only.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { availableParallelism } from 'node:os';
import { performance } from 'node:perf_hooks';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import ts from 'typescript';

const positional = process.argv.slice(2).filter(arg => !arg.startsWith('--'));
const positive = (value, label, allowZero=false) => {
  if (!Number.isFinite(value) || value < (allowZero ? 0 : 1)) throw new Error('Invalid '+label);
  return value;
};
const flag = (name, fallback) => process.argv.find(arg => arg.startsWith('--'+name+'='))?.split('=')[1] ?? fallback;
const settings = isMainThread ? {
  refs: (positional[0]??'92682ff,cdf2354').split(','),
  budgets: (positional[1]??'80,1800').split(',').map(value=>positive(Number(value),'budget')),
  plies: Math.floor(positive(Number(positional[2]??0),'ply cap',true)),
  seeds: (positional[3]??'8,29,137,282').split(',').map(value=>positive(Number(value),'seed',true)),
  jobs: Math.floor(Math.min(4,Math.max(1,availableParallelism()-1),positive(Number(flag('workers',1)),'workers'))),
  wallMs:positive(Number(flag('wall-ms',600000)),'wall limit'),
  memoryMb:positive(Number(flag('memory-mb',128)),'worker memory cap'),
  memoryCapped:flag('memory-mb',undefined)!==undefined,
  ablation:new Set((flag('ablate',process.argv.includes('--no-planner')?'planning':'')).split(',').filter(Boolean)),
  reference:process.argv.includes('--reference'), tacticalOnly:process.argv.includes('--tactics-only'),
  resume:flag('resume',null),
  quality:process.argv.includes('--quality'), chosenTactics:process.argv.includes('--tactics')||process.argv.includes('--tactics-only'),
  rootPolicy:flag('root-policy',null),directed:process.argv.includes('--threat-directed'),
  terminalValidation:flag('terminal-validation',null),
  baselineExpectedThreat:process.argv.includes('--baseline-expected-threat'),
  matchBeliefReuse:process.argv.includes('--match-belief-reuse'),
} : workerData.settings;
const load = source => import('data:text/javascript;base64,'+Buffer.from(ts.transpileModule(source,{
  compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext},
}).outputText).toString('base64'));
const currentSource=readFileSync(new URL('../game/engine.ts',import.meta.url),'utf8');
const current = await load(currentSource);
const engineId=createHash('sha256').update(currentSource).digest('hex');
const references=Object.fromEntries(settings.refs.map(ref=>[ref,
  execFileSync('git',['rev-parse','--verify',ref+'^{commit}'],{encoding:'utf8'}).trim()]));
const baselines = Object.fromEntries(await Promise.all(settings.refs.map(async ref=>[ref,await load(
  execFileSync('git',['show',references[ref]+':src/game/engine.ts'],{encoding:'utf8'}))])));
const rand=n=>()=>((n=(Math.imul(n,1664525)+1013904223)>>>0)/2**32);
const other=side=>side==='white'?'black':'white';
const values={pawn:100,knight:320,bishop:330,rook:500,queen:900,king:1000000};
const material=(game,side)=>game.pieces.reduce((sum,piece)=>sum+(piece.power==='king'?0:values[piece.power]*(piece.side===side?1:-1)),0);
const battlefieldScore=(game,side)=>game.status==='over'?(game.winner?(game.winner===side?1e6:-1e6):0):material(game,side);
const nowCpu=()=>process.threadCpuUsage?.()??(settings.jobs===1?process.cpuUsage():undefined);
const elapsedCpu=start=>{
  if(!start) return;
  const end=nowCpu();
  return (end.user-start.user+end.system-start.system)/1000;
};
const options=(budget,random,posterior,advanced)=>({
  timeBudgetMs:budget,random,planning:advanced&&settings.ablation.has('planning')?false:undefined,
  posterior:(advanced&&!settings.ablation.has('belief')||!advanced&&(settings.baselineExpectedThreat||settings.matchBeliefReuse))?posterior:undefined,
  rootSelection:advanced&&settings.ablation.has('root')?'full':undefined,
  quietChecks:advanced&&settings.ablation.has('quiescence')?false:undefined,
  fullLeafEvaluation:advanced&&settings.ablation.has('evaluation')?true:undefined,
  graceMs:advanced&&settings.ablation.has('grace')?0:undefined,
  experimentalRootPolicy:advanced?settings.rootPolicy??undefined:settings.baselineExpectedThreat?'expected':undefined,
  threatDirected:advanced?settings.directed:settings.baselineExpectedThreat,
  experimentalTerminalValidation:advanced?settings.terminalValidation??undefined:undefined,
});
function describe(scores) {
  if(!scores.length) return null;
  const ordered=[...scores].sort((a,b)=>a-b);
  const percentile=p=>ordered[Math.ceil(p*ordered.length)-1];
  return {mean:scores.reduce((a,b)=>a+b,0)/scores.length,p50:percentile(.5),p95:percentile(.95),p99:percentile(.99),max:ordered.at(-1)};
}
function replyLoss(position,side) {
  const base=battlefieldScore(position,side);
  if(position.status==='over') return 0;
  let worst=0;
  for(const reply of current.allLegalMoves(position,position.turn)) {
    const next=current.applyMove(position,reply);
    if(next.winner&&next.winner!==side) return 1e6;
    if(!next.lastMove?.capturedPieceId) continue;
    let best=battlefieldScore(next,side);
    if(next.status==='playing') for(const defense of current.allLegalMoves(next,side)) {
      if(defense.to.row!==reply.to.row||defense.to.col!==reply.to.col) continue;
      best=Math.max(best,battlefieldScore(current.applyMove(next,defense),side));
    }
    worst=Math.max(worst,base-best);
  }
  return worst;
}
async function play({ref,budget,seed,advancedSide,deadline}) {
  const sides={[advancedSide]:'current',[other(advancedSide)]:'baseline'};
  const engines={baseline:baselines[ref],current};
  let game=current.createGame(rand(seed));
  const beliefs=Object.fromEntries(['white','black'].map(side=>{
    const engine=engines[sides[side]];
    return [side,engine.createBeliefs(engine.toPublicState(game,side),side)];
  }));
  const posterior={baseline:{particles:[]},current:{particles:[]}}, measurements={baseline:[],current:[]};
  let reason;
  while(game.status==='playing') {
    const ply=game.history.length;
    if(settings.plies&&ply>=settings.plies) {reason='ply cap';break;}
    if(Date.now()>=deadline) {reason='wall limit';break;}
    const side=game.turn, observer=other(side), team=sides[side], engine=engines[team], opponent=engines[sides[observer]];
    const view=engine.toPublicState(game,side);
    const input=settings.reference&&team==='baseline'?{...view,pieces:game.pieces,castling:game.castling}:view;
    const start=performance.now(), cpu=nowCpu(), heap=process.memoryUsage().heapUsed;
    const report=await engine.chooseAiMoveReport(input,beliefs[side],options(budget,rand(seed*4099+ply+1),posterior[team],team==='current'));
    const result=current.applyAiIntent(game,view,report.finalCandidateScores.map(item=>item.move));
    const next=result?.next;
    const elapsed=performance.now()-start;
    const row={elapsed,cpu:elapsedCpu(cpu),heapDeltaKb:(process.memoryUsage().heapUsed-heap)/1024,
      nodes:report.nodes+report.quiescenceNodes,depth:report.completedDepth,fallback:Number(!result||result.fallback),
      softOverrunMs:Math.max(0,elapsed-budget),hardFailure:Number(!!report.hardFailure||elapsed>budget+115),
      graceCompleted:Number(!!report.graceCompletedLayer),graceChangedMove:Number(!!report.graceChangedMove)};
    if(settings.quality&&next) {
      const loss=replyLoss(next,side);
      row.avoidableExposure=0;
      if(loss>=500) {
        const save=current.allLegalMoves(game,side).some(intent=>replyLoss(current.applyMove(game,intent),side)<Math.min(500,loss));
        row.avoidableExposure=Number(save);
      }
    }
    measurements[team].push(row);
    if(!next) {reason='no accepted intent';break;}
    beliefs[observer]=opponent.updateBeliefs(beliefs[observer],opponent.toPublicState(game,observer),opponent.toPublicState(next,observer));
    game=next;
  }
  return {ref,budget,seed,advancedSide,plies:game.history.length,measurements,
    result:game.status==='playing'?'unfinished':game.winner?sides[game.winner]:'draw',reason:game.reason??reason,
    finalMaterial:material(game,advancedSide)};
}
function piece(id,side,power,rank,file){
  const square={row:rank,col:file};
  return {id,side,power,visual:'pawn',square,initialSquare:square,hasMoved:true};
}
function sparse(pieces) {
  return {pieces,turn:'black',history:[],status:'playing',moveNumber:1,castling:{
    white:{queenSide:false,kingSide:false},black:{queenSide:false,kingSide:false},
  }};
}
const black=(power,row,col)=>piece('b'+row+col,'black',power,row,col);
const white=(power,row,col)=>piece('w'+row+col,'white',power,row,col);
function verifiesWin(game,side,plies) {
  if(game.status==='over') return game.winner===side;
  if(!plies) return false;
  const moves=current.allLegalMoves(game,game.turn);
  const leadsToWin=move=>verifiesWin(current.applyMove(game,move),side,plies-1);
  return moves.length>0&&(game.turn===side?moves.some(leadsToWin):moves.every(leadsToWin));
}
async function tactics(ref,budget) {
  const fixtures=[
    {name:'quiet major-piece escape',game:sparse([black('king',0,0),black('queen',3,3),white('rook',3,7),white('king',4,7)]),
      valid:next=>next.status==='playing'&&replyLoss(next,'black')<500},
    {name:'defended sacrifice',game:sparse([black('king',7,4),black('queen',2,2),black('rook',5,4),black('bishop',5,0),
      white('king',3,7),white('queen',2,4),white('rook',2,7),white('bishop',4,2),white('knight',1,4)]),
      valid:next=>replyLoss(next,'black')<500},
    {name:'avoid mate bait',game:sparse([black('king',0,0),black('rook',0,7),white('king',2,2),white('queen',2,1),white('knight',7,7)]),
      valid:next=>replyLoss(next,'black')<1e6},
    {name:'avoid promotion stalemate',game:sparse([black('king',3,0),black('pawn',6,1),white('king',5,0)]),
      valid:next=>next.status==='playing'&&next.lastMove?.promotion==='rook'},
    {name:'convert mate in five',game:sparse([black('king',3,3),black('queen',6,4),white('king',7,7)]),
      valid:next=>verifiesWin(next,'black',4)},
  ];
  const output=[];
  for(const {name,game,valid} of fixtures) for(const [team,engine] of Object.entries({baseline:baselines[ref],current})) {
    const view=engine.toPublicState(game,'black');
    const observed=engine.createBeliefs(view,'black');
    for(const unit of game.pieces) if(unit.side==='white') observed[unit.id]=[unit.power];
    const report=await engine.chooseAiMoveReport(view,observed,options(budget,rand(42),{particles:[]},team==='current'));
    const applied=current.applyAiIntent(game,view,report.finalCandidateScores.map(candidate=>candidate.move));
    output.push({name,team,pass:!!applied&&valid(applied.next),elapsed:report.elapsedMs,depth:report.completedDepth,
      source:report.source,move:applied?.next.lastMove});
  }
  return output;
}
function summarize(games) {
  const results=games.map(({measurements,...summary})=>summary);
  const pairs=new Map();
  for(const game of results) {
    const pair=pairs.get(game.seed)??[];
    pair.push(game.result);
    pairs.set(game.seed,pair);
  }
  const completed=[...pairs.values()].filter(pair=>pair.length===2&&pair.every(result=>result!=='unfinished'));
  const point=result=>result==='current'?1:result==='draw'?.5:0;
  const pairScores=completed.map(pair=>pair.reduce((sum,result)=>sum+point(result),0)/2);
  let pairedScore95=null;
  if(pairScores.length>=4) {
    const random=rand(2641);
    const resamples=Array.from({length:2000},()=>pairScores.reduce(sum=>
      sum+pairScores[Math.floor(random()*pairScores.length)],0)/pairScores.length).sort((a,b)=>a-b);
    pairedScore95=[resamples[49],resamples[1949]];
  }
  const metrics=Object.fromEntries(['baseline','current'].map(team=>{
    const rows=games.flatMap(game=>game.measurements[team]);
    const fields=['elapsed','cpu','heapDeltaKb','nodes','depth','fallback','softOverrunMs','hardFailure',
      'graceCompleted','graceChangedMove','avoidableExposure'];
    return [team,Object.fromEntries(fields.map(field=>[field,describe(rows.map(row=>row[field]).filter(Number.isFinite))]))];
  }));
  return {games:results,metrics,completedPairs:completed.length,pairedScore:describe(pairScores),pairedScore95};
}
if(!isMainThread) {
  for(const task of workerData.tasks) parentPort.postMessage(await play(task));
} else for(const ref of settings.refs) for(const budget of settings.budgets) {
  const checkpoint=(game)=>JSON.stringify([engineId,references[game.ref],game.budget,game.seed,game.advancedSide,
    settings.plies,settings.reference,settings.quality,[...settings.ablation].sort(),settings.jobs,
    settings.memoryCapped?settings.memoryMb:null,settings.rootPolicy,settings.directed,settings.terminalValidation,settings.baselineExpectedThreat,
    settings.matchBeliefReuse]);
  const saved=new Map(settings.resume&&existsSync(settings.resume)?readFileSync(settings.resume,'utf8').trim().split(/\r?\n/)
    .filter(Boolean).map(line=>{const row=JSON.parse(line);return [row.key,row.game];}):[]);
  const games=[];
  const collect=game=>{
    games.push(game);
    if(settings.resume&&game.result!=='unfinished') appendFileSync(settings.resume,JSON.stringify({key:checkpoint(game),game})+'\n');
  };
  if(!settings.tacticalOnly) {
    const deadline=Date.now()+settings.wallMs;
    const tasks=settings.seeds.flatMap(seed=>['white','black'].map(advancedSide=>({ref,budget,seed,advancedSide,deadline})))
      .filter(task=>{
        const existing=saved.get(checkpoint(task));
        if(existing) games.push(existing);
        return !existing;
      });
    if(settings.jobs===1&&!settings.memoryCapped) {
      for(const task of tasks) collect(await play(task));
    } else {
      await Promise.all(Array.from({length:settings.jobs},(_,index)=>new Promise((resolve,reject)=>{
        const worker=new Worker(new URL(import.meta.url),{workerData:{settings,tasks:tasks.filter((_,order)=>order%settings.jobs===index)},
          resourceLimits:{maxOldGenerationSizeMb:settings.memoryMb},execArgv:[]});
        worker.on('message',collect);
        worker.on('error',reject);
        worker.on('exit',code=>code===0?resolve():reject(new Error('Benchmark worker exited '+code)));
      })));
    }
  }
  const result=summarize(games);
  if(settings.chosenTactics) result.tactics=await tactics(ref,budget);
  console.log(JSON.stringify({ref,baselineCommit:references[ref],engineHash:engineId,budget,workers:settings.jobs,ablation:[...settings.ablation],
    rootPolicy:settings.rootPolicy,threatDirected:settings.directed,terminalValidation:settings.terminalValidation,
    baselineExpectedThreat:settings.baselineExpectedThreat,matchBeliefReuse:settings.matchBeliefReuse,...result}));
}
