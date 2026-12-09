import { AI_SEARCH_TIME_BUDGET_MS, chooseAiMoveReport, workerFallbackReport, type BeliefPosterior, type BeliefState, type PublicState } from '../game/engine';
import { aiBuildIdentity } from './buildIdentity';

type AiRequest = { publicState: PublicState; beliefs: BeliefState; diagnostics?:boolean; softDeadline?:number; timeBudgetMs?:number };
const posterior:BeliefPosterior={particles:[]};
const now=()=>performance.timeOrigin+performance.now();
const readyAt=now();
const workerBuild={commit:aiBuildIdentity.commit,engine:aiBuildIdentity.engine,worker:aiBuildIdentity.worker};

self.onmessage = async (event: MessageEvent<AiRequest>) => {
  const received=now();
  try {
    const deadline=event.data.softDeadline;
    const requested=deadline===undefined?event.data.timeBudgetMs:deadline-received;
    const timeBudgetMs=requested!==undefined&&Number.isFinite(requested)
      ?Math.max(1,Math.min(AI_SEARCH_TIME_BUDGET_MS,requested)):AI_SEARCH_TIME_BUDGET_MS;
    const report=await chooseAiMoveReport(event.data.publicState,event.data.beliefs,
      {diagnostics:event.data.diagnostics,timeBudgetMs,posterior});
    self.postMessage({...report,diagnostics:{...report.diagnostics,effectiveBudgetMs:timeBudgetMs,workerBuild},
      workerClocks:{ready:readyAt,received,finished:now()}});
  } catch {
    self.postMessage({...workerFallbackReport('ERROR_FALLBACK',now()-received),
      termination:'worker search threw',diagnostics:{workerBuild}});
  }
};
