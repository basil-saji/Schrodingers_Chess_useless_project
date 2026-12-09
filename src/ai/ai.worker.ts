import { chooseAiMoveReport, workerFallbackReport, type BeliefPosterior, type BeliefState, type PublicState } from '../game/engine';

type AiRequest = { publicState: PublicState; beliefs: BeliefState; diagnostics?:boolean; timeBudgetMs?:number };
const posterior:BeliefPosterior={particles:[]};

self.onmessage = async (event: MessageEvent<AiRequest>) => {
  const start=performance.now();
  try {
    const report=await chooseAiMoveReport(event.data.publicState,event.data.beliefs,
      {diagnostics:event.data.diagnostics,timeBudgetMs:event.data.timeBudgetMs,posterior});
    self.postMessage(report);
  } catch {
    self.postMessage(workerFallbackReport('ERROR_FALLBACK',performance.now()-start));
  }
};
