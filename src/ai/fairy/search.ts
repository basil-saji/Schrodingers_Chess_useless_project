import {applyMove, chooseAiMoveReport, emergencyAiIntents, inCheck, sampledWorlds, toPublicState, type AiSearchOptions, type AiSearchReport,
  type BeliefState, type GameState, type Power, type PublicState} from '../../game/engine';
import {inspectMemory} from '../beliefMemory';
import {adaptWorld, fromUci, toUci, type ResolvedPosition} from './position';
import {fairyVersion, type createUciEngine, type UciAnalysis, type UciLine} from './uci';
import {movementDisclosure} from './concealment';

export type BackendName='legacy'|'fairy';
export type DecisionBackend=(state:PublicState,beliefs:BeliefState,options:AiSearchOptions)=>Promise<AiSearchReport>;
export const legacyBackend:DecisionBackend=chooseAiMoveReport;
export type FairyRun={
  requested:'fairy'; used:BackendName; version:string; reason?:string;
  fallbackCategory?:'incompatible'|'initialization'|'sampling'|'coverage'|'budget'|'engine'|'invalid-result';
  sampled:number; distinct:number; compatible:number; startupMs?:number; wallMs:number;
  terminalWorlds?:number;
  capturedRoyalExclusions?:number;
  discovery:number; crossWorld:number; rootChecks:number;
  lateReplies?:number; maxReplyDrainMs?:number;
  concealment?:{model:'public movement'; elapsedMs:number; baseline:string; baselineBits?:number; selectedBits?:number; changed:boolean};
  selected?: {move:string;utility:number;worlds:{weight:number;score:UciLine['score'];depth:number;pv:string[]}[]};
};

type Trial={position:ResolvedPosition;state:GameState; occurrences:number};
const scoreUtility=(score:UciLine['score'])=>score.kind==='mate'
  ? (score.value>0?1:-1)*(1-Math.min(50,Math.abs(score.value))*.001)
  : .85*Math.tanh(score.value/480);

