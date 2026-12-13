import workerAsset from './vendor/fairy-schrodinger.js?url&no-inline';
import wasmAsset from './vendor/fairy-schrodinger.wasm?url&no-inline';
import type {ResolvedPosition} from './position';

export const fairyVersion='Fairy-Stockfish 718ebc6 · Schrodinger classical v1';
export type UciScore={kind:'cp'|'mate'; value:number};
export type UciLine={score:UciScore; depth:number; nodes:number; pv:string[]};
export type UciAnalysis={best:string; lines:UciLine[]; drainMs:number};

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

type Transport={worker:Worker; release?:()=>void};

async function defaultWorker():Promise<Transport> {
  const loader=new URL(workerAsset,self.location.href).href;
  const wasm=new URL(wasmAsset,self.location.href).href;
  if(typeof caches!=='undefined') {
    const cached=await Promise.all([caches.match(loader),caches.match(wasm)]).catch(()=>undefined);
    if(cached?.[0]?.ok&&cached[1]?.ok) {
      // Chromium can stall the WASM streaming request made inside an offline
      // nested worker even when both deployment assets are precached.
      const [script,binary]=await Promise.all([cached[0].blob(),cached[1].blob()]);
      const scriptUrl=URL.createObjectURL(script);
      const binaryUrl=URL.createObjectURL(binary);
      const release=()=>{URL.revokeObjectURL(scriptUrl);URL.revokeObjectURL(binaryUrl);};
      try {return {worker:new Worker(`${scriptUrl}#${encodeURIComponent(binaryUrl)}`),release};}
      catch {release();}
    }
  }
  return {worker:new Worker(`${loader}#${encodeURIComponent(wasm)}`)};
}

/** A command owns the session until its terminal UCI line has been drained. */
export function createUciEngine(spawn?:()=>Worker) {
  let worker:Worker|undefined;
  let release:Transport['release'];
  let pending:((error:Error)=>void)|undefined;
  let boot:Promise<void>|undefined;
  let busy=false;
  let initializedMs:number|undefined;
  let startupFailures=0;
  let generation=0;

  function retire() {
    generation++;
    pending?.(new Error('Fairy-Stockfish session was retired'));
    worker?.terminate();
    release?.();
    release=undefined;
    worker=undefined;
    boot=undefined;
    initializedMs=undefined;
  }

  function exchange<T>(commands:string[], handle:(line:string)=>T|undefined, deadline:number):Promise<T> {
    const current=worker;
    if(!current||pending) return Promise.reject(new Error('Fairy-Stockfish UCI command overlap'));
    return new Promise((resolve,reject)=>{
      const onError=(event:Event)=>finish(new Error((event as ErrorEvent).message||'Fairy-Stockfish worker could not load or communicate'));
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
        current!.removeEventListener('error',onError);
        current!.removeEventListener('messageerror',onError);
        current!.removeEventListener('message',onMessage);
        pending=undefined;
        if(error) reject(error); else resolve(result!);
      }
      pending=finish;
      const timeout=setTimeout(()=>finish(new Error(`Fairy-Stockfish UCI deadline (${commands.at(-1)?.split(' ').slice(0,2).join(' ')})`)),
        Math.max(0,deadline-performance.now()));
      current.addEventListener('error',onError);
      current.addEventListener('messageerror',onError);
      current.addEventListener('message',onMessage);
      try {for(const command of commands) current.postMessage(command);}
      catch {finish(new Error('Fairy-Stockfish request transport failed'));}
    });
  }

  function initialize() {
    if(startupFailures>=2) return Promise.reject(new Error('Fairy-Stockfish startup disabled after two failures in this game'));
    const current=generation;
    return boot??=(async()=>{
      const start=performance.now();
      const next:Transport=spawn?{worker:spawn()}:await defaultWorker();
      if(current!==generation) {
        next.worker.terminate();
        next.release?.();
        throw new Error('Fairy-Stockfish session was retired during startup');
      }
      worker=next.worker;
      release=next.release;
      let version=false;
      await exchange(['uci'],line=>{
        if(/^id name Fairy-Stockfish\b.*\bSchrodinger-classical-v1\b/i.test(line)) version=true;
        return line==='uciok'?true:undefined;
      },start+12_000);
      if(!version) throw new Error('Fairy-Stockfish Schrodinger-classical-v1 identity not observed');
      let variant=false;
      await exchange(['setoption name UCI_Variant value schrodinger','setoption name Use NNUE value false',
        'setoption name Hash value 16','isready'],line=>{
        if(/^info string variant schrodinger\b/.test(line)) variant=true;
        return line==='readyok'?true:undefined;
      },start+12_000);
      if(!variant) throw new Error('Fairy-Stockfish did not activate the schrodinger variant');
      release?.();
      release=undefined;
      initializedMs=performance.now()-start;
      startupFailures=0;
    })().catch(error=>{
      if(current===generation) {startupFailures++;retire();}
      throw error;
    });
  }

  async function ready(deadline:number) {
    let timer:ReturnType<typeof setTimeout>|undefined;
    try {
      await Promise.race([initialize(),new Promise<never>((_,reject)=>{
        timer=setTimeout(()=>reject(new Error('Fairy-Stockfish initialization pending')),Math.max(0,deadline-performance.now()));
      })]);
    } finally {clearTimeout(timer);}
  }

  async function action<T>(run:()=>Promise<T>) {
    if(busy||initializedMs===undefined) throw new Error('Fairy-Stockfish is not idle and ready');
    busy=true;
    try {return await run();}
    catch(error) {retire();throw error;}
    finally {busy=false;}
  }

  return {
    ready, retire,
    get startupMs(){return initializedMs;},
    newGame(deadline:number) {
      return action(()=>exchange(['ucinewgame','isready'],line=>line==='readyok'?true:undefined,deadline));
    },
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
    analyze(position:ResolvedPosition, allocationEnd:number, roots:readonly string[] = [], multiPv=2, deadline=allocationEnd) {
      return action(()=>{
        const lines=new Map<number,UciLine>();
        const start=performance.now();
        // This single-threaded WASM search owns its worker while running. A
        // posted stop would queue behind go and could affect the next command.
        // Bound native thinking instead and drain bestmove before reusing UCI.
        const transportReserve=Math.min(95,Math.max(40,(allocationEnd-start)*.4));
        const compute=Math.max(1,Math.floor(Math.min(allocationEnd,deadline)-start-transportReserve));
        return exchange([
          `setoption name MultiPV value ${multiPv}`,position.command,
          `go movetime ${compute}${roots.length?' searchmoves '+roots.join(' '):''}`,
        ],line=>{
          const info=parseInfo(line);
          if(info) lines.set(info.index,info.line);
          const result=/^bestmove (\S+)/.exec(line);
          return result?{best:result[1],lines:[...lines.values()],drainMs:Math.max(0,performance.now()-allocationEnd)}:undefined;
        },deadline);
      });
    },
  };
}
