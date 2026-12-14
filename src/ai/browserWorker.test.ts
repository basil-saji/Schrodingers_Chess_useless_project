import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {createBeliefs, createGame, toPublicState, workerFallbackReport} from '../game/engine';
import {aiBuildIdentity} from './buildIdentity';
import {AI_WATCHDOG_MS, createBrowserAiWorker} from './browserWorker';
import {AI_WORKER_PROTOCOL, type WorkerRequest} from './workerProtocol';

class FakeWorker extends EventTarget {
  static instances:FakeWorker[]=[];
  requests:WorkerRequest[]=[];
  postMessage=vi.fn((request:WorkerRequest)=>this.requests.push(request));
  terminate=vi.fn();
  constructor(){super();FakeWorker.instances.push(this);}
  respond(data:unknown){this.dispatchEvent(new MessageEvent('message',{data}));}
  ready(worker=aiBuildIdentity.worker){this.respond({type:'ready',protocol:AI_WORKER_PROTOCOL,
    at:performance.timeOrigin+performance.now(),build:{...aiBuildIdentity,worker}});}
}

const view=toPublicState(createGame(()=>.4),'white');
const beliefs=createBeliefs(view,'white');
const move={from:{row:6,col:4},to:{row:5,col:4}};
const report={...workerFallbackReport('ERROR_FALLBACK',12),hardFailure:false,completedDepth:1,
  source:'COMPLETED_SEARCH',selectedMove:move,finalCandidateScores:[{move,average:0,perWorld:[0]}]};

beforeEach(()=>{
  FakeWorker.instances=[];
  vi.stubGlobal('Worker',FakeWorker);
  vi.useFakeTimers({toFake:['setTimeout','clearTimeout']});
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});

