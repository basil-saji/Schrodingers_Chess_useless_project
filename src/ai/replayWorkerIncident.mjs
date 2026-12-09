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
function loadExport(path) {
  if(!path) throw new Error('Set SCHRODINGER_GAME_EXPORT to the Game Debug Export path');
  const markdown=readFileSync(path,'utf8');
  const observer=markdown.match(/^- AI: (White|Black)\s*$/m)?.[1].toLowerCase();
  const mapping=markdown.split('## Piece Mapping')[1]?.split('## Move History')[0]??'';
  const powers=Object.fromEntries([...mapping.matchAll(/^(?:White|Black) \| ([A-H][1-8]) \| \w+ \| (\w+)\s*$/gm)]
    .map(match=>[match[1].toLowerCase(),match[2].toLowerCase()]));
  const history=markdown.split('## Move History')[1]?.split('## AI Search Telemetry')[0]??'';
  const decisions=[], moves=[];
  for(const match of history.matchAll(/^(\d+) \| (White|Black) \| [^|]+ \| ([A-H][1-8]) → ([A-H][1-8])([^\r\n]*)/gm)) {
    if(Number(match[1])!==moves.length+1) throw new Error('Noncontiguous move history');
    const promotion=match[5].match(/Promoted to (Queen|Rook|Bishop|Knight)/i)?.[1].toLowerCase();
    moves.push((match[3]+match[4]).toLowerCase()+(promotion?(promotion==='knight'?'n':promotion[0]):''));
    if(match[2].toLowerCase()===observer) decisions.push([Number(match[1])]);
  }
  if(!observer||Object.keys(powers).length!==32||!moves.length||!decisions.length) throw new Error('Incomplete Game Debug Export');
  return {observer,powers,moves,decisions};
}
const read=(path)=>ref==='working'?readFileSync(join(repo,path),'utf8'):
  execFileSync('git',['show',`${ref}:${path}`],{cwd:repo,encoding:'utf8',stdio:['ignore','pipe','pipe']});
const sources=['game/engine.ts','ai/ai.worker.ts','ai/buildIdentity.ts','ai/beliefMemory.ts','ai/jointBelief.ts',
  'ai/threatBelief.ts','ai/browserWorker.ts','ai/workerProtocol.ts','ai/stockfish/position.ts','ai/stockfish/search.ts',
  'ai/stockfish/uci.ts','ai/stockfish/vendor/stockfish-19-lite-single.js','ai/stockfish/vendor/stockfish-19-lite-single.wasm',
  'ai/stockfish/vendor/stockfish-19-schrodinger.js','ai/stockfish/vendor/stockfish-19-schrodinger.wasm'];
