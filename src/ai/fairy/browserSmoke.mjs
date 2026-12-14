import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { resolve, extname, sep } from 'node:path';
import { readFile } from 'node:fs/promises';

let networkAvailable=true;
const [directory,mode='normal']=process.argv.slice(2);
if(!directory||!['normal','slow','offline','recovery','drain','checkmate','mobile'].includes(mode))
  throw Error('Usage: node ai/fairy/browserSmoke.mjs <production-build> [normal|slow|offline|recovery|drain|checkmate|mobile]');
const expectConcealment=process.env.FAIRY_SMOKE_EXPECT_CONCEALMENT==='1';
const expectVerification=process.env.FAIRY_SMOKE_EXPECT_TACTICAL_VERIFICATION!=='0';
const active=resolve(directory);
const urlPromise=()=> 'http://127.0.0.1:'+server.address().port+'/';
const mime = {'.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json',
  '.webmanifest':'application/manifest+json','.wasm':'application/wasm','.svg':'image/svg+xml'};
const server=createServer(async(req,res)=>{
  if(!networkAvailable) {res.writeHead(503).end();return;}
  const path=new URL(req.url,'http://localhost').pathname;
  if(mode==='slow'&&path.includes('fairy-schrodinger')&&path.endsWith('.wasm')) await new Promise(done=>setTimeout(done,1600));
  const file=resolve(active,'.'+(path==='/'?'/index.html':path));
  if(!file.startsWith(active+sep)) {res.writeHead(400).end();return;}
  try {
    let bytes=await readFile(file);
    if(mode==='drain'&&path.includes('fairy-schrodinger')&&path.endsWith('.js')) {
      // Keep the real WASM search and delay just the first UCI terminal reply.
      bytes=Buffer.concat([Buffer.from(`(() => {
        let sent = false;
        const post = self.postMessage.bind(self);
        self.postMessage = (line, ...args) => {
          if (!sent && typeof line === 'string' && line.startsWith('bestmove ')) {
            sent = true;
            setTimeout(() => post(line, ...args), 130);
          } else post(line, ...args);
        };
      })();\n`),bytes]);
    }
    res.writeHead(200,{'Content-Type':mime[extname(file)]??'application/octet-stream','Cache-Control':'no-store'}).end(bytes);
  }
  catch {res.writeHead(404).end();}
});
await new Promise(done=>server.listen(0,'127.0.0.1',done));

const url=urlPromise();
const chromePath=process.env.CHROME_PATH??(process.platform==='win32'
  ?'C:/Program Files/Google/Chrome/Application/chrome.exe':'chromium');
