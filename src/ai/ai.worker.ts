import { chooseAiMoveReport, workerFallbackReport, type BeliefPosterior, type BeliefState, type PublicState } from '../game/engine';

type AiRequest = { publicState: PublicState; beliefs: BeliefState; diagnostics?:boolean; softDeadline:number };
const posterior:BeliefPosterior={particles:[]};
const now=()=>performance.timeOrigin+performance.now();
self.postMessage({readyAt:now()});

self.onmessage = async (event: MessageEvent<AiRequest>) => {
  const received=now();
  try {
    const report=await chooseAiMoveReport(event.data.publicState,event.data.beliefs,
      {diagnostics:event.data.diagnostics,timeBudgetMs:Math.max(1,event.data.softDeadline-received),posterior});
    self.postMessage({...report,workerClocks:{received,finished:now()}});
  } catch {
    self.postMessage(workerFallbackReport('ERROR_FALLBACK',now()-received));
  }
};
