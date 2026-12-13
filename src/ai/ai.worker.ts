import { AI_SEARCH_TIME_BUDGET_MS, type AiSearchReport, type BeliefPosterior } from '../game/engine';
import { aiBuildIdentity } from './buildIdentity';
import { AI_WORKER_PROTOCOL, failureDetails, workerClock, type WorkerCommand, type WorkerRequest, type WorkerResponse, type WorkerStage } from './workerProtocol';
import {legacyBackend,fairyBackend} from './fairy/search';
import {createUciEngine,fairyVersion} from './fairy/uci';
import {fairyPreset} from './fairy/config';

let posterior:BeliefPosterior={particles:[]};
const engine=createUciEngine();
const derived=fairyBackend(engine);
let preparedGame:number|undefined;
let active:{id:number;cancelled:boolean}|undefined;
let queue=Promise.resolve();
const readyAt=workerClock();
const build={commit:aiBuildIdentity.commit,engine:aiBuildIdentity.engine,worker:aiBuildIdentity.worker};
const send=(response:WorkerResponse)=>self.postMessage(response);
send({type:'ready',protocol:AI_WORKER_PROTOCOL,build,at:readyAt});
const classification=(stage:WorkerStage)=>stage==='belief'?'inference':stage==='response'?'response-serialization':'worker-runtime';

async function searchTurn(request:WorkerRequest) {
  const received=workerClock();
  let stage:WorkerStage='request';
  const turn={id:request?.id,cancelled:false};
  active=turn;
  try {
    if (!request || !Number.isInteger(request.id) || !request.publicState || !request.beliefs) throw new TypeError('Invalid AI request');
    if(request.backend==='fairy'&&request.game!==undefined&&(preparedGame!==request.game||engine.startupMs===undefined))
      throw new Error('Fairy decision arrived without a ready engine for this game');
    const requested=request.softDeadline-received;
    const configured=request.backend==='fairy'?fairyPreset(request.fairyPreset).budgetMs:AI_SEARCH_TIME_BUDGET_MS;
    const timeBudgetMs=Number.isFinite(requested)?Math.max(1,Math.min(configured,requested)):configured;
    let seed=request.seed;
    const random=seed===undefined?undefined:()=>((seed=(Math.imul(seed!,1664525)+1013904223)>>>0)/2**32);
    const search=request.backend==='fairy'?derived:legacyBackend;
    const report=await search(request.publicState,request.beliefs,{
      diagnostics:request.diagnostics,timeBudgetMs,posterior,random,cancelled:()=>turn.cancelled,concealment:request.concealment,
      fairyPreset:request.fairyPreset,tacticalVerification:request.tacticalVerification,
      progress(next,checkpoint) {
        if(turn.cancelled) return;
        stage=next;
        try {send({type:'progress',id:request.id,stage,report:checkpoint,at:workerClock()});}
        catch { /* Optional progress must not stop the search. */ }
      },
    });
    if(turn.cancelled) return;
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
          fairy:response.diagnostics?.fairy&&{...response.diagnostics.fairy,selected:undefined}}};
      send({type:'result',id:request.id,report:minimal});
    }
  } catch(error) {
    if(!turn.cancelled) send({type:'failure',id:request?.id,failure:failureDetails(error,classification(stage),stage)});
  } finally {
    active=undefined;
  }
}

self.onmessage = (event: MessageEvent<WorkerCommand>) => {
  const request=event.data;
  const command=request&&typeof request==='object'&&'type' in request?request:undefined;
  if(command?.type==='cancel') {
    if(active?.id===command.id) active.cancelled=true;
    return;
  }
  queue=queue.then(async()=>{
    if(command?.type==='prepare-fairy') {
      const started=performance.now();
      try {
        await engine.ready(started+12_500);
        if(preparedGame!==command.game) {
          if(preparedGame!==undefined&&preparedGame!==0) await engine.newGame(performance.now()+1000);
          posterior={particles:[]};
          preparedGame=command.game;
        }
        send({type:'fairy-ready',token:command.token,ready:{game:command.game,version:fairyVersion,
          startupMs:engine.startupMs!,preparationMs:performance.now()-started}});
      } catch(error) {
        send({type:'fairy-prepare-failure',token:command.token,failure:failureDetails(error,'fairy-initialization','startup')});
      }
    } else {
      await searchTurn(request as WorkerRequest);
    }
  });
};
