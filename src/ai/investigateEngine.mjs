// From the repo root. See ENGINE_INVESTIGATION.md for the replay and experiment commands.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { Session } from 'node:inspector';
import { PerformanceObserver, performance } from 'node:perf_hooks';
import { basename } from 'node:path';
import ts from 'typescript';

const fixturePath=new URL('./investigation-fixtures.json',import.meta.url);
const enginePath=new URL('../game/engine.ts',import.meta.url);
const option=(name,fallback)=>process.argv.find(arg=>arg.startsWith('--'+name+'='))?.slice(name.length+3)??fallback;
const seedFor=start=>()=>((start=(Math.imul(start,1664525)+1013904223)>>>0)/2**32);
const squares='abcdefgh';
const sq=text=>({row:8-Number(text[1]),col:squares.indexOf(text[0].toLowerCase())});
const label=({row,col})=>squares[col]+(8-row);
const moveLabel=move=>move?label(move.from)+'-'+label(move.to)+(move.promotion?'='+move.promotion:''):null;
const other=side=>side==='white'?'black':'white';
const targeted={ '08-49-19':[5,13,79], '08-54-03':[2,4,12,16,24,26,36], '09-00-17':[1,5,7,67,79,99,119,139,141,145] };
const values={pawn:100,knight:320,bishop:330,rook:500,queen:900,king:20000};
const sanitizeNumber=value=>Number.isFinite(value)?value:null;
const debugExports='\nexport { immediateReplyLoss, worldFromPublic, attacksFrom, materialEdge, robustScore, gamePhase, basePositionScore, promotionUrgency, mopUpBonus, mobilityScore, kingSafety };';
const legacyDebugExports='\nexport { immediateReplyLoss };';
const srcFor=ref=>ref==='working'?readFileSync(enginePath,'utf8'):execFileSync('git',['show',ref+':src/game/engine.ts'],{encoding:'utf8'});
function alter(source,mode) {
  const replacements={
    'no-pvs':['const scout=context.pvs!==false','const scout=false'],
    'no-aspiration':[/const window=depth>=2[^\n]+/,'const window=Infinity;'],
    'no-tt':['const cached=context.table.get(cacheKey);','const cached=undefined;'],
    'no-order':['.sort((a,b)=>b.order-a.order);','.sort(()=>0);'],
    'copy-transcript':['applyGeneratedMove(state,move,undefined,false)!','applyGeneratedMove(state,move,undefined,true)!'],
  };
  if(mode==='no-extensions') return source.replace(/const extend=depth===1[^\n]+/,'const extend=0;').replace('const tactical=depth>=2&&','const tactical=false&&');
  if(mode==='bounded-mate') return source.replace('function robustScore(scores:number[]):number {',
    'function robustScore(scores:number[]):number { if (!scores.every(score=>score>=990000)&&!scores.every(score=>score<=-990000)) scores=scores.map(score=>Math.max(-3000,Math.min(3000,score)));');
  if(mode==='no-tt') return source.replace(...replacements[mode]).replace('if(!context.timedOut&&(!cached||cached.depth<=depth)){','if(false){');
  if(mode==='no-order') return source.replaceAll(...replacements[mode]);
  if(replacements[mode]) {
    if(source.replace(...replacements[mode])===source) throw Error('Ablation pattern no longer matches '+mode);
    return source.replace(...replacements[mode]);
  }
  return source;
}
async function engine(ref='working',mode='default') {
  const source=alter(srcFor(ref),mode);
  const debug=source.includes('function basePositionScore')?debugExports:legacyDebugExports;
  const javascript=ts.transpileModule(source+debug,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText;
  return import('data:text/javascript;base64,'+Buffer.from(javascript).toString('base64'));
}
function importExport(path) {
  const body=readFileSync(path,'utf8');
  const id=/\d{4}-\d\d-\d\d-(\d\d-\d\d-\d\d)/.exec(basename(path))?.[1];
  if(!targeted[id]) throw Error('Unrecognized fixture '+basename(path));
  const mapping=body.split('## Piece Mapping')[1].split('## Move History')[0].split(/\r?\n/).flatMap(line=>{
    const m=/^(Black|White) \| ([A-H][1-8]) \| (\w+) \| (\w+)$/.exec(line);
    return m?[[m[1][0].toLowerCase(),m[2].toLowerCase(),m[3].toLowerCase(),m[4].toLowerCase()]]:[];
  });
  const moves=body.split('## Move History')[1].split('## AI Search Telemetry')[0].split(/\r?\n/).flatMap(line=>{
    const m=/^(\d+) \| (Black|White) \| (\S+) \| ([A-H][1-8]) → ([A-H][1-8])(?: \| (.*))?$/.exec(line);
    if(!m) return [];
    return [[m[4].toLowerCase(),m[5].toLowerCase(),/Promotion to (\w+)/.exec(m[6]??'')?.[1].toLowerCase()??null,
      /Captured (Black|White) ([A-H][1-8])/.exec(m[6]??'')?.slice(1).map(x=>x.toLowerCase()).join(' ')??null]];
  });
  const telemetry=body.split('## AI Search Telemetry')[1].split('## AI Move Explanations')[0];
  const named=telemetry.includes('Main/Q/Mate');
  const rows=telemetry.split(/\r?\n/).flatMap(line=>{
    if(!/^\d+ \|/.test(line)) return [];
    const fields=line.split(' | ');
    if(!named) return [{ply:+fields[0],depth:+fields[1],main:+fields[2],q:+fields[3],roots:+fields[6]}];
    const [depth,attempted]=fields[3].split('/').map(Number), [main,q,mate]=fields[4].split('/').map(Number);
    return [{ply:+fields[0],source:fields[1],termination:fields[2],depth,attempted,main,q,mate,ms:+fields[8],
      roots:Number(fields[6].split('/')[0]),tt:fields[5].split('/').map(Number)}];
  });
  const details=Object.fromEntries(Object.entries(Object.fromEntries(telemetry.split(/\r?\n/).map((line,index,lines)=>[
    /^([0-9]+) \|/.exec(line)?.[1],lines[index+1],
  ]))).filter(([ply,line])=>targeted[id].includes(Number(ply))&&line?.startsWith('  - ')).map(([ply,line])=>[ply,line.trim().slice(2)]));
  const explanations=body.split('## AI Move Explanations')[1].split('## Final Position')[0].split(/\r?\n/)
    .filter(line=>/^- Ply (\d+),/.test(line));
  if(mapping.length!==32||!moves.length||!rows.length) throw Error('Incomplete fixture '+id);
  return {id,observer:/^- AI: (\w+)/m.exec(body)[1].toLowerCase(),mapping,moves,rows,details,explanations};
}
const paths=process.argv.slice(2).filter(arg=>!arg.startsWith('--'));
if(process.argv.includes('--import-exports')) {
  writeFileSync(fixturePath,JSON.stringify(paths.map(importExport),null,2)+'\n');
  process.exit(0);
}
const entries=JSON.parse(readFileSync(fixturePath,'utf8'));
const current=await engine(option('ref','working'));
const latest=engine('working');
const makeBoard=fixture=>{
  const pieces=fixture.mapping.map(([side,start,visual,power])=>{
    const square=sq(start);
    return {id:(side==='w'?'white':'black')+'-'+visual+'-'+square.col,side:side==='w'?'white':'black',
      square,initialSquare:square,hasMoved:false,visual,power};
  });
  return {pieces,initialPieces:pieces,turn:'white',status:'playing',history:[],moveNumber:1,halfMoveClock:0,
    castling:{white:{kingSide:true,queenSide:true},black:{kingSide:true,queenSide:true}}};
};
function reconstruct(fixture,core) {
  let game=makeBoard(fixture);
  let beliefs=core.createBeliefs(core.toPublicState(game,fixture.observer),fixture.observer);
  const snapshots=[];
  for(const [i,[from,to,promotion,capture]] of fixture.moves.entries()) {
    const ply=i+1;
    const intent={from:sq(from),to:sq(to),...(promotion?{promotion}:{})};
    const view=core.toPublicState(game,fixture.observer);
    if('positionCounts' in view||view.pieces.some(piece=>piece.side!==fixture.observer&&piece.power!==undefined))
      throw Error('Private powers in a replay search request');
    const next=core.applyMove(game,intent);
    if(!next) throw Error(fixture.id+' illegal replay at '+ply);
    const victim=game.pieces.find(piece=>piece.id===next.lastMove?.capturedPieceId);
    const captured=victim?victim.side+' '+label(victim.initialSquare):null;
    if(capture!==captured) throw Error(fixture.id+' capture mismatch at '+ply);
    snapshots.push({ply,before:game,after:next,intent,view,beliefs,victim});
    if(game.turn!==fixture.observer) beliefs=core.updateBeliefs(beliefs,view,core.toPublicState(next,fixture.observer));
    game=next;
  }
  return {snapshots,game};
}
const scoreCandidate=(candidate)=>candidate?{move:moveLabel(candidate.move),average:candidate.average,perWorld:candidate.perWorld,
  status:candidate.worldEvidence?.map(x=>x.status),evidence:candidate.evidence}:null;
function measure(record,after,core,side) {
  if(!after) return {legal:false};
  return {legal:true,loss:after.status==='over'?0:core.immediateReplyLoss(after),reason:after.reason,
    check:core.inCheck(after,after.turn),...record};
}
function pressure(core, snapshot, side, count, seed, deadline=Infinity, conditioned=false) {
  const world=core.worldFromPublic(snapshot.view);
  const target=snapshot.intent.to;
  const budgetStart=performance.now();
  const sampling=core.sampledWorlds(snapshot.view,snapshot.beliefs,count,seedFor(seed),deadline);
  if(conditioned) {
    const enemies=world.pieces.filter(piece=>piece.side!==side);
    for(const piece of enemies) for(const power of snapshot.beliefs[piece.id]??[]) {
      if(performance.now()>=deadline) break;
      if(!core.attacksFrom(world,{...piece,power},target)) continue;
      const constraint={...snapshot.beliefs,[piece.id]:[power]};
      sampling.push(...core.sampledWorlds(snapshot.view,constraint,1,seedFor(seed+13),deadline));
    }
  }
  const distinct=new Set(sampling.map(world=>world.pieces.map(piece=>piece.power).join('/')));
  const samples=sampling.map(world=>{
    const next=core.applyMove(world,snapshot.intent);
    return measure({assignments:world.pieces.filter(piece=>piece.side!==side).map(piece=>label(piece.initialSquare)+'='+piece.power)},
      next,core,side);
  });
  return {sampled:samples.length,distinct:distinct.size,elapsed:performance.now()-budgetStart,
    legal:samples.filter(sample=>sample.legal).length, worst:sanitizeNumber(Math.max(...samples.filter(sample=>sample.legal).map(sample=>sample.loss))),samples};
}
function boundedPressure(core,item,side,mode,seed,duration) {
  const begin=performance.now(), deadline=begin+duration, random=seedFor(seed), samples=[], seen=new Set();
  const board=core.worldFromPublic(item.view);
  const mover=board.pieces.find(piece=>label(piece.square)===label(item.intent.from));
  const constraints=board.pieces.filter(piece=>piece.side!==side).flatMap(piece=>(item.beliefs[piece.id]??[])
    .filter(power=>core.attacksFrom(board,{...piece,power},item.intent.to)).map(power=>[piece.id,power]));
  let worst=null, pending=0;
  for(let attempt=0;attempt<24&&performance.now()<deadline;attempt++) {
    if(mode==='three'&&samples.length>=3||samples.length>=12) break;
    if(mode==='adaptive'&&samples.length>=3&&worst===0&&values[mover?.power??'pawn']<500) break;
    const target=mode==='targeted'&&attempt>=2?constraints[attempt-2]:undefined;
    const beliefs=target?{...item.beliefs,[target[0]]:[target[1]]}:item.beliefs;
    const [world]=core.sampledWorlds(item.view,beliefs,1,random,deadline);
    if(!world) continue;
    const key=world.pieces.map(piece=>piece.power).join('/');
    if(seen.has(key)) continue;
    seen.add(key);
    const next=core.applyMove(world,item.intent);
    if(!next) {samples.push({legal:false});continue;}
    const progress={completed:true};
    const risk=next.status==='over'?0:core.immediateReplyLoss(next,false,deadline,progress);
    if(!progress.completed) {pending++;break;}
    samples.push({legal:true,risk});
    worst=Math.max(worst??0,risk);
  }
  return {mode,duration,elapsed:performance.now()-begin,completed:samples.length,legal:samples.filter(row=>row.legal).length,
    worst,pending,feasibleThreatShapes:constraints.length};
}
function calibration(snapshots,side) {
  let count=0, present=0, brier=0, priorBrier=0;
  const prior={pawn:8,knight:2,bishop:2,rook:2,queen:1,king:1};
  for(const item of snapshots.filter(snapshot=>snapshot.before.turn===side)) for(const piece of item.before.pieces.filter(unit=>unit.side!==side)) {
    const candidates=item.beliefs[piece.id]??[];
    const distribution=item.beliefs.probabilities?.[piece.id]??{};
    count++;
    present+=Number(candidates.includes(piece.power));
    for(const power of Object.keys(prior)) {
      const actual=Number(piece.power===power);
      brier+=((distribution[power]??0)-actual)**2;
      priorBrier+=(prior[power]/16-actual)**2;
    }
  }
  return {count,present,brier:brier/count,priorBrier:priorBrier/count};
}
function stats(rows,explanations) {
  const sum=key=>rows.reduce((a,b)=>a+(b[key]??0),0);
  const stageNames=['belief','generation','screening','mate','search','planning'];
  return {turns:rows.length,depths:Object.fromEntries([...new Set(rows.map(row=>row.depth))].map(d=>[d,rows.filter(row=>row.depth===d).length])),
    main:sum('main'),q:sum('q'),mate:sum('mate'),zero:rows.filter(row=>row.main===0&&row.q===0).length,meanMs:rows.some(row=>row.ms)?sum('ms')/rows.length:null,
    noRoots:rows.filter(row=>!row.roots).map(row=>row.ply),sources:Object.fromEntries([...new Set(rows.map(row=>row.source??'unlabeled'))].map(s=>[s,rows.filter(r=>(r.source??'unlabeled')===s).length])),
    explanations:{safety:explanations.filter(x=>x.includes('immediate safety pass')).length,proof:explanations.filter(x=>x.includes('Forced win proved')).length,
      fallback:explanations.filter(x=>x.includes('Rules-engine fallback')).length,shared:explanations.filter(x=>x.includes('shared continuation')).length},stageNames};
}
const budgets=option('budgets','0,100,450,900,1800').split(',').map(Number);
const selectedIds=option('cases','all').split(',');
const mode=option('experiment','replay');
const validation=mode==='terminal-validation'||mode==='terminal-holdout';
const rootVariants=option('policies',validation?'legacy,expected-threat,expected-threat-representative,expected-threat-challenge':
  'legacy,expected,posterior,downside,expected-threat,posterior-threat,downside-threat').split(',');
const seedSet=mode==='held-out'||mode==='terminal-holdout'?JSON.parse(readFileSync(new URL(
  mode==='terminal-holdout'?'./terminal-validation-holdout.json':'./root-policy-holdout.json',import.meta.url),'utf8')):undefined;
const output={mode,budgets,ref:option('ref','working'),seed:Number(option('seed',47)),fixtures:[],heldOut:[]};
if(validation||mode==='root-policy'||mode==='held-out') output.engineHash=createHash('sha256').update(srcFor(output.ref)).digest('hex');
const rounds=Number(option('repeats',1));
const profile=new Session(), hits=new Map();
const gc=[];
const gcObserver=new PerformanceObserver(list=>{for(const entry of list.getEntries())gc.push(entry.duration);});
gcObserver.observe({entryTypes:['gc']});
const post=(method,params)=>new Promise((resolve,reject)=>profile.post(method,params??{},(e,v)=>e?reject(e):resolve(v)));
const sampleCpu=process.argv.includes('--cpu-profile');
const sampleHeap=process.argv.includes('--heap-profile');
if(sampleCpu||sampleHeap) profile.connect();
if(sampleCpu) {await post('Profiler.enable');await post('Profiler.start');}
if(sampleHeap) await post('HeapProfiler.startSampling',{samplingInterval:32768,includeObjectsCollectedByMajorGC:true,includeObjectsCollectedByMinorGC:true});
const isSelected=key=>selectedIds.includes('all')||selectedIds.includes(key);
const isRootExperiment=mode==='root-policy'||mode==='held-out'||validation;
const experimentOptions=(variant,seed,budget)=>({
  timeBudgetMs:budget,diagnostics:true,random:seedFor(seed),
  experimentalRootPolicy:variant==='legacy'||variant==='production'?undefined:variant.split('-')[0],
  threatDirected:variant==='production'?undefined:variant.includes('-threat'),
  experimentalTerminalValidation:variant.endsWith('-challenge')?'challenge':variant.endsWith('-representative')?'representative':undefined,
});

// The referee uses actual powers only after a decision. Test every legal reply
// with the option of a legal same-square recapture, charging net material swing.
function referee(core,before,next,side) {
  if(!next) return null;
  if(next.status==='over') return {win:next.winner===side,loss:0,mateExposure:false};
  const start=core.materialEdge(before,side);
  let loss=0,mateExposure=false;
  for(const reply of core.allLegalMoves(next,next.turn)) {
    const after=core.applyMove(next,reply);
    if(after.winner===other(side)) {mateExposure=true;continue;}
    if(!after.lastMove?.capturedPieceId&& !after.lastMove?.promotion) continue;
    let best=core.materialEdge(after,side);
    if(after.status==='playing') for(const intent of core.allLegalMoves(after,side)) {
      if(label(intent.to)!==label(reply.to)) continue;
      const recapture=core.applyMove(after,intent);
      if(recapture.winner===side) {best=Infinity;break;}
      best=Math.max(best,core.materialEdge(recapture,side));
    }
    loss=Math.max(loss,start-best);
  }
  return {win:false,loss,mateExposure};
}
function refereeContext(core,before,side) {
  const candidates=core.allLegalMoves(before,side).map(move=>referee(core,before,core.applyMove(before,move),side));
  return {mateAvailable:candidates.some(item=>item.win),safeAvailable:candidates.some(item=>!item.mateExposure&&item.loss<300)};
}
function rootDecision(core,item,side,applied,report,startCpu,startHeap,wall) {
  const cpu=process.cpuUsage(startCpu);
  const heapDelta=process.memoryUsage().heapUsed-startHeap;
  const accepted=applied?.next;
  const chosen=report.finalCandidateScores.find(candidate=>moveLabel(candidate.move)===moveLabel(accepted?.lastMove));
  return {selected:moveLabel(accepted?.lastMove),fallback:applied?.fallback??true,
    cpu:(cpu.user+cpu.system)/1000,heapDelta,wall,main:report.nodes,q:report.quiescenceNodes,mate:report.mateNodes,
    depth:report.completedDepth,attemptedDepth:report.attemptedDepth,usablePartialDepth:report.diagnostics?.usablePartialDepth,
    layers:report.diagnostics?.layers,worlds:[report.sampledWorlds,report.distinctWorlds,report.deeplySearchedWorlds],
    source:report.source,root:scoreCandidate(chosen),sampledImmediateClaim:chosen?.perWorld.includes(999999)??false,
    validation:report.terminalValidation,
    referee:referee(core,item.before,accepted,side)};
}

if(seedSet) {
  const frozen=await engine(seedSet.generatorCommit);
  const positions=seedSet.positions??seedSet.seeds.map((seed,index)=>[seed,seedSet.maxPlies,index%2===0?'real':'false',Math.floor(index/2)%2]);
  for(const [seed,limit,category,parity] of positions) {
    const random=seedFor(seed);
    let before=frozen.createGame(random);
    const beliefs={white:frozen.createBeliefs(frozen.toPublicState(before,'white'),'white'),
      black:frozen.createBeliefs(frozen.toPublicState(before,'black'),'black')};
    let plies=0, cohort;
    for(;plies<limit&&before.status==='playing';plies++) {
      const legal=frozen.allLegalMoves(before,before.turn);
      if(!legal.length) break;
      if(category&&plies>=seedSet.firstPly&&plies%2===parity) {
        const view=frozen.toPublicState(before,before.turn), local=beliefs[before.turn];
        const actual=new Set(legal.filter(move=>frozen.applyMove(before,move)?.winner===before.turn).map(moveLabel));
        if(category==='real'&&actual.size) {cohort={actual:[...actual]};break;}
        if(category==='false'&&!actual.size&&!view.ownKingInCheck) {
          const worlds=frozen.sampledWorlds(view,local,3,seedFor(output.seed+seed));
          const hypothetical=worlds.flatMap(world=>frozen.allLegalMoves(world,view.turn).filter(move=>frozen.applyMove(world,move)?.winner===view.turn));
          const plausible=hypothetical.filter(move=>legal.some(real=>moveLabel(real)===moveLabel(move)));
          if(plausible.length) {cohort={hypothetical:[...new Set(plausible.map(moveLabel))]};break;}
        }
      }
      const next=frozen.applyMove(before,legal[Math.floor(random()*legal.length)]);
      const observer=other(before.turn);
      beliefs[observer]=frozen.updateBeliefs(beliefs[observer],frozen.toPublicState(before,observer),frozen.toPublicState(next,observer));
      before=next;
    }
    const side=before.turn;
    if(category&&!cohort) {output.heldOut.push({seed,plies,category,skipped:'no matching position'});continue;}
    if(before.status==='over') {output.heldOut.push({seed,plies,skipped:before.reason});continue;}
    const item={before,view:frozen.toPublicState(before,side),beliefs:beliefs[side]};
    if(item.view.pieces.some(piece=>piece.side!==side&&piece.power!==undefined)) throw Error('Hidden held-out power in request');
    const context=refereeContext(frozen,before,side);
    const feasible=Object.fromEntries(item.view.pieces.filter(piece=>piece.side!==side)
      .map(piece=>[label(piece.initialSquare),item.beliefs[piece.id]]));
    const samples=current.sampledWorlds(item.view,item.beliefs,3,seedFor(output.seed+seed)).map(world=>
      Object.fromEntries(world.pieces.filter(piece=>piece.side!==side).map(piece=>[label(piece.initialSquare),piece.power])));
    const runs=[];
    const configs=budgets.flatMap(budget=>rootVariants.map(variant=>({budget,variant})));
    // Rotate order by seed to spread warm-up and timer noise across variants.
    const rotation=seed%configs.length;
    for(const {budget,variant} of [...configs.slice(rotation),...configs.slice(0,rotation)]) {
      const options=experimentOptions(variant,output.seed+seed,budget);
      const begin=performance.now(), cpu=process.cpuUsage(), heap=process.memoryUsage().heapUsed;
      const report=await current.chooseAiMoveReport(item.view,item.beliefs,options);
      const wall=performance.now()-begin;
      const applied=frozen.applyAiIntent(before,item.view,report.finalCandidateScores.map(candidate=>candidate.move));
      runs.push({budget,variant,...rootDecision(frozen,item,side,applied,report,cpu,heap,wall)});
    }
    output.heldOut.push({seed,plies,category,cohort,side,pieces:before.pieces.length,feasible,samples,...context,runs});
  }
}
for(const fixture of seedSet?[]:entries) {
  const resolved=await latest;
  const {snapshots,game}=reconstruct(fixture,current);
  const row={id:fixture.id,summary:stats(fixture.rows,fixture.explanations),replay:{plies:game.history.length,reason:game.reason,
    earlierTerminals:snapshots.filter(item=>item.after.status==='over'&&item.ply!==snapshots.length).map(item=>[item.ply,item.after.reason])},
    calibration:calibration(snapshots,fixture.observer),cases:[]};
  output.fixtures.push(row);
  if(mode==='verify') {
    if(snapshots.length!==fixture.moves.length||game.reason!=='Checkmate'||row.replay.earlierTerminals.length)
      throw Error('Replay terminal changed for '+fixture.id);
    continue;
  }
  if(mode==='zero') {
    if(fixture.id!=='09-00-17') continue;
    const old=await engine('cdf2354');
    const history=reconstruct(fixture,old).snapshots.filter(item=>item.before.turn===fixture.observer);
    row.zeroReplay=[];
    for(const item of history) {
      const report=await old.chooseAiMoveReport(item.view,item.beliefs,{timeBudgetMs:0,random:seedFor(output.seed+item.ply)});
      const actual=old.applyAiIntent(item.before,item.view,report.finalCandidateScores.map(candidate=>candidate.move));
      row.zeroReplay.push({ply:item.ply,main:report.nodes,q:report.quiescenceNodes,depth:report.completedDepth,
        roots:report.rootCandidates,accepted:moveLabel(actual?.next.lastMove),fallback:actual?.fallback,
        original:moveLabel(item.intent),matches:moveLabel(actual?.next.lastMove)===moveLabel(item.intent)});
    }
    const seventh=history.find(item=>item.ply===7);
    row.ply7Seeds=[];
    for(let seed=1;seed<=40;seed++) {
      const report=await old.chooseAiMoveReport(seventh.view,seventh.beliefs,{timeBudgetMs:0,random:seedFor(seed)});
      const actual=old.applyAiIntent(seventh.before,seventh.view,report.finalCandidateScores.map(candidate=>candidate.move));
      row.ply7Seeds.push({seed,roots:report.rootCandidates,move:moveLabel(actual?.next.lastMove),fallback:actual?.fallback});
    }
    continue;
  }
  for(const item of snapshots) {
    if(!targeted[fixture.id].includes(item.ply)||!isSelected(fixture.id+':'+item.ply)) continue;
    const humanIds=item.view.pieces.filter(piece=>piece.side!==fixture.observer);
    const played=moveLabel(item.intent);
    const follow=snapshots.slice(item.ply, item.ply+4).map(x=>({move:moveLabel(x.intent),captured:x.victim?.power}));
    const actualCapture=snapshots[item.ply];
    const recaptures=actualCapture?.victim?resolved.allLegalMoves(actualCapture.after,fixture.observer)
      .filter(move=>label(move.to)===label(actualCapture.intent.to)).map(move=>({move:moveLabel(move),
        power:actualCapture.after.pieces.find(piece=>label(piece.square)===label(move.from))?.power,
        material:resolved.materialEdge(resolved.applyMove(actualCapture.after,move),fixture.observer)})):[];
    const detail={ply:item.ply,played,power:item.before.pieces.find(piece=>piece.id===item.after.lastMove?.pieceId)?.power,
      follow,recorded:fixture.rows.find(row=>row.ply===item.ply),recordedDetails:fixture.details[item.ply],
      explanation:fixture.explanations.find(line=>line.startsWith('- Ply '+item.ply+',')),
      publicCheck:item.view.ownKingInCheck,recaptures,
      feasible:Object.fromEntries(humanIds.map(piece=>[label(piece.initialSquare),item.beliefs[piece.id]])),
      actual:measure({materialBefore:resolved.materialEdge(item.before,fixture.observer),
        materialAfter:resolved.materialEdge(item.after,fixture.observer),
        components:{phase:resolved.gamePhase(item.after),base:resolved.basePositionScore(item.after,fixture.observer),
          mobility:[resolved.mobilityScore(item.after,fixture.observer),resolved.mobilityScore(item.after,other(fixture.observer))],
          promotion:[resolved.promotionUrgency(item.after,fixture.observer),resolved.promotionUrgency(item.after,other(fixture.observer))],
          kingNet:[resolved.mopUpBonus(item.after,fixture.observer),resolved.mopUpBonus(item.after,other(fixture.observer))]}},
        item.after,resolved,fixture.observer),runs:[]};
    if(isRootExperiment) detail.refereeContext=refereeContext(resolved,item.before,fixture.observer);
    const stored=Array.from({length:12},(_,index)=>pressure(resolved,item,fixture.observer,3,output.seed+index));
    detail.coverage={three:stored.map(result=>({legal:result.legal,distinct:result.distinct,worst:result.worst})),
      threeRepresentative:stored[0],broad:pressure(resolved,item,fixture.observer,12,output.seed,performance.now()+35),
      directed:pressure(resolved,item,fixture.observer,3,output.seed,performance.now()+35,true)};
    if(mode==='screening') {
      detail.coverage.equalWall=Array.from({length:rounds},(_,repeat)=>['three','broad','adaptive','targeted'].map(policy=>
        boundedPressure(resolved,item,fixture.observer,policy,output.seed+repeat,25))).flat();
      const persistent={particles:[]};
      const collect=(posterior)=>new Set(Array.from({length:12},(_,index)=>
        resolved.sampledWorlds(item.view,item.beliefs,3,seedFor(output.seed+index),Infinity,posterior))
        .flat().map(world=>world.pieces.map(piece=>piece.power).join('/'))).size;
      detail.coverage.persistence={fresh:collect(undefined),retained:collect(persistent)};
    }
    // Referee-only alternative audit. No result from this loop is sent to the bot.
    detail.referenceAlternatives=resolved.allLegalMoves(item.before,item.before.turn).map(move=>{
      const after=resolved.applyMove(item.before,move);
      return {move:moveLabel(move),hypotheticalLoss:after.status==='over'?0:resolved.immediateReplyLoss(after),
        immediateWin:after.winner===fixture.observer,terminal:after.reason};
    }).sort((a,b)=>Number(b.immediateWin)-Number(a.immediateWin)||a.hypotheticalLoss-b.hypotheticalLoss).slice(0,6);
    if(mode!=='screening') {
      const variants=isRootExperiment?rootVariants:mode==='ablation'?['default','no-pvs','no-aspiration','no-tt','no-order','no-extensions','copy-transcript',
        'no-grace','no-quiet-checks','full-eval','full-root','no-planning']:mode==='mate-scale'?['default','bounded-mate']:['default'];
      const rotation=isRootExperiment?item.ply%variants.length:0;
      for(const variant of [...variants.slice(rotation),...variants.slice(0,rotation)]) {
        const core=isRootExperiment||variant==='default'?current:await engine(option('ref','working'),variant);
        for(const budget of budgets) for(let repeat=0;repeat<rounds;repeat++) {
          const begin=performance.now(), cpu=process.cpuUsage(), heap=process.memoryUsage().heapUsed;
          const report=await core.chooseAiMoveReport(item.view,item.beliefs,isRootExperiment?experimentOptions(variant,output.seed+repeat,budget):{timeBudgetMs:budget,diagnostics:true,
            random:seedFor(output.seed+repeat),graceMs:variant==='no-grace'?0:undefined,
            quietChecks:variant==='no-quiet-checks'?false:undefined,fullLeafEvaluation:variant==='full-eval'?true:undefined,
            rootSelection:variant==='full-root'?'full':undefined,planning:variant==='no-planning'?false:undefined});
          const used=process.cpuUsage(cpu);
          const sampledMove=mode==='mate-scale'&&report.selectedMove?
            resolved.sampledWorlds(item.view,item.beliefs,3,seedFor(output.seed+repeat)).map(world=>{
              const child=resolved.applyMove(world,report.selectedMove);
              return {reason:child?.reason??null,enemyRoyal:label(resolved.royal(world,other(fixture.observer)).square)};
            }):undefined;
          const applied=resolved.applyAiIntent(item.before,item.view,report.finalCandidateScores.map(candidate=>candidate.move));
          if(isRootExperiment) {
            const original=report.finalCandidateScores.find(candidate=>moveLabel(candidate.move)===played);
            detail.runs.push({variant,budget,repeat,...rootDecision(resolved,item,fixture.observer,applied,report,cpu,heap,report.elapsedMs),
              originalRank:original?report.finalCandidateScores.indexOf(original)+1:null,original:scoreCandidate(original),
              leaders:report.finalCandidateScores.slice(0,4).map(scoreCandidate)});
            continue;
          }
          const chosen=report.finalCandidateScores.find(candidate=>moveLabel(candidate.move)===played);
          detail.runs.push({variant,budget,repeat,wall:performance.now()-begin,cpu:(used.user+used.system)/1000,
            heapDelta:process.memoryUsage().heapUsed-heap,elapsed:report.elapsedMs,depth:report.completedDepth,attempted:report.attemptedDepth,
            main:report.nodes,q:report.quiescenceNodes,mate:report.mateNodes,source:report.source,termination:report.termination,
            stages:report.stages,filters:report.diagnostics,roots:report.rootCandidates,screened:report.screenedCandidates,tt:[report.ttHits,report.ttStores],
            completeRootDepths:Object.fromEntries(report.finalCandidateScores.reduce((map,candidate)=>{const key=candidate.evidence?.searchedDepth??0;
              return map.set(key,(map.get(key)??0)+1);},new Map())),
            selected:moveLabel(applied?.next.lastMove),selectedReference:applied?measure({},applied.next,resolved,fixture.observer):null,
            rawSelected:moveLabel(report.selectedMove),sampledMove,fallback:applied?.fallback,originalRank:chosen?report.finalCandidateScores.indexOf(chosen)+1:null,
            original:scoreCandidate(chosen),leaders:report.finalCandidateScores.slice(0,4).map(scoreCandidate),
            grace:[report.graceUsedMs,report.graceCompletedLayer,report.graceChangedMove]});
        }
      }
    }
    row.cases.push(detail);
  }
}
if(sampleCpu) {
  const {profile:sample}=await post('Profiler.stop');
  for(const node of sample.nodes) if(node.hitCount&&node.callFrame.url.startsWith('data:')) {
    const name=node.callFrame.functionName||'(anonymous)';
    hits.set(name,(hits.get(name)??0)+node.hitCount);
  }
  output.cpuSamples=[...hits].sort((a,b)=>b[1]-a[1]).slice(0,30);
}
if(sampleHeap) {
  const {profile:sample}=await post('HeapProfiler.stopSampling');
  const bytes=new Map();
  function count(node) {
    const name=node.callFrame.functionName||'(anonymous)';
    if(node.selfSize&&node.callFrame.url.startsWith('data:')) bytes.set(name,(bytes.get(name)??0)+node.selfSize);
    for(const child of node.children) count(child);
  }
  count(sample.head);
  output.allocatedBytesSampled=[...bytes].sort((a,b)=>b[1]-a[1]).slice(0,30);
}
if(sampleCpu||sampleHeap) profile.disconnect();
await new Promise(resolve=>setTimeout(resolve,25));
await new Promise(resolve=>setImmediate(resolve));
output.gc={count:gc.length,totalMs:gc.reduce((a,b)=>a+b,0),maxMs:sanitizeNumber(Math.max(...gc))};
gcObserver.disconnect();
const out=option('out',null);
if(out)writeFileSync(out,JSON.stringify(output)+'\n');
else console.log(JSON.stringify(output));
