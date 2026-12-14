import type { MateAssessment, TacticalRun } from './tacticalVerification.ts';

export type BackendName = 'legacy' | 'fairy';
export type UciScore = {kind:'cp'|'mate'; value:number};
export type UciLine = {score:UciScore; depth:number; nodes:number; pv:string[]};
export type FairyRun={
  requested:'fairy'; used:BackendName; version:string; reason?:string;
  fallbackCategory?:'incompatible'|'initialization'|'sampling'|'coverage'|'budget'|'engine'|'invalid-result';
  sampled:number; distinct:number; compatible:number; startupMs?:number; wallMs:number;
  terminalWorlds?:number;
  capturedRoyalExclusions?:number;
  discovery:number; crossWorld:number; rootChecks:number;
  targetWorlds?:number; budgetMs?:number; analysisMs?:number; candidateCoverage?:number; ranked?:string[];
  discoveryMs?:number; evaluationMs?:number; singleWorldPass?:boolean;
  royalScreen?:{ms:number; screened:number; probes:number; candidates:{move:string; coverage:number; risk?:number;
    method?:string; threats:string[]; stressIllegal:number; targetedLegal:boolean}[]};
  alternatives?:{move:string; source:'representative'|'targeted'|'public geometry'}[];
  lateReplies?:number; maxReplyDrainMs?:number;
  mate?:MateAssessment;
  verification?:TacticalRun;
  concealment?:{model:'public movement'; elapsedMs:number; baseline:string; baselineBits?:number; selectedBits?:number; changed:boolean};
  selected?: {move:string;utility:number;worlds:{weight:number;score:UciLine['score'];depth:number;pv:string[]}[]};
};