describe('browser AI worker protocol',()=>{
  it('reuses a verified worker and ignores stale replies from earlier turns',async()=>{
    const client=createBrowserAiWorker();
    const first=client.request(view,beliefs);
    const worker=FakeWorker.instances[0];
    worker.ready();
    worker.respond({type:'result',id:1,report});
    expect((await first)?.completedDepth).toBe(1);
    const second=client.request(view,beliefs);
    worker.respond({type:'result',id:1,report:{...report,completedDepth:3}});
    worker.respond({type:'result',id:2,report});
    expect((await second)?.completedDepth).toBe(1);
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker.requests[1].publicState.pieces.filter(piece=>piece.side==='black').every(piece=>!('power' in piece))).toBe(true);
    client.reset();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('keeps a valid checkpoint when the worker misses the watchdog',async()=>{
    const client=createBrowserAiWorker();
    const pending=client.request(view,beliefs);
    const worker=FakeWorker.instances[0];
    worker.ready();
    worker.respond({type:'progress',id:1,stage:'search',report,at:performance.timeOrigin+performance.now()});
    await vi.advanceTimersByTimeAsync(AI_WATCHDOG_MS+1);
    const result=await pending;
    expect(result?.selectedMove).toEqual(move);
    expect(result?.diagnostics?.workerExecution).toMatchObject({checkpoint:true,failure:{kind:'deadline',stage:'search'}});
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it.each([['baseline',1800],['extra',2500],['expanded',2500],['proportional',3000]] as const)(
    'applies the %s decision budget to both worker request and watchdog',async(profile,budget)=>{
      const client=createBrowserAiWorker();
      const pending=client.request(view,beliefs,performance.now(),true,12,'fairy',undefined,false,profile);
      const worker=FakeWorker.instances[0];
      worker.ready();
      expect(worker.requests[0].fairyPreset).toBe(profile);
      expect(worker.requests[0].softDeadline-(performance.timeOrigin+performance.now())).toBeCloseTo(budget,-2);
      await vi.advanceTimersByTimeAsync(budget);
      expect(worker.terminate).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(AI_WATCHDOG_MS-1800+1);
      expect((await pending)?.diagnostics).toMatchObject({configuredBudgetMs:budget,watchdogMs:budget+AI_WATCHDOG_MS-1800,
        workerExecution:{failure:{kind:'deadline'}}});
    });

  it('gives an unconfigured Fairy request the production deadline and verifier',async()=>{
    const client=createBrowserAiWorker();
    const pending=client.request(view,beliefs,performance.now(),true,12,'fairy');
    const worker=FakeWorker.instances[0];
    worker.ready();
    expect(worker.requests[0].tacticalVerification).toBe(true);
    expect(worker.requests[0].softDeadline-(performance.timeOrigin+performance.now())).toBeCloseTo(2500,-2);
    await vi.advanceTimersByTimeAsync(2500);
    expect(worker.terminate).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(116);
    expect((await pending)?.diagnostics).toMatchObject({configuredBudgetMs:2500,watchdogMs:2615,
      workerExecution:{failure:{kind:'deadline'}}});
  });

  it('waits for actual UCI readiness and reuses the worker after cancelling a game',async()=>{
    const client=createBrowserAiWorker();
    const warming=client.prepareFairy();
    const worker=FakeWorker.instances[0];
    worker.ready();
    const playing=client.prepareFairy(1);
    await vi.advanceTimersByTimeAsync(AI_WATCHDOG_MS+500);
    expect(worker.requests).toHaveLength(1);
    const prepared=(token:number,game:number)=>worker.respond({type:'fairy-ready',token,
      ready:{game,version:'Fairy-Stockfish test',startupMs:2400,preparationMs:2400}});
    prepared(1,0);
    expect(await warming).toMatchObject({game:0});
    prepared(2,1);
    expect(await playing).toMatchObject({game:1});
    const first=client.request(view,beliefs,performance.now(),true,undefined,'fairy',1);
    client.cancelTurn();
    expect(await first).toBeNull();
    expect(worker.requests.at(-1)).toMatchObject({type:'cancel',id:1});
    const rematch=client.prepareFairy(2);
    prepared(3,2);
    expect(await rematch).toMatchObject({game:2});
    const second=client.request(view,beliefs,performance.now(),true,undefined,'fairy',2);
    worker.respond({type:'result',id:1,report:{...report,completedDepth:5}});
    worker.respond({type:'result',id:2,report});
    expect((await second)?.diagnostics?.fairyReady?.game).toBe(2);
    expect(worker.terminate).not.toHaveBeenCalled();
    client.reset();
  });

  it('bounds failed Fairy preparation to two workers for the game',async()=>{
    const client=createBrowserAiWorker();
    const pending=client.prepareFairy(1);
    for(let attempt=0;attempt<2;attempt++){
      FakeWorker.instances[attempt].dispatchEvent(new ErrorEvent('error',{message:'Could not load Fairy'}));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(await pending).toMatchObject({kind:'worker-load',message:'Could not load Fairy'});
    expect(await client.prepareFairy(1)).toMatchObject({kind:'worker-load'});
    expect(FakeWorker.instances).toHaveLength(2);
    const rematch=client.prepareFairy(2);
    expect(FakeWorker.instances).toHaveLength(3);
    client.reset();
    expect(await rematch).toMatchObject({kind:'cancelled'});
  });

  it('stops recreating failed workers and resets the circuit for a rematch',async()=>{
    const client=createBrowserAiWorker();
    for(let index=0;index<2;index++){
      const request=client.request(view,beliefs);
      FakeWorker.instances[index].dispatchEvent(new ErrorEvent('error',{message:'worker asset HTTP error'}));
      expect((await request)?.diagnostics?.workerExecution?.failure).toMatchObject({kind:'worker-load',stage:'startup'});
    }
    expect((await client.request(view,beliefs))?.diagnostics?.workerExecution?.failure?.kind).toBe('startup-circuit-open');
    expect(FakeWorker.instances).toHaveLength(2);
    client.reset();
    const restarted=client.request(view,beliefs);
    client.reset();
    expect(await restarted).toBeNull();
    expect(FakeWorker.instances).toHaveLength(3);
  });

  it.each(['build-mismatch','invalid-response','response-deserialization'] as const)('records %s',async kind=>{
    const client=createBrowserAiWorker();
    const pending=client.request(view,beliefs);
    const worker=FakeWorker.instances[0];
    if(kind==='build-mismatch') worker.ready('previous');
    else {
      worker.ready();
      if(kind==='invalid-response') worker.respond({type:'result',id:1,report:{finalCandidateScores:[null]}});
      else worker.dispatchEvent(new MessageEvent('messageerror'));
    }
    expect((await pending)?.diagnostics?.workerExecution?.failure?.kind).toBe(kind);
  });

  it('distinguishes request cloning and worker execution exceptions',async()=>{
    const client=createBrowserAiWorker();
    vi.stubGlobal('Worker',class extends FakeWorker {
      override postMessage=vi.fn((_request:WorkerRequest):number=>{throw new DOMException('Cannot clone request','DataCloneError');});
    });
    const rejected=await client.request(view,beliefs);
    expect(rejected?.diagnostics?.workerExecution?.failure).toMatchObject({kind:'request-serialization',name:'DataCloneError'});
    vi.stubGlobal('Worker',FakeWorker);
    const request=client.request(view,beliefs);
    const worker=FakeWorker.instances.at(-1)!;
    worker.ready();
    worker.respond({type:'failure',id:2,failure:{kind:'inference',stage:'belief',message:'contradictory payload',stack:'at inference'}});
    expect((await request)?.diagnostics?.workerExecution?.failure).toMatchObject({kind:'inference',stack:'at inference'});
  });

  it('rejects an uncorrelated result and a malformed fault envelope immediately',async()=>{
    const client=createBrowserAiWorker();
    const first=client.request(view,beliefs);
    FakeWorker.instances[0].ready();
    FakeWorker.instances[0].respond({type:'result',report});
    expect((await first)?.diagnostics?.workerExecution?.failure?.kind).toBe('invalid-response');
    const second=client.request(view,beliefs);
    FakeWorker.instances[1].ready();
    FakeWorker.instances[1].respond({type:'failure',id:2});
    expect((await second)?.diagnostics?.workerExecution?.failure?.kind).toBe('invalid-response');
  });
});