const profile=mkdtempSync(join(tmpdir(),'schrodinger-worker-smoke-'));
const flags=['--headless=new','--disable-gpu','--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'];
if(process.env.CHROME_NO_SANDBOX==='1') flags.unshift('--no-sandbox');
const browser=spawn(chromePath,flags,{windowsHide:true,stdio:'ignore'});
const childError=new Promise((_,reject)=>browser.once('error',reject));
let socket;
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function until(fn,label) {
  for(let attempt=0;attempt<100;attempt++) {
    const result=await fn();
    if(result) return result;
    await wait(100);
  }
  throw Error('Timed out waiting for '+label);
}
async function run() {
  const portFile=join(profile,'DevToolsActivePort');
  const port=await until(()=>{
    if(!existsSync(portFile)) return;
    try {
      const value=readFileSync(portFile,'utf8').split(/\r?\n/)[0];
      return /^\d+$/.test(value)?value:undefined;
    } catch(error) {
      if(error.code!=='EBUSY'&&error.code!=='ENOENT') throw error;
    }
  },'Chrome port');
  const pages=await (await fetch('http://127.0.0.1:'+port+'/json/list')).json();
  const page=pages.find(target=>target.type==='page');
  if(!page?.webSocketDebuggerUrl) throw Error('Chrome did not return a debuggable page');
  socket=new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Timed out opening the Chrome WebSocket')),5000);
    socket.onopen=()=>{clearTimeout(timer);resolve();};
    socket.onerror=event=>{clearTimeout(timer);reject(Error(event.message??'Chrome WebSocket failed to open'));};
  });
  let id=0;
  const pending=new Map();
  const errors=[];
  socket.onmessage=({data})=>{
    const message=JSON.parse(data);
    if(message.method==='Runtime.exceptionThrown') {
      errors.push(message.params.exceptionDetails.exception?.description??message.params.exceptionDetails.text);
    }
    if(message.id) {
      pending.get(message.id)?.resolve(message);
      pending.delete(message.id);
    }
  };
  socket.onclose=event=>{
    for(const {method,reject} of pending.values()) reject(Error(`Chrome WebSocket closed during ${method} (${event.code})`));
    pending.clear();
  };
  const rpc=async(method,params={})=>{
    const serial=++id;
    const response=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(serial);reject(Error(`Chrome did not answer ${method}`));},18000);
      pending.set(serial,{method,resolve:message=>{clearTimeout(timer);resolve(message);},reject:error=>{clearTimeout(timer);reject(error);}});
      socket.send(JSON.stringify({id:serial,method,params}));
    });
    if(response.error) throw Error(response.error.message);
    return response.result;
  };
  const evaluate=async expression=>(await rpc('Runtime.evaluate',{expression,returnByValue:true})).result.value;
  const click=selector=>evaluate('document.querySelector('+JSON.stringify(selector)+').click()');
  await rpc('Page.enable');
  await rpc('Runtime.enable');
  if(mode==='mobile'||mode==='checkmate'&&process.env.FAIRY_SMOKE_MOBILE==='1') {
    const width=Number(process.env.FAIRY_SMOKE_WIDTH??390),height=Number(process.env.FAIRY_SMOKE_HEIGHT??844);
    await rpc('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:true,
      screenOrientation:{type:width>height?'landscapePrimary':'portraitPrimary',angle:width>height?90:0}});
    await rpc('Emulation.setTouchEmulationEnabled',{enabled:true,maxTouchPoints:5});
  }

  if(mode==='slow') await rpc('Emulation.setCPUThrottlingRate',{rate:4});
  await rpc('Page.addScriptToEvaluateOnNewDocument',{source:`
    Math.random=()=>window.humanWhite?0.1:0.9;
    const scriptedMate=${JSON.stringify(mode)}==='checkmate';
    // Fisher–Yates indices that give both sides orthodox movement powers.
    const classical=[0,1,2,3,4,5,6,7,2,2,4,0,1,0,0];
    window.seed=29;
    window.shuffleIndex=0;
    const random=Crypto.prototype.getRandomValues;
    Crypto.prototype.getRandomValues=function(values) {
      if(values instanceof Uint32Array && values.length===1) {
        if(scriptedMate && window.shuffleIndex<30) {
          const step=window.shuffleIndex++%15;
          values[0]=Math.floor((classical[step]+.5)/(16-step)*2**32);
          return values;
        }
        values[0]=window.seed=(Math.imul(window.seed,1664525)+1013904223)>>>0;
        return values;
      }
      return random.call(this,values);
    };
    const blob=URL.createObjectURL;
    URL.createObjectURL=function(value){
      if(value.type.includes('markdown')) value.text().then(text=>window.gameExport=text);
      return blob(value);
    };
    HTMLAnchorElement.prototype.click=function(){};
    const Native=Worker;
    window.workerStarts=0;
    window.decisions=[];
    window.Worker=class extends Native {
      constructor(...args){
        super(...args);
        const serial=++window.workerStarts;
        if(${JSON.stringify(mode)}==='recovery'&&serial===1) {
          super.terminate();
          setTimeout(()=>this.dispatchEvent(new ErrorEvent('error',{message:'Injected worker load failure'})),0);
        }
      }
      postMessage(data){
        if(data.publicState) {
          const observer=data.beliefs.observer;
          window.decisions.push({ply:data.beliefs.memory.ply,worker:window.workerStarts,
            privateView:data.publicState.roster.every(piece=>!('power' in piece)) &&
              data.publicState.pieces.every(piece=>('power' in piece)===(piece.side===observer)) &&
              Object.keys(data.publicState.ownOriginalPowers).every(id=>id.startsWith(observer+'-'))});
          if(scriptedMate) {
            // Replay White's two moves in Fool's Mate through the real UI/referee.
            const move=window.decisions.length===1
              ? {from:{row:6,col:5},to:{row:5,col:5}}
              : {from:{row:6,col:6},to:{row:4,col:6}};
            setTimeout(()=>this.dispatchEvent(new MessageEvent('message',{data:{type:'result',id:data.id,report:{
              elapsedMs:1, completedDepth:0, perWorldRootScores:[], finalCandidateScores:[{move}],
            }}})),0);
            return;
          }
          // The sampling seed is independent of the test's setup seed.
          return super.postMessage({...data,seed:411000+data.beliefs.memory.ply});
        }
        return super.postMessage(data);
      }
    };
  `});
  const landing=()=>until(()=>evaluate('!!document.querySelector(".match-home-primary")'),'main menu');
  const humanReply=async()=>{
    const squares=await until(()=>evaluate('document.querySelectorAll(".match-square[data-grabbable]").length'),'human turn');
    for(let index=0;index<squares;index++) {
      await evaluate(`document.querySelectorAll(".match-square[data-grabbable]")[${index}].click()`);
      if(await evaluate('!!document.querySelector(".match-target")')) {
        await evaluate('document.querySelector(".match-target").parentElement.click()');
        return true;
      }
    }
    return false;
  };
  await rpc('Page.navigate',{url});
  await landing();
  if(await evaluate('!!document.querySelector("select")')) throw Error('Home still exposes an engine selector');
  if(mode==='offline'||mode==='mobile'&&process.env.FAIRY_SMOKE_OFFLINE==='1') {
    await until(()=>evaluate('!!navigator.serviceWorker.controller'),'PWA controller');
    networkAvailable=false;
    await rpc('Network.enable');
    await rpc('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    await rpc('Page.reload');
    await landing();
  }
  if(mode==='mobile') {
    const point=selector=>evaluate(`(()=>{const item=document.querySelector(${JSON.stringify(selector)});
      item.scrollIntoView({block:'nearest'}); const box=item.getBoundingClientRect();
      return {x:box.x+box.width/2,y:box.y+box.height/2};})()`);
    const tap=async selector=>{
      await rpc('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[await point(selector)]});
      await rpc('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    };
    await evaluate('window.humanWhite=true');
    await tap('.match-home-primary');
    const board=await until(()=>evaluate(`(()=>{
      const grid=document.querySelector(".match-board"), panel=document.querySelector(".match-panel");
      if(!grid) return;
      const box=grid.getBoundingClientRect(), aside=panel.getBoundingClientRect();
      return {width:innerWidth,height:innerHeight,boardWidth:box.width,boardHeight:box.height,boardBottom:box.bottom,
        overflow:document.documentElement.scrollWidth>innerWidth,
        scrollable:document.documentElement.scrollHeight>innerHeight+40,
        sidebar:aside.left>=box.right, toolbarHeight:panel.querySelector("button").getBoundingClientRect().height,
        touch:getComputedStyle(grid.querySelector("[data-grabbable]")).touchAction};
    })()`),'mobile board');
    if(board.width!==Number(process.env.FAIRY_SMOKE_WIDTH??390)||board.overflow||
       Math.abs(board.boardWidth-board.boardHeight)>1||board.boardBottom>board.height||
       board.toolbarHeight<44||!board.touch.includes('pan-y')||
       (board.width>board.height?!board.sidebar:board.boardWidth<board.width-24))
      throw Error('Mobile layout constraints failed: '+JSON.stringify(board));
    const own='.match-square[data-grabbable]';
    if(board.scrollable&&board.height>board.width) {
      const {x,y}=await point(own);
      await rpc('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
      for(const offset of [15,45,85,130]) {
        await rpc('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x,y:y-offset}]});
        await wait(18);
      }
      await rpc('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      await until(()=>evaluate('scrollY>10&&!document.querySelector(".match-square.is-selected")'),'page scroll from a piece');
      await evaluate('scrollTo(0,0)');
    }
    const count=await evaluate(`document.querySelectorAll(${JSON.stringify(own)}).length`);
    let found=false;
    for(let i=0;i<count&&!found;i++) {
      const label=await evaluate(`document.querySelectorAll(${JSON.stringify(own)})[${i}].getAttribute("aria-label")`);
      await tap(`.match-square[aria-label="${label}"]`);
      found=await evaluate('!!document.querySelector(".match-target")');
    }
    if(!found) throw Error('Touch selection did not show legal moves');
    await tap('.match-square:has(.match-target)');
    await until(()=>evaluate('document.querySelector(".match-history-header")?.textContent.includes("2 half-moves")'),'reply to a touch move');
    await tap('.match-forfeit');
    await until(()=>evaluate('!!document.querySelector(".result-panel")'),'mobile result');
    await tap('.view-toggle button:last-child');
    if(!await evaluate('document.querySelector(".view-toggle button:last-child").getAttribute("aria-selected")==="true" && document.documentElement.scrollWidth<=innerWidth'))
      throw Error('Mobile result view could not be switched');
    if(board.height>board.width&&!await evaluate('document.querySelector(".gameover-actions").getBoundingClientRect().bottom<=document.querySelector(".result-panel .match-history-header").getBoundingClientRect().top'))
      throw Error('Result actions are below the move history');
    if(errors.length) throw Error(errors.join('\n'));
    console.log(JSON.stringify({mode,...board,touchMove:true,resultView:true}));
    return;
  }
  if(mode==='checkmate') {
    await evaluate('window.shuffleIndex=0');
    await click('.match-home-primary');
    const from=(square)=>`.match-square[data-grabbable][aria-label^="${square},"]`;
    const move=async(a,b)=>{
      await until(()=>evaluate(`!!document.querySelector(${JSON.stringify(from(a))})`),a+' to move');
      await click(from(a));
      await until(()=>evaluate(`!!document.querySelector('.match-square[aria-label="${b}"] .match-target')`),b+' target');
      await click(`.match-square[aria-label="${b}"]`);
    };
    await move('e7','e5');
    await move('d8','h4');
    await until(()=>evaluate('!!document.querySelector(\'.is-last[aria-label^="h4,"]\') && !document.querySelector("dialog[open]")'),'visible final move before dialog');
    await until(()=>evaluate('document.querySelector("dialog[open]")?.textContent.includes("Black won by checkmate")'),'checkmate dialog');
    if(await evaluate('document.activeElement.textContent.trim()!=="Review game"')) throw Error('Review did not receive focus');
    if(!await evaluate('(()=>{const box=document.querySelector("dialog").getBoundingClientRect();return box.left>=0&&box.right<=innerWidth&&box.top>=0&&box.bottom<=innerHeight;})()'))
      throw Error('Game result dialog exceeds the viewport');
    await click('dialog .game-button-primary');
    await until(()=>evaluate('document.querySelector(\'.view-toggle [aria-selected="true"]\')?.textContent==="Final position"'),'final position review');
    if(errors.length) throw Error(errors.join('\n'));
    console.log(JSON.stringify({mode,finalMove:'d8h4',result:'Black won by checkmate',review:'Final position'}));
    return;
  }
  const games=[];
  // Start immediately, then restart during a pending search and play both colors.
  await click('.match-home-primary');
  const labels=await evaluate(`[...document.querySelectorAll('.match-header-controls button, .match-panel-toolbar button, .match-navigation button')]
    .map(button=>button.textContent.trim())`);
  if(!labels.includes('Main menu')||!labels.includes('Flip board')||labels.some(label=>/[←→↓↑⇅‹›⏮⏭]/u.test(label)))
    throw Error('Gameplay buttons still contain legacy glyphs: '+JSON.stringify(labels));
  if(mode==='normal') {
    await until(()=>evaluate('window.decisions.length===1'),'pending first search');
    await click('.match-forfeit');
    await until(()=>evaluate('!!document.querySelector(".result-panel")'),'forfeit during search');
    await evaluate('window.seed=29');
    await click('.result-panel .game-button-primary');
  }
  for(const humanWhite of [false,true,false]) {
    if(humanWhite&&!await humanReply()) throw Error('No human opening move');
    const ply=humanWhite?2:1;
    await until(()=>evaluate(`document.querySelector(".match-history-header")?.textContent.includes("${ply} half-move")`),'first AI move');
    if(await evaluate('!!document.querySelector(".match-panel > p.match-history[role=status]")'))
      throw Error('The gameplay panel shows engine attribution after a move');
    await click('.match-forfeit');
    await until(()=>evaluate('!!document.querySelector(".result-panel")'),'result');
    const resultLabels=await evaluate(`[...document.querySelectorAll('.result-screen .match-menu, .gameover-actions button')]
      .map(button=>button.textContent.trim())`);
    if(JSON.stringify(resultLabels)!==JSON.stringify(['Main menu','Export game','Start new game']))
      throw Error('Unexpected result button labels: '+JSON.stringify(resultLabels));
    await evaluate('window.gameExport=null;[...document.querySelectorAll("button")].find(button=>button.textContent.trim()==="Export game").click()');
    const output=await until(()=>evaluate('window.gameExport'),'game export');
    if(!output.includes('"used":"fairy"')||!output.includes('requested engine fairy, applied engine')||!output.includes('Fairy READY')||
       output.includes('WORKER_FALLBACK')||output.includes('ERROR_FALLBACK'))
      throw Error(output.split('\n').filter(line=>line.includes('backend')||line.includes('worker stage')).join('\n'));
    if(mode==='recovery'&&!output.includes('Fairy initialization recovered after worker-load'))
      throw Error('Recovery reason was not exported');
    if(output.includes('"concealment":{')!==expectConcealment)
      throw Error('The production concealment setting did not match the test configuration');
    if(output.includes('"verification":{')!==expectVerification)
      throw Error('The production tactical verification setting did not match the test configuration');
    const [,budget]=/budget configured\/effective\/grace\/watchdog 2500\/([\d.]+)\/[^/]+\/2615 ms/.exec(output)??[];
    if(Number(budget)<2350||!output.includes('"targetWorlds":5')) throw Error('Production Fairy budget or world target was not applied');
    games.push({ai:humanWhite?'black':'white',budget:Number(budget),
      applied:/applied engine ([\w-]+)/.exec(output)?.[1],
      startupMs:Number(/WASM startup ([\d.]+)/.exec(output)?.[1]),
      maxReplyDrainMs:Number(/"maxReplyDrainMs":([\d.]+)/.exec(output)?.[1]??0)});
    if(games.length<3){
      await evaluate(`window.seed=29;window.humanWhite=${!humanWhite}`);
      if(humanWhite){
        await click('.result-screen .match-menu');
        await landing();
        await click('.match-home-primary');
      } else await click('.result-panel .game-button-primary');
    }
  }
  const {workerStarts,decisions}=await evaluate('({workerStarts,decisions})');
  if(workerStarts!==(mode==='recovery'?2:1)||decisions.some(decision=>!decision.privateView)||
     new Set(decisions.map(decision=>decision.worker)).size!==1) throw Error('Worker reuse or privacy failed '+JSON.stringify({workerStarts,decisions}));
  if(errors.length) throw Error(errors.join('\n'));
  if(mode==='drain'&&!games.some(game=>game.maxReplyDrainMs>0)) throw Error('The delayed UCI reply was not observed');
  if(!games.some(game=>game.ai==='white'&&game.applied==='fairy')||
     !games.some(game=>game.ai==='black'&&game.applied==='fairy')) throw Error('A color never applied a Fairy first move '+JSON.stringify(games));
  console.log(JSON.stringify({mode,workerStarts,decisions,games}));
}
try {await Promise.race([run(),childError]);}
finally {socket?.close();browser.kill();server.closeAllConnections();server.close();}
