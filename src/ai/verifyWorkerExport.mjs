// Run with Node 22+. Use CHROME_PATH for a non-default Chrome/Chromium installation.
import { mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const [url='http://127.0.0.1:5173/',mode='normal',expectedCommit]=process.argv.slice(2);
if(!['normal','legacy-watchdog','watchdog','restart','belief-continuity','full-games'].includes(mode)) throw Error('Invalid smoke mode');
if(expectedCommit) {
  const response=await fetch(new URL('/build-info.json',url),{cache:'no-store'});
  if(!response.ok) throw Error(`Deployment identity unavailable (HTTP ${response.status})`);
  const identity=await response.json();
  if(identity.commit!==expectedCommit) throw Error(`Expected ${expectedCommit}, deployed ${identity.commit}`);
}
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
      const timer=setTimeout(()=>{pending.delete(serial);reject(Error(`Chrome did not answer ${method}`));},6000);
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
  await rpc('Page.addScriptToEvaluateOnNewDocument',{source:`
    Math.random=()=>window.smokeHumanWhite?0.1:0.9;
    const base=URL.createObjectURL;
    URL.createObjectURL=(blob)=>{
      if(blob.type.includes('markdown'))blob.text().then(text=>window.smokeExport=text);
      return base(blob);
    };
    const click=HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click=function(){if(!this.download)click.call(this);};
    if(${JSON.stringify(mode)}==='belief-continuity'||${JSON.stringify(mode)}==='full-games'){
      let seed=29;
      const random=Crypto.prototype.getRandomValues;
      Crypto.prototype.getRandomValues=function(values) {
        if(values instanceof Uint32Array && values.length===1) {
          values[0]=seed=(Math.imul(seed,1664525)+1013904223)>>>0;
          return values;
        }
        return random.call(this,values);
      };
      window.beliefRequests=[];
      const post=Worker.prototype.postMessage, ids=new WeakMap();
      Worker.prototype.postMessage=function(data){
        if(!ids.has(this)) ids.set(this,window.beliefRequests.length);
        const observer=data.beliefs.observer;
        window.beliefRequests.push({worker:ids.get(this),ply:data.beliefs.memory.ply,
          privateView:data.publicState.roster.every(piece=>!('power' in piece)) &&
            data.publicState.pieces.every(piece=>('power' in piece)===(piece.side===observer)),
          remembered:Object.keys(data.beliefs.memory.pieces).length});
        return post.call(this,data);
      };
    } else if(${JSON.stringify(mode)}!=='normal'){
      const Native=window.Worker;
      let count=0;
      class Stalled extends EventTarget {postMessage(){} terminate(){window.workerTerminated=true;}}
      window.Worker=function(...args){
        return ${JSON.stringify(mode)}==='restart'&&count++>0?new Native(...args):new Stalled();
      };
    }
  `});
  const landing=async()=>{
    try {await until(()=>evaluate('!!document.querySelector(".match-home-primary")'),'main menu');}
    catch(error) {throw Error(error.message+' at '+await evaluate('location.href')+' '+errors.join(' | '));}
  };
  await rpc('Page.navigate',{url});
  await landing();
  if(mode==='full-games') {
    const results=[];
    for(const humanWhite of [false,true]) {
      await evaluate(`window.smokeHumanWhite=${humanWhite}`);
      await click('.match-home-primary');
      let seed=humanWhite?137:29;
      const pick=count=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)%count);
      for(let turn=0;turn<140;turn++){
        const ready=await until(()=>evaluate('document.querySelector(".result-panel") ? "over" : document.querySelectorAll(".match-square[data-grabbable]").length'),'human turn or game end');
        if(ready==='over') break;
        const start=pick(ready);
        let choices=0;
        for(let offset=0;offset<ready&&!choices;offset++){
          await evaluate(`document.querySelectorAll(".match-square[data-grabbable]")[${(start+offset)%ready}].click()`);
          choices=await evaluate('document.querySelectorAll(".match-target").length');
        }
        if(!choices) throw Error('No playable human move');
        await evaluate(`document.querySelectorAll(".match-target")[${pick(choices)}].parentElement.click()`);
        if(await evaluate('!!document.querySelector(".match-promotion-choices")')) await click('.match-promotion-choices button');
      }
      await until(()=>evaluate('!!document.querySelector(".result-panel")'),'complete game');
      await evaluate('window.smokeExport=null;[...document.querySelectorAll("button")].find(button=>button.textContent.includes("EXPORT GAME")).click()');
      const text=await until(()=>evaluate('window.smokeExport'),'completed game export');
      const rows=text.split('\n').filter(line=>/^\d+ \| [A-Z_]+ \|/.test(line));
      const fallbacks=rows.filter(line=>/\| (?:ERROR|WORKER|BUDGET)_FALLBACK \|/.test(line));
      const reason=/^- End reason: (.*)$/m.exec(text)?.[1];
      if(!rows.length||fallbacks.length||!reason||reason==='Forfeit') throw Error('Full game lacked a natural result or used fallback');
      if(expectedCommit&&!text.includes(`Client build commit: ${expectedCommit}`)) throw Error('Wrong client build in full game export');
      results.push({ai:humanWhite?'black':'white',reason,decisions:rows.length,fallbacks:fallbacks.length});
      await click('.result-screen .match-menu');
      await landing();
    }
    console.log(JSON.stringify({mode,url,results}));
    return;
  }
  await click('.match-home-primary');
  if(mode==='restart') {
    await until(()=>evaluate('!!document.querySelector(".match-forfeit")'),'initial match');
    await click('.match-forfeit');
    await until(()=>evaluate('!!document.querySelector(".result-panel")'),'cancelled match');
    await click('.result-panel .game-button-primary');
  }
  async function verify() {
    const history=await until(()=>evaluate('document.querySelector(".match-history-header")?.textContent.includes("1 half-move") && document.querySelector(".match-history").textContent'),'AI opening');
    if(mode==='belief-continuity') {
      const squares=await evaluate('document.querySelectorAll(".match-square[data-grabbable]").length');
      let found=false;
      for(let index=0;index<squares&&!found;index++) {
        await evaluate(`document.querySelectorAll(".match-square[data-grabbable]")[${index}].click()`);
        found=await evaluate('!!document.querySelector(".match-target")');
      }
      if(!found) throw Error('No available human reply');
      await evaluate('document.querySelector(".match-target").parentElement.click()');
      await until(()=>evaluate('document.querySelector(".match-history-header")?.textContent.includes("3 half-moves")'),'second AI move');
    }
    await click('.match-forfeit');
    await until(()=>evaluate('!!document.querySelector(".result-panel")'),'result panel');
    await evaluate('window.smokeExport=null;[...document.querySelectorAll("button")].find(button=>button.textContent.includes("EXPORT GAME")).click()');
    const text=await until(()=>evaluate('window.smokeExport'),'Markdown export');
    if(expectedCommit&&!text.includes(`Client build commit: ${expectedCommit}`)) throw Error('Browser loaded a different client build');
    if(mode==='belief-continuity') {
      const snapshots=text.split('\n').filter(line=>line.startsWith('{"ply"')).map(line=>JSON.parse(line));
      const requests=await evaluate('window.beliefRequests');
      if(snapshots.length!==2||snapshots[0].snapshot.ply!==0||snapshots[1].snapshot.ply!==2||
        requests.length!==2||requests[0].worker!==requests[1].worker||requests[1].ply!==2||
        requests.some(request=>!request.privateView||request.remembered!==16)||snapshots[1].snapshot.evidence.length===0)
        throw Error('Belief continuity, privacy or snapshot export check failed');
    }
    const telemetry=text.split('\n').find(line=>mode==='legacy-watchdog'?line.startsWith('1 | 0 | 0 | 0 |'):line.startsWith('1 | ')&&line.includes('SEARCH')||
      line.startsWith('1 | WORKER_FALLBACK')||line.startsWith('1 | TACTICAL_SHORTCUT')||line.startsWith('1 | PROVEN_MATE')||line.startsWith('1 | FORCED_LEGAL_MOVE'));
    const reason=text.split('\n').find(line=>line.startsWith('- Ply 1,'));
    if(!telemetry||!reason) throw Error('Missing decision telemetry or explanation');
    const coordinates=/([a-h][1-8]) → ([a-h][1-8])/i.exec(reason);
    if(!coordinates||!history.includes(coordinates[1])||!history.includes(coordinates[2])) throw Error('Export move differed from the board');
    const details=text.split('\n').filter(line=>line.startsWith('- Client build')||line.startsWith('- Expected worker')||line.includes('worker build'));
    if(mode==='legacy-watchdog'&&!reason.includes('immediate safety pass')) throw Error('Legacy watchdog did not use the safety pass');
    if(mode==='watchdog'&&!telemetry.includes('WORKER_FALLBACK')) throw Error('Expected labeled watchdog fallback');
    if(mode==='normal'||mode==='restart'||mode==='belief-continuity') {
      if(telemetry.includes('FALLBACK')||!details.some(line=>/worker build [a-f0-9]{40}\/[a-f0-9]{16}/.test(line)))
        throw Error('Missing successful worker identity');
      if(!details.some(line=>line.includes('budget configured/effective/grace/watchdog 1800/')))
        throw Error('Missing effective budget');
      if(expectedCommit&&!details.some(line=>line.includes(`worker build ${expectedCommit}/`))) throw Error('Browser loaded a different worker build');
    }
    return {history,telemetry,reason,details};
  }
  const results=[await verify()];
  if(mode==='normal') {
    await click('.result-panel .game-button-primary');
    results.push(await verify());
    await rpc('Page.navigate',{url});
    await landing();
    await click('.match-home-primary');
    results.push(await verify());
  }
  console.log(JSON.stringify({mode,url,results}));
}
try {await Promise.race([run(),childError]);}
finally {socket?.close();browser.kill();}