/** Representative draws keep their empirical mass. Identical positions share UCI work. */
export function fairyBackend(engine:ReturnType<typeof createUciEngine>):DecisionBackend {
  return async (view,beliefs,options)=>{
    const started=performance.now();
    const budget=options.timeBudgetMs??1800;
    const deadline=started+budget;
    const finishAt=deadline-280;
    // Keep the native allocation small. A busy worker may deliver bestmove
    // late, so let it drain inside the turn reserve and rebalance later slots.
    const replyBy=(allocation:number)=>Math.min(allocation+150,deadline-135);
    const run:FairyRun={requested:'fairy',used:'legacy',version:fairyVersion,
      sampled:0,distinct:0,compatible:0,wallMs:0,discovery:0,crossWorld:0,rootChecks:0};
    const draws:number[]=[];
    const samplingRandom=options.random && (()=>{
      const value=options.random!();
      draws.push(value);
      return value;
    });
    const checkCancelled=()=>{
      if(options.cancelled?.()) throw new Error('Fairy decision cancelled');
    };
    const fallback=async(reason:string, category:NonNullable<FairyRun['fallbackCategory']>)=>{
      checkCancelled();
      run.reason=reason;
      run.fallbackCategory=category;
      run.startupMs??=engine.startupMs;
      run.wallMs=performance.now()-started;
      const progress=options.progress && ((stage:Parameters<NonNullable<AiSearchOptions['progress']>>[0], report?:AiSearchReport)=>
        options.progress?.(stage,report&&{...report,diagnostics:{...report.diagnostics,fairy:{...run}}}));
      let replay=0;
      const random=options.random && (()=>draws[replay++]??options.random!());
      const report=await legacyBackend(view,beliefs,{...options,progress,random,timeBudgetMs:Math.max(1,deadline-performance.now())});
      return {...report,elapsedMs:performance.now()-started,diagnostics:{...report.diagnostics,fairy:run}};
    };

    // Reject a misrouted authoritative position before invoking either backend.
    if(view.turn!==beliefs.observer||view.pieces.some(piece=>piece.side!==beliefs.observer&&piece.power!==undefined)) {
      throw new Error('Rejected non-observer-scoped Fairy-Stockfish input');
    }
    try {
      options.progress?.('belief');
      const work={inferenceMs:0,samplingMs:0};
      const live=new Set(view.pieces.map(piece=>piece.id));
      const conditioning:BeliefState={...beliefs};
      for(const id of Object.keys(beliefs.memory?.pieces??{})) {
        const powers=beliefs[id];
        if(live.has(id)||!Array.isArray(powers)||!powers.includes('king')) continue;
        // A captured royal would already have ended the public game.
        conditioning[id]=(powers as Power[]).filter(power=>power!=='king');
        run.capturedRoyalExclusions=(run.capturedRoyalExclusions??0)+1;
      }
      const resolved=view.pieces.filter(piece=>piece.side!==beliefs.observer)
        .every(piece=>Array.isArray(beliefs[piece.id])&&(beliefs[piece.id] as unknown[]).length===1);
      const worlds:GameState[]=[];
      const trials=new Map<string,Trial>(), incompatible=new Set<string>();
      const target=resolved?1:3;
      for(let batch=0;batch<3&&worlds.length<target&&performance.now()<finishAt;batch++) {
        const samples=sampledWorlds(view,conditioning,target-worlds.length,samplingRandom,finishAt,options.posterior,false,work);
        if(!samples.length) break;
        run.sampled+=samples.length;
        for(const state of samples) {
          const position=adaptWorld(state);
          if('reason' in position) {
            // A decision is requested for a game in progress. An already ended
            // hypothetical position cannot supply a continuation for that turn.
            if(position.terminal) run.terminalWorlds=(run.terminalWorlds??0)+1;
            else incompatible.add(position.reason);
            continue;
          }
          worlds.push(state);
          const key=position.command;
          const existing=trials.get(key);
          if(existing) existing.occurrences++;
          else trials.set(key,{state,position,occurrences:1});
          run.compatible++;
        }
        if(incompatible.size||!run.terminalWorlds) break;
      }
      run.distinct=trials.size;
      if(incompatible.size) return fallback([...incompatible].join('; '),'incompatible');
      if(!worlds.length) return fallback('No admissible nonterminal representative worlds','sampling');
      if(worlds.length<target) return fallback('Representative sampling did not finish','sampling');
      if(finishAt-performance.now()<220) return fallback('Insufficient shared Fairy-Stockfish budget','budget');
      if(engine.startupMs===undefined) return fallback('Fairy-Stockfish was not prepared before the decision','initialization');
      run.startupMs=engine.startupMs;

      const positions=[...trials.values()];
      options.progress?.('generation');
      for(const {position} of positions) {
        checkCancelled();
        const legal=await engine.legalMoves(position,Math.min(finishAt,performance.now()+140));
        if(legal.size!==position.legal.size||[...legal].some(move=>!position.legal.has(move))) {
          return fallback('Fairy-Stockfish and referee legal root moves differ','incompatible');
        }
        run.rootChecks++;
      }
      const sharedRoots=[...positions[0].position.legal.keys()].filter(move=>
        positions.every(({position})=>position.legal.has(move)));
      if(!sharedRoots.length) return fallback('No move is legal in every representative world','coverage');
      const candidateMoves=new Set<string>();
      const proven=new Set(sharedRoots);
      const discoveryEnd=performance.now()+Math.max(0,finishAt-performance.now())*.38;
      let nodes=0;
      const recordAnalysis=({lines,drainMs}:UciAnalysis)=>{
        nodes+=Math.max(0,...lines.map(line=>line.nodes));
        if(drainMs>0) {
          run.lateReplies=(run.lateReplies??0)+1;
          run.maxReplyDrainMs=Math.max(run.maxReplyDrainMs??0,drainMs);
        }
      };
      for(const [index,{position,state}] of positions.entries()) {
        checkCancelled();
        const end=performance.now()+(discoveryEnd-performance.now())/(positions.length-index);
        if(end-performance.now()<45) return fallback('Fairy-Stockfish candidate discovery did not finish','budget');
        const analysis=await engine.analyze(position,end,sharedRoots,Math.min(2,sharedRoots.length),replyBy(end));
        if(!sharedRoots.includes(analysis.best)) return fallback('Fairy-Stockfish returned an invalid discovery move','invalid-result');
        run.discovery++;
        recordAnalysis(analysis);
        candidateMoves.add(analysis.best);
        for(const line of analysis.lines) if(position.legal.has(line.pv[0])) candidateMoves.add(line.pv[0]);
        for(const uci of proven) {
          if(performance.now()>=discoveryEnd) {proven.clear();break;}
          const move=position.legal.get(uci);
          const reply=move&&applyMove(state,move);
          if(reply?.status!=='over'||reply.winner!==view.turn) proven.delete(uci);
        }
      }
      const tactical=emergencyAiIntents(view,beliefs,5).slice(0,2).map(toUci);
      const common=[...new Set([...proven,...candidateMoves,...tactical])]
        .filter(move=>positions.every(({position})=>position.legal.has(move))).slice(0,6);
      if(!common.length) return fallback('No discovered candidate is legal in every representative world','coverage');
      options.progress?.('search');
      const evaluations:Map<string,UciLine>[]=[];
      for(const [index,{position,state}] of positions.entries()) {
        checkCancelled();
        const end=performance.now()+(finishAt-performance.now())/(positions.length-index);
        if(end-performance.now()<45) return fallback('Fairy-Stockfish cross-world allocation expired','budget');
        const analysis=await engine.analyze(position,end,common,common.length,replyBy(end));
        if(!common.includes(analysis.best)) return fallback('Fairy-Stockfish returned a move outside the constrained roots','invalid-result');
        run.crossWorld++;
        recordAnalysis(analysis);
        const map=new Map<string,UciLine>();
        for(const line of analysis.lines) {
          if(!common.includes(line.pv[0])) continue;
          let replay:GameState|null=state;
          const pv:string[]=[];
          for(const token of line.pv) {
            const move=fromUci(token);
            if(!move||!replay) {replay=null;break;}
            if(replay.status==='over') {
              if(pv.length!==1) replay=null;
              break;
            }
            replay=applyMove(replay,move);
            if(!replay) break;
            pv.push(token);
          }
          if(replay&&pv.length) {
            const immediate=applyMove(state,position.legal.get(pv[0])!);
            const score=immediate?.status==='over'
              ? immediate.winner?{kind:'mate' as const,value:immediate.winner===view.turn?1:-1}:{kind:'cp' as const,value:0}
              :line.score;
            map.set(pv[0],{...line,score,pv});
          }
        }
        evaluations.push(map);
      }
      const weights=positions.map(trial=>trial.occurrences/worlds.length);
      const ranking=common.flatMap(move=>{
        const scores=evaluations.map(evaluation=>evaluation.get(move));
        if(!scores.every((line):line is UciLine=>line!==undefined)) return [];
        const values=scores.map(line=>scoreUtility(line.score));
        const mean=values.reduce((sum,value,i)=>sum+value*weights[i],0);
        const depth=Math.min(...scores.map(line=>line.depth));
        const loss=values.reduce((sum,value,i)=>sum+(value<-.9?weights[i]:0),0);
        return [{move, scores, depth, utility:.77*mean+.23*Math.min(...values)-.12*loss}];
      }).sort((a,b)=>b.utility-a.utility||b.depth-a.depth);
      if(!ranking.length) return fallback('No constrained candidate received comparable scores in every world','coverage');
      const baseline=ranking[0];
      if(options.concealment) {
        const begin=performance.now();
        const end=Math.min(deadline-45,begin+16);
        const details:NonNullable<FairyRun['concealment']>={model:'public movement',elapsedMs:0,baseline:baseline.move,changed:false};
        // Mate scores, shallow evaluations and checked positions keep the
        // original search order. Limit the adjustment to close tactical peers.
        if(ranking.length>1&&baseline.depth>=4&&ranking.every(item=>item.scores.every(line=>line.score.kind==='cp'))&&
            positions.every(({state})=>!inCheck(state,view.turn))) {
          const peer=ranking.filter(item=>item.depth>=4&&baseline.utility-item.utility<=.015&&
            item.scores.every((line,i)=>line.score.value>=baseline.scores[i].score.value-15));
          const measure=peer.length>1?movementDisclosure(view,view.turn,end):undefined;
          const bits=(move:string)=>{
            const first=positions[0];
            const next=applyMove(first.state,first.position.legal.get(move)!);
            if(next?.status==='playing') return measure?.(toPublicState(next));
          };
          if(measure) {
            const initial=bits(baseline.move);
            details.baselineBits=details.selectedBits=initial;
            if(initial!==undefined) {
              let best=baseline;
              let adjusted=baseline.utility;
              for(const item of peer.slice(1)) {
                if(performance.now()>=end) break;
                const disclosed=bits(item.move);
                if(disclosed===undefined||initial-disclosed<.5) continue;
                const score=item.utility+.0075*Math.min(2,initial-disclosed);
                if(score>adjusted) {best=item;adjusted=score;details.selectedBits=disclosed;}
              }
              if(best!==baseline) {
                ranking.splice(ranking.indexOf(best),1);
                ranking.unshift(best);
                details.changed=true;
              }
            }
          }
        }
        details.elapsedMs=performance.now()-begin;
        run.concealment=details;
      }
      const top=ranking[0];
      const selectedMove=positions[0].position.legal.get(top.move)!;
      run.used='fairy';
      run.wallMs=performance.now()-started;
      run.selected={move:top.move,utility:top.utility,worlds:top.scores.map((line,i)=>({...line,weight:weights[i]}))};
      let snapshot:ReturnType<typeof inspectMemory>|undefined;
      let diagnosticsError:string|undefined;
      if(options.diagnostics&&beliefs.memory&&performance.now()<deadline-30) {
        try {snapshot=inspectMemory(beliefs.memory);}
        catch(error) {diagnosticsError=error instanceof Error?error.message:String(error);}
      }
      const report:AiSearchReport={source:'COMPLETED_SEARCH',termination:'Fairy-Stockfish cross-world evaluation',
        selectedMove,elapsedMs:performance.now()-started,completedDepth:top.depth,nodes,quiescenceNodes:0,ttHits:0,ttStores:0,
        sampledWorlds:worlds.length,distinctWorlds:positions.length,rootCandidates:common.length,timedOut:false,
        perWorldRootScores:[],finalCandidateScores:ranking.map(candidate=>({
          move:positions[0].position.legal.get(candidate.move)!,perWorld:[],average:null,
        })),
        diagnostics:{fairy:run,diagnosticsError,belief:snapshot?{snapshot,...work,threatMs:0,sampling:'independent representative draws with replacement',
          worlds:worlds.map(world=>Object.keys(snapshot.pieces).flatMap(id=>world.pieces.find(piece=>piece.id===id)?.power??[]))}:undefined},
      };
      options.progress?.('finalizing',report);
      return report;
    } catch(error) {
      const reason=error instanceof Error?error.message:String(error);
      return fallback(reason,/initialization|startup|identity/.test(reason)?'initialization':/deadline/.test(reason)?'budget':'engine');
    }
  };
}
