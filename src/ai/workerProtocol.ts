import type {AiSearchReport, BeliefState, PublicState} from '../game/engine.ts';
import type {BackendName} from './fairy/searchTypes.ts';
import type {FairyPreset} from './fairy/config.ts';

export const AI_WORKER_PROTOCOL = 6;
export const workerClock = () => (Number.isFinite(performance.timeOrigin)
  ? performance.timeOrigin : Date.now() - performance.now()) + performance.now();
export type WorkerBuild = {commit:string; engine:string; worker:string};
export type WorkerStage = 'startup'|'request'|'belief'|'generation'|'screening'|'search'|'finalizing'|'response';
export type WorkerFailure = {kind:string; stage:WorkerStage; message:string; name?:string; stack?:string; asset?:string};
export type WorkerRequest = {
  id:number; publicState:PublicState; beliefs:BeliefState; softDeadline:number; diagnostics:boolean; seed?:number; backend?:BackendName; game?:number; concealment?:boolean; fairyPreset?:FairyPreset; tacticalVerification?:boolean;
};
export type WorkerCommand = WorkerRequest
  | {type:'prepare-fairy'; token:number; game:number}
  | {type:'cancel'; id:number};
export type FairyReady = {game:number; version:string; startupMs:number; preparationMs:number; recoveredFrom?:WorkerFailure};
export type WorkerResponse =
  | {type:'ready'; protocol:number; build:WorkerBuild; at:number}
  | {type:'fairy-ready'; token:number; ready:FairyReady}
  | {type:'fairy-prepare-failure'; token:number; failure:WorkerFailure}
  | {type:'progress'; id:number; stage:WorkerStage; report?:AiSearchReport; at:number}
  | {type:'result'; id:number; report:AiSearchReport}
  | {type:'failure'; id:number; failure:WorkerFailure};

export function failureDetails(error:unknown, kind:string, stage:WorkerStage): WorkerFailure {
  const source = error && typeof error === 'object' ? error as Partial<Error> : undefined;
  return {kind,stage,message:(source?.message ?? String(error)).slice(0,400),
    name:source?.name?.slice(0,80),stack:source?.stack?.split('\n').slice(0,8).join('\n').slice(0,1600)};
}
