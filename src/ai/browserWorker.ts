import {AI_SEARCH_GRACE_MS, AI_SEARCH_TIME_BUDGET_MS, AI_WORKER_TRANSPORT_MS, workerFallbackReport,
  type AiSearchReport, type BeliefState, type PublicState} from '../game/engine';
import {aiBuildIdentity} from './buildIdentity';
import {AI_WORKER_PROTOCOL, failureDetails, workerClock, type FairyReady, type WorkerBuild, type WorkerCommand, type WorkerFailure, type WorkerRequest,
  type WorkerResponse, type WorkerStage} from './workerProtocol';
import workerAsset from './ai.worker?worker&url';
import type {BackendName} from './fairy/search';
import {defaultTacticalVerification,fairyPreset, type FairyPreset} from './fairy/config';

export const AI_WATCHDOG_MS = AI_SEARCH_TIME_BUDGET_MS + AI_SEARCH_GRACE_MS + AI_WORKER_TRANSPORT_MS;
export const watchdogFor=(budgetMs:number)=>budgetMs+AI_SEARCH_GRACE_MS+AI_WORKER_TRANSPORT_MS;

const validReport = (report: AiSearchReport | undefined): report is AiSearchReport =>
  !!report && Number.isFinite(report.elapsedMs) && Number.isInteger(report.completedDepth) && report.completedDepth>=0 &&
  Array.isArray(report.perWorldRootScores) && Array.isArray(report.finalCandidateScores) &&
  report.finalCandidateScores.every(candidate => [candidate?.move?.from, candidate?.move?.to].every(square =>
    square && Number.isInteger(square.row) && Number.isInteger(square.col) &&
    square.row >= 0 && square.row < 8 && square.col >= 0 && square.col < 8));

