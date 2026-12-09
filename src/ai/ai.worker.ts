import { AI_SEARCH_TIME_BUDGET_MS, type AiSearchReport, type BeliefPosterior } from '../game/engine';
import { aiBuildIdentity } from './buildIdentity';
import { AI_WORKER_PROTOCOL, failureDetails, workerClock, type WorkerRequest, type WorkerResponse, type WorkerStage } from './workerProtocol';
import {legacyBackend,stockfishBackend} from './stockfish/search';
import {createUciEngine} from './stockfish/uci';

const posterior:BeliefPosterior={particles:[]};
const derived=stockfishBackend(createUciEngine());
const readyAt=workerClock();
const build={commit:aiBuildIdentity.commit,engine:aiBuildIdentity.engine,worker:aiBuildIdentity.worker};
const send=(response:WorkerResponse)=>self.postMessage(response);
send({type:'ready',protocol:AI_WORKER_PROTOCOL,build,at:readyAt});
const classification=(stage:WorkerStage)=>stage==='belief'?'inference':stage==='response'?'response-serialization':'worker-runtime';

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const received=workerClock();
  const request=event.data;
  let stage:WorkerStage='request';
  try {
    if (!request || !Number.isInteger(request.id) || !request.publicState || !request.beliefs) throw new TypeError('Invalid AI request');
    const requested=request.softDeadline-received;
    const timeBudgetMs=Number.isFinite(requested)?Math.max(1,Math.min(AI_SEARCH_TIME_BUDGET_MS,requested)):AI_SEARCH_TIME_BUDGET_MS;
    let seed=request.seed;
    const random=seed===undefined?undefined:()=>((seed=(Math.imul(seed!,1664525)+1013904223)>>>0)/2**32);
    const search=request.backend==='stockfish19'?derived:legacyBackend;
    const report=await search(request.publicState,request.beliefs,{
      diagnostics:request.diagnostics,timeBudgetMs,posterior,random,
      progress(next,checkpoint) {
        stage=next;
        try {send({type:'progress',id:request.id,stage,report:checkpoint,at:workerClock()});}
        catch { /* Optional progress must not stop the search. */ }
      },
    });
    stage='response';
    const response:AiSearchReport={...report,diagnostics:{...report.diagnostics,effectiveBudgetMs:timeBudgetMs,workerBuild:build},
      workerClocks:{ready:readyAt,received,finished:workerClock()}};
    try {send({type:'result',id:request.id,report:response});}
    catch (error) {
      const failure=failureDetails(error,'response-serialization',stage);
      // Preserve coordinate intents and essential numeric telemetry if optional fields cannot be cloned.
      const minimal:AiSearchReport={...response,
        finalCandidateScores:response.finalCandidateScores.map(({move})=>({
          move:{from:{row:move.from.row,col:move.from.col},to:{row:move.to.row,col:move.to.col},promotion:move.promotion},
          perWorld:[],average:null,
        })),
        selectedMove:null,terminalValidation:undefined,
        diagnostics:{effectiveBudgetMs:timeBudgetMs,workerBuild:build,diagnosticsError:failure.message,
          stockfish:response.diagnostics?.stockfish&&{...response.diagnostics.stockfish,selected:undefined}}};
      send({type:'result',id:request.id,report:minimal});
    }
  } catch(error) {
    send({type:'failure',id:request?.id,failure:failureDetails(error,classification(stage),stage)});
  }
};