for(const path of sources) {
  let contents;
  try {
    contents=path.endsWith('.wasm')?(ref==='working'?readFileSync(join(src,path)):
      execFileSync('git',['show',`${ref}:src/${path}`],{cwd:repo,stdio:['ignore','pipe','pipe'],maxBuffer:5*1024*1024})):read('src/'+path);
  } catch {continue;}
  mkdirSync(dirname(join(buildRoot,path)),{recursive:true});
  writeFileSync(join(buildRoot,path),contents);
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
const derived=scenario==='stockfish'||scenario==='stockfish-duel'||scenario==='stockfish-random'||scenario==='stockfish-tactics';
writeFileSync(join(buildRoot,'replay.ts'),`
import {AI_SEARCH_GRACE_MS,AI_SEARCH_TIME_BUDGET_MS,AI_WORKER_TRANSPORT_MS,workerFallbackReport,
  createGame,createBeliefs,toPublicState,updateBeliefs,applyMove,applyAiIntent,allLegalMoves,inCheck} from './game/engine';
${driver}
${derived?`import {projectMemory,remember} from './ai/beliefMemory';
import {powerBit} from './ai/jointBelief';
import {adaptWorld,toUci} from './ai/stockfish/position';
import {createUciEngine} from './ai/stockfish/uci';`:''}
const loadGame=(fixture,number)=>{
  if(fixture.seed!==undefined) return createGame(rand(fixture.seed));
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
${derived?`
function scoreRecordedGames(games) {
  const values={pawn:100,knight:320,bishop:330,rook:500,queen:900,king:0};
  const stats={};
  const playable=state=>state.status==='playing'?allLegalMoves(state,state.turn):[];
  const winsNow=state=>playable(state).some(move=>applyMove(state,move)?.winner===state.turn);
  for(const match of games) {
    let game=createGame(rand(match.seed));
    for(const row of match.decisions) {
      const after=applyMove(game,intent(row.move));
      if(!after) throw Error('Illegal recorded decision: '+row.move);
      const group=stats[row.used]??={moves:0,materialCaptured:0,missedImmediateWin:0,allowedAvoidableImmediateWin:0};
      group.moves++;
      const victim=game.pieces.find(piece=>piece.id===after.lastMove?.capturedPieceId);
      if(victim) group.materialCaptured+=values[victim.power];
      if(after.winner!==game.turn&&winsNow(game)) group.missedImmediateWin++;
      if(winsNow(after)&&playable(game).some(move=>!winsNow(applyMove(game,move)))) {
        group.allowedAvoidableImmediateWin++;
      }
      game=after;
    }
    if(game.winner!==match.winner||game.reason!==match.reason) throw Error('Recorded outcome differs');
  }
  return stats;
}
async function checkRandomGames(plyLimit) {
  const games=[];
  for (const seed of [411,411,772,772]) {
    const stockfishSide=games.length%2?'black':'white';
    const random=rand(seed);
    let game=createGame(random);
    const seats={white:createBrowserAiWorker(),black:createBrowserAiWorker()};
    const beliefs=Object.fromEntries(['white','black'].map(side=>[side,createBeliefs(toPublicState(game,side),side)]));
    const decisions=[];
    try {
      while(game.status==='playing'&&decisions.length<plyLimit) {
        const side=game.turn, view=toPublicState(game,side);
        const requested=side===stockfishSide?'stockfish19':'legacy';
        const report=await seats[side].request(view,beliefs[side],performance.now(),true,seed*1000+decisions.length,requested);
        if(!report) throw new Error('No worker response');
        const answer=applyAiIntent(game,view,report.finalCandidateScores.map(candidate=>candidate.move),beliefs[side]);
        if(!answer) throw new Error('No referee-validated move');
        const sf=report.diagnostics?.stockfish;
        decisions.push({side,requested,used:answer.fallback?answer.mechanism:sf?.used??(requested==='legacy'?'legacy':'worker-fallback'),
          reason:sf?.reason,category:sf?.fallbackCategory,worlds:sf?.crossWorld,samples:sf?.sampled,
          valid:!answer.fallback,ms:report.elapsedMs,source:report.source,move:toUci(answer.next.lastMove)});
        for(const observer of ['white','black']) {
          beliefs[observer]=updateBeliefs(beliefs[observer],toPublicState(game,observer),toPublicState(answer.next,observer));
        }
        game=answer.next;
      }
      games.push({seed,stockfishSide,decisions,status:game.status,winner:game.winner,reason:game.reason});
    } finally {
      for(const seat of Object.values(seats)) seat.reset();
    }
  }
  return games;
}
async function checkStockfish(duel) {
  const price={pawn:100,knight:320,bishop:330,rook:500,queen:900,king:20000};
  // Offline only. No actual opponent assignment from this referee calculation
  // is sent to either search backend.
  function immediateExposure(state){
    if(state.status==='over') return 0;
    let worst=0;
    for(const move of allLegalMoves(state,state.turn)){
      const after=applyMove(state,move), id=after?.lastMove?.capturedPieceId;
      if(!id) continue;
      const captured=state.pieces.find(piece=>piece.id===id);
      let recapture=0;
      if(after.status==='playing') for(const reply of allLegalMoves(after,after.turn)){
        if(toUci(reply).slice(2,4)!==toUci(move).slice(2,4)) continue;
        const restored=applyMove(after,reply)?.lastMove?.capturedPieceId;
        const piece=after.pieces.find(piece=>piece.id===restored);
        recapture=Math.max(recapture,piece?price[piece.power]:0);
      }
      worst=Math.max(worst,(captured?price[captured.power]:0)-recapture);
    }
    return worst;
  }
  function setup(plies) {
    const base=createGame(()=>.25);
    const pieces=base.pieces.map(piece=>({...piece,power:piece.visual}));
    let state={...base,pieces,initialPieces:pieces,positionCounts:undefined,checkHistory:[false]};
    for(const move of plies) state=applyMove(state,intent(move));
    return state;
  }
  function observe(state,synthetic=false) {
    const side=state.turn,view=toPublicState(state,side);
    const beliefs=createBeliefs(synthetic?{...view,history:[],lastMove:undefined,ownKingInCheck:undefined}:view,side);
    // Synthetic public facts for this test. Four original enemy pieces are
    // deliberately ambiguous between knight and rook across complete inventories.
    const opponent=side==='white'?'black':'white';
    const facts=Object.fromEntries(view.roster.filter(piece=>piece.side===opponent).map(piece=>[
      piece.id,['rook','knight'].includes(piece.visual)?powerBit('rook')|powerBit('knight'):powerBit(piece.visual),
    ]));
    const memory=remember(beliefs.memory,view.history.length,view.pieces,undefined,facts);
    const inferred=projectMemory(memory);
    return {view,beliefs:{...beliefs,...inferred.candidates,memory,probabilities:inferred.probabilities}};
  }
  if(duel){
    const fixture=(strong,power)=>{
      const base=setup([]);
      const squares=strong==='white'?['f6',power==='queen'?'g6':'a7','h8']:['f3',power==='queen'?'g3':'a2','h1'];
      const roles=[
        base.pieces.find(piece=>piece.side===strong&&piece.power==='king'),
        base.pieces.find(piece=>piece.side===strong&&piece.power===power),
        base.pieces.find(piece=>piece.side!==strong&&piece.power==='king'),
      ];
      return {...base,turn:strong,pieces:roles.map((piece,i)=>({...piece,square:square(squares[i]),hasMoved:true})),
        castling:{white:{kingSide:false,queenSide:false},black:{kingSide:false,queenSide:false}}};
    };
    const matches=[];
    for(const [material,initialSide] of [['queen','white'],['rook','black']]) {
      for(const derivedSide of ['white','black']) {
        const clients={white:createBrowserAiWorker(),black:createBrowserAiWorker()};
        let state=fixture(initialSide,material);
        const decisions=[];
        try {
          for(const side of ['white','black']) {
            const {view,beliefs}=observe({...state,turn:side},true);
            await clients[side].request(view,beliefs,performance.now(),false,2703,side===derivedSide?'stockfish19':'legacy');
          }
          for(let ply=0;ply<16&&state.status==='playing';ply++) {
            const {view,beliefs}=observe(state,true);
            const backend=state.turn===derivedSide?'stockfish19':'legacy';
            const started=performance.now();
            const report=await clients[state.turn].request(view,beliefs,started,true,2704+ply,backend);
            if(!report) throw Error('No decision returned in paired benchmark');
            const accepted=applyAiIntent(state,view,report.finalCandidateScores.map(candidate=>candidate.move),beliefs);
            if(!accepted) throw Error('No legal move in paired benchmark');
            decisions.push({backend,used:report.diagnostics?.stockfish?.used??'legacy',move:toUci(accepted.next.lastMove),
              ms:performance.now()-started,depth:report.completedDepth,source:report.source,reason:report.diagnostics?.stockfish?.reason,
              fallback:accepted.fallback});
            state=accepted.next;
          }
        } finally {for(const client of Object.values(clients)) client.reset();}
        matches.push({material,initialSide,derivedSide,plies:state.history.length,
          result:state.status==='over'?state.reason:'ply limit',winner:state.winner,decisions});
      }
    }
    return {matches};
  }
  const rows=[], client=createBrowserAiWorker();
  const cases=[
    setup([]),setup(['e2e4']),setup(['d2d4','d7d5','g1f3','g8f6']),
    setup(['e2e4','a7a6','e4e5','d7d5']),
  ];
  for(const [index,state] of cases.entries()) {
    const {view,beliefs}=observe(state);
    for(const backend of ['stockfish19','legacy']) {
      const started=performance.now();
      const report=await client.request(view,beliefs,started,true,107+index,backend);
      const accepted=applyAiIntent(state,view,report.finalCandidateScores.map(candidate=>candidate.move),beliefs);
      rows.push({case:index+1,backend,used:report.diagnostics?.stockfish?.used??'legacy',detail:report.diagnostics?.stockfish,
        valid:!!accepted&&!accepted.fallback,ms:performance.now()-started,depth:report.completedDepth,nodes:report.nodes,
        exposure:accepted?immediateExposure(accepted.next):null,failure:report.diagnostics?.workerExecution?.failure});
    }
  }
  client.reset();

  const reference=createUciEngine();
  const rules=[];
  try {
    await reference.ready(performance.now()+3000);
    const castling=setup(['e2e4','e7e5','g1f3','g8f6','f1e2','f8e7']);
    const promotion=setup([]);
    const select=(side,power,at)=>({...promotion.pieces.find(piece=>piece.side===side&&piece.power===power),
      square:square(at),hasMoved:true});
    promotion.pieces=[select('white','king','h1'),select('black','king','h8'),
      select('white','pawn','a7'),select('black','rook','b8')];
    for(const [label,state] of [['castling',castling],['en passant',cases[3]],['capture promotion',promotion]]) {
      const position=adaptWorld(state);
      if('reason' in position) throw Error(position.reason);
      const moves=await reference.legalMoves(position,performance.now()+500);
      if(moves.size!==position.legal.size||[...moves].some(move=>!position.legal.has(move))) throw Error(label+' perft differs');
      rules.push({label,moves:moves.size});
    }
    const mate=setup(['f2f3','e7e5','g2g4','d8h4']);
    const mateFen='rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3';
    const mateMoves=await reference.legalMoves({command:'position fen '+mateFen},performance.now()+500);
    if(mate.reason!=='Checkmate'||!('reason' in adaptWorld(mate))||mateMoves.size!==0) throw Error('Checkmate parity failed');
    rules.push({label:'checkmate',moves:mateMoves.size});
  } finally {reference.retire();}
  let incompatible=0;
  for(let seed=1;seed<=40;seed++) if('reason' in adaptWorld(createGame(rand(seed)))) incompatible++;
  return {rows,rules,incompatible,totalOpenings:40};
}`:''}
async function play(fixture,counter,limit,fullGame=false,backend) {
  const client=createBrowserAiWorker(),observer=fixture.observer;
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
        const start=performance.now();
        const report=await client.request(previous,beliefs,start,true,100000+counter*1000+ply,backend);
        if(!report) throw Error('missing response');
        tested=applyAiIntent(game,previous,report.finalCandidateScores.map(row=>row.move),beliefs);
        if(!tested) throw Error('no legal applied move at '+ply);
        const diagnostics=report.diagnostics;
        outputs.push({ply,source:report.source,termination:report.termination,checkpoint:diagnostics?.workerExecution?.checkpoint,
          error:diagnostics?.workerExecution?.failure,ready:diagnostics?.workerExecution?.ready,depth:report.completedDepth,
          nodes:report.nodes,moveMs:performance.now()-start,engineMs:report.elapsedMs,
          beliefMs:report.stages?.belief,inferenceMs:diagnostics?.belief?.inferenceMs,
          threatMs:diagnostics?.belief?.threatMs,observed:diagnostics?.belief?.snapshot?.ply,
          heap:performance.memory?.usedJSHeapSize, fallback:tested.fallback,mechanism:tested.mechanism,
          stockfish:diagnostics?.stockfish});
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
window.runIncident=async (fixtures,scenario)=>{
  ${derived?`if(scenario==='stockfish-tactics') return scoreRecordedGames(fixtures);
  return scenario==='stockfish-random' ? checkRandomGames(fixtures.variantPlyLimit) : checkStockfish(scenario==='stockfish-duel');`:''}
  if(scenario==='games') return [
    await play({observer:'white'},29,280,true),
    await play({observer:'black'},137,280,true),
  ];
  if(scenario==='stockfish-replay') return [await play(fixtures,1,Infinity,false,'stockfish19')];
  if(scenario==='stockfish-random-replay') {
    const results=[];
    for(const [index,game] of fixtures.entries()) {
      const decisions=game.decisions.flatMap((row,ply)=>row.requested==='stockfish19'&&
        (row.category==='incompatible'||ply<4)?[[ply+1]]:[]);
      if(decisions.length) results.push(await play({seed:game.seed,observer:game.stockfishSide,
        decisions,moves:game.decisions.map(row=>row.move)},index+1,Infinity,false,'stockfish19'));
    }
    return results;
  }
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
  socket=new WebSocket(pages.find(page=>page.type==='page').webSocketDebuggerUrl);
  await new Promise((done,reject)=>{socket.onopen=done;socket.onerror=reject;browser.once('error',reject);});
  const calls=new Map(),errors=[];
  let nextId=0;
  socket.onmessage=({data})=>{
    const message=JSON.parse(data);
    if(message.method==='Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.exception?.description??message.params.exceptionDetails.text);
    if(message.method==='Log.entryAdded'&&message.params.entry.level==='error') errors.push(message.params.entry.text);
    if(message.method==='Network.loadingFailed') network.push({error:message.params.errorText,type:message.params.type});
    if(message.id) {calls.get(message.id)?.(message);calls.delete(message.id);}
  };
  const rpc=(method,params={})=>new Promise((done,reject)=>{
    const id=++nextId;
    calls.set(id,message=>message.error?reject(new Error(message.error.message)):done(message.result));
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
  const input=scenario==='stockfish-random'?{variantPlyLimit:Number(process.env.SCHRODINGER_BROWSER_PLIES??12)}:
    scenario==='stockfish-random-replay'||scenario==='stockfish-tactics'?
      JSON.parse(readFileSync(process.env.SCHRODINGER_RANDOM_REPORT,'utf8')).games:
    scenario==='stockfish-replay'?loadExport(process.env.SCHRODINGER_GAME_EXPORT):fixtures;
  const games=await evaluate(`window.runIncident(${JSON.stringify(input)},${JSON.stringify(scenario)})`,true);
  const record=JSON.stringify({ref,scenario,throttle,network,errors,games});
  if(output) writeFileSync(output,record+'\n');
  else console.log(record);
  if(scenario==='stockfish') {
    const usable=games.rows.filter(row=>row.used==='stockfish19'&&row.valid&&row.detail.crossWorld>=2);
    if(usable.length<2) throw new Error('Expected multiple real Stockfish cross-world decisions');
  }
  if(scenario==='stockfish-random'&&games.some(game=>game.decisions.some(row=>row.category==='incompatible'))) {
    throw new Error('Stockfish encountered a rules incompatibility in the randomized browser games');
  }
  if(scenario==='stockfish-random-replay'&&games.some(game=>game.outputs.some(row=>row.stockfish?.fallbackCategory==='incompatible'))) {
    throw new Error('The recorded Stockfish compatibility failure recurred');
  }
  const decisions=derived?[]:games.flatMap(game=>game.outputs);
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
