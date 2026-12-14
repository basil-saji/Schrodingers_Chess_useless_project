// From src: node ai/replayWorkerIncident.mjs <ref|working> [count|games|missing-asset|stalled]
import {execFileSync, spawn} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdirSync, mkdtempSync, readFileSync, writeFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {build} from 'vite';

const [ref='working', scenario='95', throttle='1', output]=process.argv.slice(2);
const here=dirname(fileURLToPath(import.meta.url));
const src=dirname(here);
const repo=dirname(src);
const buildRoot=mkdtempSync(join(tmpdir(),'chess-worker-build-'));
const fixtures=JSON.parse(readFileSync(join(here,'worker-incident-fixtures.json'),'utf8'));
const rejectedOpening=JSON.parse(readFileSync(join(here,'fairy','royal-rejection-fixture.json'),'utf8'));
const tacticalFixtures=JSON.parse(readFileSync(join(here,'fairy','tactical-fixtures.json'),'utf8'));
const read=(path)=>ref==='working'?readFileSync(join(repo,path),'utf8'):
  execFileSync('git',['show',`${ref}:${path}`],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']});
const sources=['game/engine.ts','ai/ai.worker.ts','ai/buildIdentity.ts','ai/beliefMemory.ts','ai/jointBelief.ts',
  'ai/threatBelief.ts','ai/browserWorker.ts','ai/workerProtocol.ts'];
const baseSources=[...sources];
const fairyAssets=['position.ts','search.ts','uci.ts','vendor/fairy-schrodinger.js','vendor/fairy-schrodinger.wasm'];
sources.push(...fairyAssets.map(path=>'ai/fairy/'+path));
sources.push('ai/fairy/concealment.ts');
sources.push('ai/fairy/config.ts','ai/fairy/royalSafety.ts');
sources.push('ai/fairy/tacticalVerification.ts');
const fairyScenario=scenario.startsWith('fairy-');
const concealmentScenario=scenario==='fairy-concealment';
const combined=scenario==='fairy-combined-replay'||scenario==='fairy-combined-match';
const arms={A:{profile:'baseline',verify:false},B:{profile:'baseline',verify:true},
  C:{profile:'expanded',verify:false},D:{profile:'expanded',verify:true}};
const rival=['stockfish19','fairy','previous'].includes(process.env.FAIRY_RIVAL)?process.env.FAIRY_RIVAL:'legacy';
const sameFairy=['fairy-profile-match','fairy-tactics','fairy-tactical-match','fairy-combined-replay'].includes(scenario)||
  scenario==='fairy-combined-match'&&!process.env.FAIRY_RIVAL||concealmentScenario;
const references={legacy:'85185358b1d2fa5a836386ee904d09e3d4bfb1b2',stockfish19:'0cc16140bd3815fecc7345fb7b134b5c70998f65',
  fairy:'29f156dfe61a39eaad52a6279f5a01e2609bb000',previous:'9cb577b3be7896752ffcf9a2a525f7c68ae99893'};
const copyFixture=(folder,path,contents)=>{
  mkdirSync(dirname(join(folder,path)),{recursive:true});
  writeFileSync(join(folder,path),contents);
};
for(const path of sources) {
  let contents;
  try {
    contents=path.endsWith('.wasm')?(ref==='working'?readFileSync(join(src,path)):
      execFileSync('git',['show',ref+':src/'+path],{cwd:repo,maxBuffer:6_000_000})):read('src/'+path);
  } catch {continue;}
  copyFixture(buildRoot,path,contents);
}
if(fairyScenario&&!sameFairy) {
  const rivalPaths=rival==='previous'?sources:rival==='fairy'?[...baseSources,...fairyAssets.map(path=>'ai/fairy/'+path),'ai/fairy/concealment.ts']:
    rival==='legacy'?baseSources:[...baseSources,
    ...fairyAssets.map(path=>'ai/stockfish/'+path.replace('fairy-schrodinger','stockfish-19-schrodinger'))];
  for(const path of rivalPaths) {
    const contents=execFileSync('git',['show',references[rival]+':src/'+path],{cwd:repo,maxBuffer:6_000_000});
    copyFixture(join(buildRoot,'rival'),path,contents);
  }
}
const app=read('src/ui/App.tsx');
const legacy=!app.includes('createBrowserAiWorker');
const previousController=legacy?app.slice(app.indexOf('  const requestAiMove ='),app.indexOf('  const makeAiMove =')):'';
if(legacy&&!previousController.includes('const onWatchdog')) throw new Error('Worker controller seam was not found');
const driver=legacy?`
  const SEARCH_EXPLANATIONS_ENABLED=true;
  function createBrowserAiWorker() {
    const workerRef={current:null},cancelAiRef={current:null};
    ${previousController.replace('../ai/ai.worker.ts','./ai/ai.worker.ts')}
    return {request:requestAiMove,reset(){cancelAiRef.current?.();workerRef.current?.terminate();workerRef.current=null;}};
  }
`:`import {createBrowserAiWorker} from './ai/browserWorker';`;
writeFileSync(join(buildRoot,'replay.ts'),`
import {AI_SEARCH_GRACE_MS,AI_SEARCH_TIME_BUDGET_MS,AI_WORKER_TRANSPORT_MS,workerFallbackReport,
  createGame,createBeliefs,toPublicState,updateBeliefs,applyMove,applyAiIntent,allLegalMoves,inCheck} from './game/engine';
${driver}
${fairyScenario?`${sameFairy?`import {movementDisclosure} from './ai/fairy/concealment';
const createRival=createBrowserAiWorker;`:`import {createBrowserAiWorker as createRival} from './rival/ai/browserWorker';`}
import {toUci} from './ai/fairy/position';`:''}
const loadGame=(fixture,number)=>{
  const base=createGame(()=>.25);
  const pieceSquare=square=>'abcdefgh'[square.col]+(8-square.row);
  const pieces=base.pieces.map(piece=>({...piece,power:fixture.powers[pieceSquare(piece.square)]}));
  const game={...base,pieces,initialPieces:pieces,positionCounts:undefined};
  if(game.checkHistory) game.checkHistory=[inCheck(game,'white')];
  return game;
};
const square=name=>({row:8-Number(name[1]),col:'abcdefgh'.indexOf(name[0])});
const promotions={q:'queen',r:'rook',b:'bishop',n:'knight'};
const intent=move=>({from:square(move),to:square(move.slice(2)),promotion:promotions[move.slice(4)]||move.slice(4)||undefined});
const rand=seed=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
const material={pawn:100,knight:320,bishop:330,rook:500,queen:900,king:0};
function immediateReply(game) {
  if(game.status==='over') return {win:false,loss:0};
  let win=false, loss=0;
  for(const reply of allLegalMoves(game,game.turn)) {
    const next=applyMove(game,reply);
    if(!next) continue;
    win ||= next.winner===game.turn;
    const victim=game.pieces.find(piece=>piece.id===next.lastMove?.capturedPieceId);
    if(!victim) continue;
    const attacker=next.pieces.find(piece=>piece.id===next.lastMove?.pieceId);
    const target=reply.to;
    const recapture=attacker&&next.status==='playing'&&allLegalMoves(next,next.turn)
      .some(move=>move.to.row===target.row&&move.to.col===target.col);
    loss=Math.max(loss,material[victim.power]-(recapture?material[attacker.power]:0));
  }
  return {win,loss};
}
async function play(fixture,counter,limit,fullGame=false,backend,makeClient=createBrowserAiWorker,profile='baseline',verify=false) {
  const client=makeClient(),observer=fixture.observer;
  let game=fullGame?createGame(rand(counter)):loadGame(fixture,counter);
  let beliefs=createBeliefs(toPublicState(game,observer),observer);
  const outputs=[];
  const decisions=new Map(fixture.decisions?.map(row=>[row[0],row])??[]);
  const humanRandom=rand(counter*7);
  try {
    for(let ply=1;game.status==='playing'&&ply<=(fullGame?280:fixture.moves.length);ply++) {
      const previous=toPublicState(game,observer);
      let tested;
      if(game.turn===observer&&(fullGame||decisions.has(ply))) {
        if(outputs.length>=limit) break;
        if(previous.pieces.some(piece=>piece.side!==observer&&piece.power!==undefined)) throw Error('hidden input');
        if(backend==='fairy'&&client.prepareFairy) {
          const ready=await client.prepareFairy(counter);
          if('kind' in ready) throw Error(ready.message);
        }
        const start=performance.now();
        const report=await client.request(previous,beliefs,start,true,100000+counter*1000+ply,backend,counter,false,profile,verify);
        if(!report) throw Error('missing response');
        tested=applyAiIntent(game,previous,report.finalCandidateScores.map(row=>row.move),beliefs);
        if(!tested) throw Error('no legal applied move at '+ply);
        const diagnostics=report.diagnostics;
        const moveMs=performance.now()-start;
        const reply=immediateReply(tested.next);
        const fairy=diagnostics?.fairy;
        const reserve=fairy?.alternatives?.some(item=>item.move===toUci(tested.next.lastMove));
        outputs.push({ply,source:report.source,termination:report.termination,checkpoint:diagnostics?.workerExecution?.checkpoint,
          error:diagnostics?.workerExecution?.failure,ready:diagnostics?.workerExecution?.ready,depth:report.completedDepth,
          nodes:report.nodes,moveMs,engineMs:report.elapsedMs,
          beliefMs:report.stages?.belief,inferenceMs:diagnostics?.belief?.inferenceMs,
          threatMs:diagnostics?.belief?.threatMs,observed:diagnostics?.belief?.snapshot?.ply,
          heap:performance.memory?.usedJSHeapSize, fallback:tested.fallback,mechanism:tested.mechanism,
          fairy,stockfish:diagnostics?.stockfish,requested:backend,
          used:tested.fallback?tested.mechanism:reserve?'fairy-safety-alternative':fairy?.used??'legacy',
          falseImmediateMate:!!fairy?.selected?.worlds?.length&&fairy.selected.worlds.every(line=>line.score.kind==='mate'&&line.score.value===1)&&
            fairy.selected.move===toUci(tested.next.lastMove)&&tested.next.winner!==observer,
          intended:report.finalCandidateScores.map(row=>[row.move,!!applyMove(game,row.move)]),
          applied:tested.next.lastMove,rejections:tested.rejections,budget:diagnostics?.configuredBudgetMs,
          missedImmediateWin:tested.next.winner!==observer&&
            allLegalMoves(game,observer).some(move=>applyMove(game,move)?.winner===observer),
          allowedImmediateWin:reply.win,immediateMaterialLoss:reply.loss});
      }
      const human=fullGame&&game.turn!==observer;
      const legal=human?allLegalMoves(game,game.turn):undefined;
      const humanMove=legal?.[Math.floor(humanRandom()*legal.length)];
      const next=fullGame?(human?(humanMove&&applyMove(game,humanMove)):tested?.next):applyMove(game,intent(fixture.moves[ply-1]));
      if(!next) throw Error('invalid recorded move at '+ply);
      beliefs=updateBeliefs(beliefs,previous,toPublicState(next,observer));
      game=next;
    }
    return {observer,plies:game.history.length,result:game.status==='over'?game.reason:'incomplete',winner:game.winner,outputs};
  } finally {client.reset();}
}
${fairyScenario?`
async function paired(settings) {
  const games=[];
  for(const seed of settings.seeds) for(const fairySide of (settings.smoke?['white']:['white','black'])) {
    let game=createGame(rand(seed));
    const beliefs=Object.fromEntries(['white','black'].map(side=>[side,createBeliefs(toPublicState(game,side),side)]));
    const clients={fairy:createBrowserAiWorker(),rival:createRival()};
    const outputs=[];
    try {
      while(game.status==='playing'&&outputs.length<settings.limit) {
        const side=game.turn, view=toPublicState(game,side), own=side===fairySide;
        if(view.pieces.some(piece=>piece.side!==side&&piece.power!==undefined)) throw Error('Hidden power in search view');
        const client=own?clients.fairy:clients.rival;
        const requested=own?'fairy':settings.rival;
        if(requested==='fairy'&&client.prepareFairy) {
          const ready=await client.prepareFairy(seed);
          if('kind' in ready) throw Error(ready.message);
        }
        const start=performance.now();
        const arm=own?settings.ownArm:settings.rivalArm;
        const report=await client.request(view,beliefs[side],start,true,seed*1000+outputs.length,requested,seed,
          settings.concealment&&own,arm?.profile??(own?settings.profile??'baseline':'baseline'),arm?.verify??(settings.verify&&own));
        if(!report) throw Error('Missing worker decision');
        const backend=report.diagnostics?.fairy??report.diagnostics?.stockfish;
        const duration=performance.now()-start;
        const answer=applyAiIntent(game,view,report.finalCandidateScores.map(item=>item.move),beliefs[side]);
        if(!answer) throw Error('Missing referee-approved move');
        const victory=new Set(allLegalMoves(game,side).filter(move=>applyMove(game,move)?.winner===side).map(toUci));
        const alternative=backend?.alternatives?.find(item=>item.move===toUci(answer.next.lastMove));
        const used=answer.fallback?answer.mechanism:alternative?'fairy-safety-alternative':backend?.used??'legacy';
        const reply=immediateReply(answer.next);
        const disclosure=settings.concealment&&typeof movementDisclosure==='function'?
          movementDisclosure(toPublicState(game),side,Infinity)?.(toPublicState(answer.next)):undefined;
        outputs.push({side,requested,used,reason:backend?.reason,category:backend?.fallbackCategory,
          duration,depth:report.completedDepth,nodes:report.nodes,
          sampled:backend?.sampled??report.sampledWorlds,distinct:backend?.distinct,searched:backend?.crossWorld,startupMs:backend?.startupMs,
          rejections:answer.rejections?.length,analysisMs:backend?.analysisMs,coverage:backend?.candidateCoverage,
          royalThreats:backend?.royalScreen?.candidates.reduce((sum,entry)=>sum+entry.threats.length,0),
          probes:backend?.royalScreen?.probes,
          mate:backend?.mate,verification:backend?.verification,
          falseImmediateMate:!!backend?.selected?.worlds?.length&&backend.selected.worlds.every(line=>line.score.kind==='mate'&&line.score.value===1)&&
            backend.selected.move===toUci(answer.next.lastMove)&&answer.next.winner!==side,
          missedWin:victory.size>0&&answer.next.winner!==side,allowedWin:reply.win,immediateMaterialLoss:reply.loss,
          disclosure,concealment:backend?.concealment,move:toUci(answer.next.lastMove),
          workerFailure:report.diagnostics?.workerExecution?.failure});
        for(const observer of ['white','black']) {
          beliefs[observer]=updateBeliefs(beliefs[observer],toPublicState(game,observer),toPublicState(answer.next,observer));
        }
        game=answer.next;
      }
      games.push({seed,fairySide,ownArm:settings.ownArm?.name,rivalArm:settings.rivalArm?.name,
        winner:game.winner,result:game.reason??'incomplete',outputs});
      console.info('[fairy-benchmark]',seed,fairySide,game.reason??'incomplete',outputs.length);
    } finally {
      clients.fairy.reset();
      clients.rival.reset();
    }
  }
  return games;
}`:''}
window.runIncident=async (fixtures,scenario)=>{
  ${fairyScenario?`
  if(scenario==='fairy-combined-replay') {
    const results=[];
    for(const [name,arm] of Object.entries(fixtures.arms)) {
      for(const seed of fixtures.seeds) for(const [index,fixture] of fixtures.positions.entries())
        results.push({...await play(fixture,seed,fixture.decisions.length,false,'fairy',createBrowserAiWorker,arm.profile,arm.verify),
          arm:name,fixture:index,seed});
    }
    return results;
  }
  if(scenario==='fairy-tactics') {
    const results=[];
    for(const [index,fixture] of fixtures.positions.entries()) for(const seed of fixtures.seeds) for(const verify of fixtures.modes)
      results.push({...await play(fixture,seed,fixture.decisions.length,false,'fairy',createBrowserAiWorker,undefined,verify),seed,fixture:index,verify});
    return results;
  }
  if(scenario==='fairy-openings') {
    const results=[];
    for(const profile of fixtures.profiles) for(const seed of fixtures.seeds) for(const observer of ['white','black'])
      results.push({...await play({observer},seed,1,true,'fairy',createBrowserAiWorker,profile),profile,seed});
    return results;
  }
  if(scenario==='fairy-presets') {
    const results=[];
    for(const profile of fixtures.profiles) {
      for(const [index,fixture] of fixtures.positions.entries()) {
        const target={...fixture,decisions:fixture.decisions.filter(([ply])=>[2,15,30,48,65,88].includes(ply))};
        results.push({...await play(target,index+1,4,false,'fairy',createBrowserAiWorker,profile),profile});
      }
    }
    return results;
  }
  if(scenario==='fairy-rejection') {
    const results=[];
    for(const profile of fixtures.profiles) for(const seed of fixtures.seeds)
      results.push({...await play(fixtures.position,seed,1,false,'fairy',createBrowserAiWorker,profile),profile,seed});
    return results;
  }
  if(scenario==='fairy-positions') {
    const output=[];
    for(const [index,fixture] of fixtures.entries()) {
      const target={...fixture,decisions:fixture.decisions.filter(([ply])=>[2,30,48,66,88].includes(ply))};
      output.push(await play(target,index+1,5,false,'fairy'),
        await play(target,index+1,5,false,${JSON.stringify(rival)},createRival));
    }
    return output;
  }
  return paired(fixtures);
  `:''}
  if(scenario==='games') return [
    await play({observer:'white'},29,280,true),
    await play({observer:'black'},137,280,true),
  ];
  const position=/^m([12])p([0-9]+)$/.exec(scenario);
  if(position) {
    const index=Number(position[1])-1;
    const fixture=fixtures[index];
    const decisions=fixture.decisions.filter(row=>row[0]===Number(position[2]));
    if(!decisions.length) throw Error('Requested position is not a recorded AI decision');
    return [await play({...fixture,decisions},index+1,1)];
  }
  let limit=/^\\d+$/.test(scenario)?Number(scenario):2;
  const games=[];
  for(const [index,fixture] of fixtures.entries()) {
    if(limit<=0) break;
    const result=await play(fixture,index+1,limit);
    games.push(result);
    limit-=result.outputs.length;
  }
  return games;
};`);
const dist=join(buildRoot,'dist');
const commit=ref==='working'?execFileSync('git',['rev-parse','HEAD'],{cwd:repo,encoding:'utf8'}).trim():ref;
const fingerprint=createHash('sha256').update(read('src/game/engine.ts')).digest('hex').slice(0,16);
await build({root:buildRoot,configFile:false,envFile:false,logLevel:'error',
  define:{__SCHRODINGER_BUILD__:JSON.stringify({version:'0.1.0',commit,workingTree:'unknown',engine:fingerprint,worker:fingerprint})},
  build:{lib:{entry:join(buildRoot,'replay.ts'),formats:['es'],fileName:()=> 'driver.js'},outDir:dist,minify:true}});

const network=[];
const server=createServer(async (request,response)=>{
  const path=new URL(request.url,'http://localhost').pathname;
  if(path==='/') {response.setHeader('Content-Type','text/html');response.end('<script type="module" src="/driver.js"></script>');return;}
  if(path==='/favicon.ico') {response.writeHead(204).end();return;}
  if(path.includes('ai.worker')&&(scenario==='missing-asset'||scenario==='stalled')) {
    network.push({path,status:scenario==='stalled'?'pending':404});
    if(scenario==='missing-asset') response.writeHead(404).end();
    return;
  }
  const target=resolve(dist,'.'+path);
  if(!target.startsWith(dist+sep)) {response.writeHead(404).end();return;}
  try {const file=await readFile(target);response.setHeader('Content-Type',path.endsWith('.wasm')?'application/wasm':'application/javascript');response.end(file);}
  catch {network.push({path,status:404});response.writeHead(404).end();}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));
const url='http://127.0.0.1:'+server.address().port+'/';
const chrome=process.env.CHROME_PATH??(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':'chromium');
const profile=mkdtempSync(join(tmpdir(),'chess-incident-'));
const browser=spawn(chrome,['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],
  {windowsHide:true,stdio:'ignore'});
let socket;
const sleep=ms=>new Promise(done=>setTimeout(done,ms));
const waitFor=async operation=>{
  for(let iteration=0;iteration<100;iteration++){
    const answer=await operation();
    if(answer) return answer;
    await sleep(100);
  }
  throw new Error('Browser startup timed out');
};
try {
  const port=await waitFor(()=>{try{return readFileSync(join(profile,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0];}catch{return;}});
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const browserInfo=await (await fetch('http://127.0.0.1:'+port+'/json/version')).json();
  async function readCpu() {
    if(!browserInfo.webSocketDebuggerUrl) return;
    const connection=new WebSocket(browserInfo.webSocketDebuggerUrl);
    try {
      return await new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>reject(Error('Browser CPU snapshot timed out')),3000);
        connection.onopen=()=>connection.send(JSON.stringify({id:1,method:'SystemInfo.getProcessInfo'}));
        connection.onmessage=({data})=>{
          const reply=JSON.parse(data);
          if(reply.id!==1) return;
          clearTimeout(timer);
          resolve(reply.result?.processInfo);
        };
        connection.onerror=()=>{clearTimeout(timer);reject(Error('Browser CPU snapshot unavailable'));};
      });
    } catch { return; }
    finally {connection.close();}
  }
  socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
  await new Promise((done,reject)=>{socket.onopen=done;socket.onerror=reject;browser.once('error',reject);});
  const calls=new Map(),errors=[];
  let nextId=0;
  socket.onmessage=({data})=>{
    const message=JSON.parse(data);
    if(message.method==='Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description??message.params.exceptionDetails.text);
    if(message.method==='Runtime.consoleAPICalled'&&message.params.args[0]?.value==='[fairy-benchmark]') {
      console.info(...message.params.args.map(arg=>arg.value));
    }
    if(message.method==='Log.entryAdded'&&message.params.entry.level==='error') errors.push(message.params.entry.text);
    if(message.method==='Network.loadingFailed') network.push({error:message.params.errorText,type:message.params.type});
    if(message.id) {calls.get(message.id)?.(message);calls.delete(message.id);}
  };
  socket.onclose=()=>{
    for(const settle of calls.values()) settle({error:{message:'Browser debugging connection closed'}});
    calls.clear();
  };
  const rpc=(method,params={})=>new Promise((done,reject)=>{
    const id=++nextId;
    const timeout=setTimeout(()=>{
      calls.delete(id);
      reject(new Error(method+' timed out'));
    },params.awaitPromise?1_200_000:15_000);
    calls.set(id,message=>{
      clearTimeout(timeout);
      if(message.error) reject(new Error(message.error.message));
      else done(message.result);
    });
    socket.send(JSON.stringify({id,method,params}));
  });
  const evaluate=async(expression,awaitPromise=false)=>{
    const result=await rpc('Runtime.evaluate',{expression,awaitPromise,returnByValue:true});
    if(result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
    return result.result.value;
  };
  await rpc('Runtime.enable');await rpc('Log.enable');await rpc('Network.enable');
  if(Number(throttle)>1) await rpc('Emulation.setCPUThrottlingRate',{rate:Number(throttle)});
  await rpc('Page.navigate',{url});
  await waitFor(()=>evaluate('typeof window.runIncident === "function"'));
  const profiles=(process.env.FAIRY_PROFILES??'baseline,extra,expanded,proportional').split(',');
  const armName=process.env.FAIRY_ARM??'D', opponentName=process.env.FAIRY_OPPONENT_ARM??'A';
  if(combined&&(!Object.hasOwn(arms,armName)||!Object.hasOwn(arms,opponentName))) throw Error('Expected arms A, B, C, or D');
  const input=scenario==='fairy-combined-replay'?{
    positions:[rejectedOpening,...tacticalFixtures],arms:process.env.FAIRY_ARM?{[armName]:arms[armName]}:arms,
    seeds:(process.env.FAIRY_SEEDS??'2,7,12,17,29').split(',').map(Number),
  }:scenario==='fairy-tactics'?{positions:process.env.FAIRY_TACTICAL_ARCHIVE==='1'
    ? fixtures.map(fixture=>({...fixture,decisions:fixture.decisions.filter(([ply])=>[2,30,48,66,88].includes(ply))}))
    : tacticalFixtures,
    seeds:(process.env.FAIRY_SEEDS??'2,7,12').split(',').map(Number),
    modes:process.env.FAIRY_VERIFY==='off'?[false]:[false,true]}:
    scenario==='fairy-openings'?{profiles,seeds:(process.env.FAIRY_SEEDS??'29,137').split(',').map(Number)}:
    scenario==='fairy-presets'?{positions:fixtures,profiles}:scenario==='fairy-rejection'?{position:rejectedOpening,
    seeds:(process.env.FAIRY_SEEDS??'1,2,3,4,5,6,7,8,9,10,11,12').split(',').map(Number),
    profiles:process.env.FAIRY_PROFILES?profiles:['baseline']}:fairyScenario&&scenario!=='fairy-positions'?{
    seeds:(process.env.FAIRY_SEEDS??(scenario==='fairy-smoke'?'411':'411,772')).split(',').map(Number),
    limit:Number(process.env.FAIRY_PLIES??(scenario==='fairy-smoke'?10:100)),
    rival:sameFairy||rival==='previous'?'fairy':rival,concealment:concealmentScenario,verify:scenario==='fairy-tactical-match',
    ownArm:combined?{...arms[armName],name:armName}:undefined,
    rivalArm:combined&&sameFairy?{...arms[opponentName],name:opponentName}:undefined,
    smoke:scenario==='fairy-smoke',profile:process.env.FAIRY_PROFILE,
  }:fixtures;
  const cpuBefore=combined?await readCpu():undefined;
  const games=await evaluate(`window.runIncident(${JSON.stringify(input)},${JSON.stringify(scenario)})`,true);
  const cpuAfter=combined?await readCpu():undefined;
  const cpuSeconds=cpuBefore&&cpuAfter?cpuAfter.reduce((sum,process)=>
    sum+Math.max(0,process.cpuTime-(cpuBefore.find(previous=>previous.id===process.id)?.cpuTime??0)),0):undefined;
  const variant=join(buildRoot,'ai','fairy','vendor','fairy-schrodinger.wasm');
  const fairyWasmSha256=fairyScenario?createHash('sha256').update(readFileSync(variant)).digest('hex'):undefined;
  const record=JSON.stringify({ref,scenario,throttle,rivalRef:sameFairy?commit:fairyScenario?references[rival]:undefined,
    fairyWasmSha256,network,errors,cpuSeconds,games});
  if(output) writeFileSync(output,record+'\n');
  else console.log(record);
  const decisions=games.flatMap(game=>game.outputs);
  if(scenario==='95'||scenario==='games'||/^m[12]p\d+$/.test(scenario)) {
    const failures=decisions.filter(row=>row.fallback||row.error||row.depth===0&&!['TACTICAL_SHORTCUT','FORCED_LEGAL_MOVE','PROVEN_MATE'].includes(row.source));
    const expected=scenario==='95'?95:scenario==='games'?undefined:1;
    if(failures.length||expected!==undefined&&decisions.length!==expected||scenario==='games'&&games.some(game=>game.result==='incomplete')) {
      throw new Error(`Incident acceptance failed on ${failures.length}/${decisions.length} decisions or a complete game was missing`);
    }
  }
} finally {
  socket?.close();browser.kill();server.closeAllConnections();server.close();
}
