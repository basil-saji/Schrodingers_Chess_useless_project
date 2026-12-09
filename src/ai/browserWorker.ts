import {AI_SEARCH_GRACE_MS, AI_SEARCH_TIME_BUDGET_MS, AI_WORKER_TRANSPORT_MS, workerFallbackReport,
  type AiSearchReport, type BeliefState, type PublicState} from '../game/engine';
import {aiBuildIdentity} from './buildIdentity';
import {AI_WORKER_PROTOCOL, failureDetails, workerClock, type WorkerBuild, type WorkerFailure, type WorkerRequest,
  type WorkerResponse, type WorkerStage} from './workerProtocol';
import workerAsset from './ai.worker?worker&url';
import type {BackendName} from './stockfish/search';

export const AI_WATCHDOG_MS = AI_SEARCH_TIME_BUDGET_MS + AI_SEARCH_GRACE_MS + AI_WORKER_TRANSPORT_MS;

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

  function discard() {
    worker?.terminate();
    worker = undefined;
    ready = undefined;
  }

  function reset() {
    cancel?.();
    discard();
    startupFailures = 0;
    startupFailure = undefined;
  }

  function request(publicState:PublicState, beliefs:BeliefState, started = performance.now(), diagnostics = true, seed?:number, backend?:BackendName) {
    return new Promise<AiSearchReport|null>(resolve => {
      if (cancel) { resolve(null); return; }
      const requestId = ++id;
      const sentFrom = workerClock();
      const absoluteStart = sentFrom - (performance.now() - started);
      const hardDeadline = started + AI_WATCHDOG_MS;
      const absoluteHardDeadline = absoluteStart + AI_WATCHDOG_MS;
      const softDeadline = absoluteStart + AI_SEARCH_TIME_BUDGET_MS;
      const recovered = startupFailures > 0;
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
      const settle = (report:AiSearchReport|null, failure?:WorkerFailure) => {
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
        if (failure || !report) discard();
        else { startupFailures = 0; startupFailure = undefined; }
        if (!report) { resolve(null); return; }
        const clocks = report.workerClocks;
        resolve({...report, diagnostics:{...report.diagnostics,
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
          if (message.protocol !== AI_WORKER_PROTOCOL || message.build?.worker !== aiBuildIdentity.worker ||
            message.build?.commit !== aiBuildIdentity.commit || !Number.isFinite(message.at)) {
            fail({kind:'build-mismatch',stage:'startup',
              message:`Expected worker ${aiBuildIdentity.worker} protocol ${AI_WORKER_PROTOCOL}, received ${message.build?.worker ?? 'unknown'} protocol ${message.protocol}`});
            return;
          }
          ready = {build:message.build,at:message.at};
          stage = 'request';
          return;
        }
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
      cancel = () => settle(null);
      active.addEventListener('error',onError);
      active.addEventListener('messageerror',onMessageError);
      active.addEventListener('message',onMessage);
      try {
        const postStarted = performance.now();
        const message:WorkerRequest = {id:requestId,publicState,beliefs,softDeadline,diagnostics,seed,backend};
        active.postMessage(message);
        postedMs = performance.now() - postStarted;
      } catch (error) {
        fail(failureDetails(error,'request-serialization','request'));
      }
    });
  }
  return {request,reset};
}
