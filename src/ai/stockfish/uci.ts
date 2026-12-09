import workerAsset from './vendor/stockfish-19-schrodinger.js?url&no-inline';
import wasmAsset from './vendor/stockfish-19-schrodinger.wasm?url&no-inline';
import type {ResolvedPosition} from './position';

export const stockfishVersion='Stockfish 19 · Schrodinger-v1 · Stockfish.js 19.0.1 Lite single-thread';
export type UciScore={kind:'cp'|'mate'; value:number};
export type UciLine={score:UciScore; depth:number; nodes:number; pv:string[]};
export type UciAnalysis={best:string; lines:UciLine[]; stopped:boolean};

export function parseInfo(line:string):{index:number;line:UciLine}|undefined {
  if(!line.startsWith('info depth ')||/\b(?:upperbound|lowerbound)\b/.test(line)) return;
  const depth=Number(line.match(/\bdepth (\d+)/)?.[1]);
  const score=line.match(/\bscore (cp|mate) (-?\d+)/);
  const pv=line.match(/\bpv (.+)$/)?.[1].trim().split(/\s+/);
  if(!score||!pv?.length||!Number.isFinite(depth)) return;
  return {index:Number(line.match(/\bmultipv (\d+)/)?.[1]??1),line:{
    score:{kind:score[1]==='mate'?'mate':'cp',value:Number(score[2])}, depth,
    nodes:Number(line.match(/\bnodes (\d+)/)?.[1]??0),pv,
  }};
}

function defaultWorker() {
  const wasm=new URL(wasmAsset,self.location.href).href;
  return new Worker(`${new URL(workerAsset,self.location.href).href}#${encodeURIComponent(wasm)}`);
}

/** A command owns the session until its terminal UCI line has been drained. */
export function createUciEngine(spawn:()=>Worker=defaultWorker) {
  let worker:Worker|undefined;
  let pending:((error:Error)=>void)|undefined;
  let boot:Promise<void>|undefined;
  let busy=false;
  let initializedMs:number|undefined;
  let startupFailures=0;

  function retire() {
    pending?.(new Error('Stockfish session was retired'));
    worker?.terminate();
    worker=undefined;
    boot=undefined;
    initializedMs=undefined;
  }

  function exchange<T>(commands:string[], handle:(line:string)=>T|undefined, deadline:number, stopAt?:number):Promise<T> {
    const current=worker;
    if(!current||pending) return Promise.reject(new Error('Stockfish UCI command overlap'));
    return new Promise((resolve,reject)=>{
      const onError=(event:Event)=>finish(new Error((event as ErrorEvent).message||'Stockfish worker could not load or communicate'));
      const onMessage=(event:MessageEvent<unknown>)=>{
        if(typeof event.data!=='string') return;
        for(const line of event.data.split(/\r?\n/)) {
          if(/^(?:info string )?(?:critical error|error|exception|abort)/i.test(line)) {finish(new Error(line.slice(0,240)));return;}
          const result=handle(line.trim());
          if(result!==undefined) {finish(undefined,result);return;}
        }
      };
      function finish(error?:Error, result?:T) {
        clearTimeout(timeout);
        clearTimeout(stop);
        current!.removeEventListener('error',onError);
        current!.removeEventListener('messageerror',onError);
        current!.removeEventListener('message',onMessage);
        pending=undefined;
        if(error) reject(error); else resolve(result!);
      }
      pending=finish;
      const timeout=setTimeout(()=>finish(new Error('Stockfish UCI deadline')),Math.max(0,deadline-performance.now()));
      const stop=stopAt===undefined?undefined:setTimeout(()=>{
        try {current.postMessage('stop');} catch {finish(new Error('Stockfish stop failed'));}
      },Math.max(0,stopAt-performance.now()));
      current.addEventListener('error',onError);
      current.addEventListener('messageerror',onError);
      current.addEventListener('message',onMessage);
      try {for(const command of commands) current.postMessage(command);}
      catch {finish(new Error('Stockfish request transport failed'));}
    });
  }

  function initialize() {
    if(startupFailures>=2) return Promise.reject(new Error('Stockfish startup disabled after two failures in this game'));
    return boot??=(async()=>{
      const start=performance.now();
      worker=spawn();
      let version=false;
      await exchange(['uci'],line=>{
        if(/^id name Stockfish 19\b.*\bSchrodinger-v1\b/i.test(line)) version=true;
        return line==='uciok'?true:undefined;
      },start+12_000);
      if(!version) throw new Error('Stockfish 19 Schrodinger-v1 identity not observed');
      await exchange(['setoption name Hash value 16','isready'],line=>line==='readyok'?true:undefined,start+12_000);
      initializedMs=performance.now()-start;
      startupFailures=0;
    })().catch(error=>{startupFailures++;retire();throw error;});
  }

  async function ready(deadline:number) {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      await Promise.race([initialize(),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Stockfish initialization pending')),Math.max(0,deadline-performance.now()));
      })]);
    } finally {clearTimeout(timer);}
  }

  async function action<T>(run:()=>Promise<T>) {
    if(busy||initializedMs===undefined) throw new Error('Stockfish is not idle and ready');
    busy=true;
    try {return await run();}
    catch(error) {retire();throw error;}
    finally {busy=false;}
  }

  return {
    ready, retire,
    get startupMs(){return initializedMs;},
    legalMoves(position:ResolvedPosition, deadline:number) {
      return action(()=>{
        const moves=new Set<string>();
        return exchange([position.command,'go perft 1'],line=>{
          const move=/^([a-h][1-8][a-h][1-8][qrbn]?):\s+1$/.exec(line);
          if(move) moves.add(move[1]);
          return /^Nodes searched:/i.test(line)?moves:undefined;
        },deadline);
      });
    },
    analyze(position:ResolvedPosition, deadline:number, roots:readonly string[] = [], multiPv=2) {
      return action(()=>{
        const lines=new Map<number,UciLine>();
        const start=performance.now();
        const compute=Math.max(1,Math.floor(deadline-start-35));
        return exchange([
          `setoption name MultiPV value ${multiPv}`,position.command,
          `go movetime ${compute}${roots.length?' searchmoves '+roots.join(' '):''}`,
        ],line=>{
          const info=parseInfo(line);
          if(info) lines.set(info.index,info.line);
          const result=/^bestmove (\S+)/.exec(line);
          return result?{best:result[1],lines:[...lines.values()],stopped:performance.now()>=deadline-20}:undefined;
        },deadline,deadline-20);
      });
    },
  };
}