/** Owns one browser worker and at most one request. Only public data crosses this boundary. */
export function createBrowserAiWorker() {
  let worker: Worker | undefined;
  let cancel: (() => void) | undefined;
  let ready: {build:WorkerBuild; at:number} | undefined;
  let id = 0;
  let startupFailures = 0;
  let startupFailure: WorkerFailure | undefined;
  let fairy:FairyReady|undefined;
  let preparing:Promise<FairyReady|WorkerFailure>|undefined;
  let cancelPreparation:(()=>void)|undefined;
  let unavailable:{game:number;failure:WorkerFailure}|undefined;
  let token=0;

  const validBuild=(message:Extract<WorkerResponse,{type:'ready'}>)=>
    message.protocol===AI_WORKER_PROTOCOL && message.build?.worker===aiBuildIdentity.worker &&
    message.build?.commit===aiBuildIdentity.commit && Number.isFinite(message.at);

  function discard() {
    cancelPreparation?.();
    worker?.terminate();
    worker = undefined;
    ready = undefined;
    fairy = undefined;
  }

  function reset() {
    cancel?.();
    discard();
    unavailable=undefined;
    startupFailures = 0;
    startupFailure = undefined;
  }

  function prepareOnce(game:number):Promise<FairyReady|WorkerFailure> {
    return new Promise(resolve=>{
      try {worker??=new Worker(workerAsset,{type:'module'});}
      catch(error) {resolve(failureDetails(error,'construction','startup'));return;}
      const active=worker;
      const current=++token;
      const finish=(result:FairyReady|WorkerFailure)=>{
        clearTimeout(timer);
        cancelPreparation=undefined;
        active.removeEventListener('message',message);
        active.removeEventListener('messageerror',messageError);
        active.removeEventListener('error',error);
        resolve(result);
      };
      const fail=(kind:string,message:string)=>finish({kind,message,stage:'startup',asset:workerAsset});
      const message=(event:MessageEvent<WorkerResponse>)=>{
        const data=event.data;
        if(data?.type==='ready') {
          if(!validBuild(data)) {fail('build-mismatch','Fairy worker and application builds differ');return;}
          ready={build:data.build,at:data.at};
        } else if(data?.type==='fairy-ready'&&data.token===current) {
          if(!ready||data.ready?.game!==game||typeof data.ready.version!=='string'||
              !Number.isFinite(data.ready.startupMs)||!Number.isFinite(data.ready.preparationMs)) {
            fail('invalid-response','Invalid Fairy readiness response');return;
          }
          finish(data.ready);
        } else if(data?.type==='fairy-prepare-failure'&&data.token===current) finish(data.failure);
      };
      const messageError=()=>fail('response-deserialization','Fairy readiness response could not be deserialized');
      const error=(event:ErrorEvent)=>fail('worker-load',event.message||'Fairy worker failed before readiness');
      const timer=setTimeout(()=>fail('fairy-startup-deadline','Fairy initialization did not complete'),15_000);
      cancelPreparation=()=>fail('cancelled','Fairy preparation cancelled');
      active.addEventListener('message',message);
      active.addEventListener('messageerror',messageError);
      active.addEventListener('error',error);
      try {active.postMessage({type:'prepare-fairy',token:current,game} satisfies WorkerCommand);}
      catch(error) {finish(failureDetails(error,'request-serialization','startup'));}
    });
  }

  async function prepareFairy(game=0):Promise<FairyReady|WorkerFailure> {
    if(preparing) {
      const result=await preparing;
      if('kind' in result&&result.kind!=='cancelled') return result;
      return prepareFairy(game);
    }
    if(fairy?.game===game) return fairy;
    if(unavailable?.game===game) return unavailable.failure;
    const job=(async()=>{
      const started=performance.now();
      let result=await prepareOnce(game);
      let recoveredFrom:WorkerFailure|undefined;
      if('kind' in result&&result.kind!=='cancelled'&&result.kind!=='build-mismatch') {
        recoveredFrom=result;
        discard();
        result=await prepareOnce(game);
      }
      if('kind' in result) {
        if(result.kind!=='cancelled') {
          discard();
          unavailable={game,failure:result};
        }
      } else {
        fairy={...result,preparationMs:performance.now()-started,recoveredFrom:recoveredFrom??fairy?.recoveredFrom};
        unavailable=undefined;
      }
      return fairy??result;
    })();
    preparing=job;
    try {return await job;}
    finally {preparing=undefined;}
  }

  function request(publicState:PublicState, beliefs:BeliefState, started = performance.now(), diagnostics = true,
    seed?:number, backend?:BackendName, game?:number, concealment=false, profile?:FairyPreset,tacticalVerification=defaultTacticalVerification) {
    return new Promise<AiSearchReport|null>(resolve => {
      if (cancel) { resolve(null); return; }
      const requestId = ++id;
      const sentFrom = workerClock();
      const absoluteStart = sentFrom - (performance.now() - started);
      const budgetMs=backend==='fairy'?fairyPreset(profile).budgetMs:AI_SEARCH_TIME_BUDGET_MS;
      const watchdogMs=watchdogFor(budgetMs);
      const hardDeadline = started + watchdogMs;
      const absoluteHardDeadline = absoluteStart + watchdogMs;
      const softDeadline = absoluteStart + budgetMs;
      const recovered = startupFailures > 0;
      const fairyReady=fairy;
      let stage:WorkerStage = ready ? 'request' : 'startup';
      let checkpoint:AiSearchReport|undefined;
      let postedMs = 0, settled = false;
      const runtime = navigator.userAgent.slice(0,240);
      const failureReport = (failure:WorkerFailure):AiSearchReport => {
        const elapsedMs = performance.now() - started;
        const report = checkpoint ?? workerFallbackReport(failure.kind === 'deadline' ? 'WORKER_FALLBACK' : 'ERROR_FALLBACK', elapsedMs);
        return {...report, termination:failure.message, diagnostics:{...report.diagnostics,workerBuild:ready?.build,
          workerExecution:{stage,failure,ready:!!ready,runtime,recovered,checkpoint:!!checkpoint}}};
      };
      if (startupFailures >= 2 && startupFailure) {
        resolve(failureReport({...startupFailure,kind:'startup-circuit-open',
          message:`Worker startup disabled for this game after two failures. ${startupFailure.message}`}));
        return;
      }
      try {
        worker ??= new Worker(workerAsset,{type:'module'});
      } catch (error) {
        startupFailures++;
        startupFailure = {...failureDetails(error,'construction','startup'),asset:workerAsset};
        resolve(failureReport(startupFailure));
        return;
      }
      const active = worker;
      const settle = (report:AiSearchReport|null, failure?:WorkerFailure, keepWorker=false) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        active.removeEventListener('message',onMessage);
        active.removeEventListener('error',onError);
        active.removeEventListener('messageerror',onMessageError);
        cancel = undefined;
        if (failure && !ready && failure.kind !== 'request-serialization') {
          startupFailures++;
          startupFailure = failure;
        }
        const workerReady = ready;
        if (failure || (!report&&!keepWorker)) discard();
        else { startupFailures = 0; startupFailure = undefined; }
        if (!report) { resolve(null); return; }
        if(report.diagnostics?.fairy?.used==='legacy' && ['engine','budget','initialization'].includes(report.diagnostics.fairy.fallbackCategory??'')) fairy=undefined;
        const clocks = report.workerClocks;
        resolve({...report, diagnostics:{...report.diagnostics,fairyReady,configuredBudgetMs:budgetMs,watchdogMs,
          workerBuild:report.diagnostics?.workerBuild ?? workerReady?.build,
          workerExecution:report.diagnostics?.workerExecution ?? {stage:'response',ready:!!workerReady,runtime,recovered,checkpoint:false}},
          transport:{startup:stage === 'startup' || !workerReady || workerReady.at < sentFrom ? undefined : workerReady.at-sentFrom,
            postMessage:postedMs, requestTransit:clocks?Math.max(0,clocks.received-sentFrom):undefined,
            resultTransit:clocks?Math.max(0,workerClock()-clocks.finished):undefined,apply:0,preparation:0}});
      };
      const fail = (failure:WorkerFailure) => settle(failureReport(failure),failure);
      const onWatchdog = () => fail({kind:'deadline',stage,asset:workerAsset,message:ready ? 'Worker deadline expired' : 'Worker deadline expired before readiness'});
      const onError = (event:ErrorEvent) => fail({
        ...failureDetails(event.error ?? event.message ?? 'Worker emitted an error event',ready?'worker-runtime':'worker-load',stage),
        message: [event.message,event.filename && `${event.filename}:${event.lineno}:${event.colno}`].filter(Boolean).join(' at ') ||
          (ready?'Worker emitted an error event':'Worker module failed to load or initialize'),
        asset:workerAsset,
      });
      const onMessageError = () => fail({kind:'response-deserialization',stage:'response',message:'Worker result could not be deserialized'});
      const onMessage = (event:MessageEvent<WorkerResponse>) => {
        const message = event.data && typeof event.data === 'object' ? event.data : undefined;
        if (message?.type === 'ready') {
          if (!validBuild(message)) {
            fail({kind:'build-mismatch',stage:'startup',
              message:`Expected worker ${aiBuildIdentity.worker} protocol ${AI_WORKER_PROTOCOL}, received ${message.build?.worker ?? 'unknown'} protocol ${message.protocol}`});
            return;
          }
          ready = {build:message.build,at:message.at};
          stage = 'request';
          return;
        }
        if(message?.type==='fairy-ready'||message?.type==='fairy-prepare-failure') return;
        // A response from a retired turn or game can never settle this request.
        if (message && 'id' in message && message.id !== requestId) return;
        if (!ready || !message || !('id' in message)) {
          fail({kind:'invalid-response',stage,message:'Worker returned an invalid or unversioned reply'});
          return;
        }
        if (message.type === 'progress') {
          stage = message.stage;
          if (message.at<=absoluteHardDeadline && validReport(message.report) && message.report.finalCandidateScores.length) checkpoint = message.report;
          return;
        }
        if (message.type === 'failure') {
          if (typeof message.failure?.kind==='string'&&typeof message.failure.message==='string') fail(message.failure);
          else fail({kind:'invalid-response',stage,message:'Worker returned malformed failure details'});
          return;
        }
        if (message.type !== 'result' || !validReport(message.report)) {
          fail({kind:'invalid-response',stage:'response',message:'Worker returned malformed search telemetry'});
          return;
        }
        // A busy main thread may deliver an already-computed result late. Only
        // reject a result when the worker itself finished past the deadline.
        if ((message.report.workerClocks?.finished ?? workerClock())>absoluteHardDeadline) {
          onWatchdog();
          return;
        }
        settle(message.report);
      };
      const timer = setTimeout(onWatchdog, Math.max(0,hardDeadline-performance.now()));
      cancel = () => {
        if(!fairyReady) {settle(null);return;}
        try {
          active.postMessage({type:'cancel',id:requestId} satisfies WorkerCommand);
          settle(null,undefined,true);
        } catch {settle(null);}
      };
      active.addEventListener('error',onError);
      active.addEventListener('messageerror',onMessageError);
      active.addEventListener('message',onMessage);
      try {
        const postStarted = performance.now();
        const message:WorkerRequest = {id:requestId,publicState,beliefs,softDeadline,diagnostics,seed,backend,game,concealment,fairyPreset:profile,tacticalVerification};
        active.postMessage(message);
        postedMs = performance.now() - postStarted;
      } catch (error) {
        fail(failureDetails(error,'request-serialization','request'));
      }
    });
  }
  return {request,reset,prepareFairy,cancelTurn:()=>cancel?.()};
}
