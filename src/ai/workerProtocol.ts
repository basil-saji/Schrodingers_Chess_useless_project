import type {AiSearchReport, BeliefState, PublicState} from '../game/engine';
import type {BackendName} from './stockfish/search';

export const AI_WORKER_PROTOCOL = 2;
export const workerClock = () => (Number.isFinite(performance.timeOrigin)
  ? performance.timeOrigin : Date.now() - performance.now()) + performance.now();
export type WorkerBuild = {commit:string; engine:string; worker:string};
export type WorkerStage = 'startup'|'request'|'belief'|'generation'|'screening'|'search'|'finalizing'|'response';
export type WorkerFailure = {kind:string; stage:WorkerStage; message:string; name?:string; stack?:string; asset?:string};
export type WorkerRequest = {
  id:number; publicState:PublicState; beliefs:BeliefState; softDeadline:number; diagnostics:boolean; seed?:number; backend?:BackendName;
};
export type WorkerResponse =
  | {type:'ready'; protocol:number; build:WorkerBuild; at:number}
  | {type:'progress'; id:number; stage:WorkerStage; report?:AiSearchReport; at:number}
  | {type:'result'; id:number; report:AiSearchReport}
  | {type:'failure'; id:number; failure:WorkerFailure};

export function failureDetails(error:unknown, kind:string, stage:WorkerStage): WorkerFailure {
  const source = error && typeof error === 'object' ? error as Partial<Error> : undefined;
  return {kind,stage,message:(source?.message ?? String(error)).slice(0,400),
    name:source?.name?.slice(0,80),stack:source?.stack?.split('\n').slice(0,8).join('\n').slice(0,1600)};
}
