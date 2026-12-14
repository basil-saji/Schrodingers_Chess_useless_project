import {applyMove, chooseAiMoveReport, inCheck, sampledWorlds, toPublicState, type AiSearchOptions, type AiSearchReport,
  type BeliefState, type GameState, type Power, type PublicState} from '../../game/engine';
import {inspectMemory} from '../beliefMemory';
import {adaptWorld, fromUci, toUci, type ResolvedPosition} from './position';
import {fairyVersion, type createUciEngine, type UciAnalysis, type UciLine} from './uci';
import {movementDisclosure} from './concealment';
import {defaultTacticalVerification,fairyPreset} from './config';
import {fairySafetyAlternatives, screenFairyRoots} from './royalSafety';
import {assessMate,verifyTacticalCandidate,type MateAssessment,type TacticalCandidate,type TacticalRun} from './tacticalVerification';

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

type Trial={position:ResolvedPosition;state:GameState; occurrences:number};
const scoreUtility=(score:UciLine['score'])=>score.kind==='mate'
  ? (score.value>0?1:-1)*(1-Math.min(50,Math.abs(score.value))*.001)
  : .85*Math.tanh(score.value/480);

/** Representative draws keep their empirical mass. Identical positions share UCI work. */
export function fairyBackend(engine:ReturnType<typeof createUciEngine>):DecisionBackend {
  return async (view,beliefs,options)=>{
    const started=performance.now();
    const preset=fairyPreset(options.fairyPreset);
    const budget=options.timeBudgetMs??preset.budgetMs;
    const deadline=started+budget;
    // This reserve covers late UCI delivery, tactical verification and report
    // finalization, or a short referee-safe recovery if the worker fails.
    const finishAt=deadline-265;
    // Keep the native allocation small. A busy worker may deliver bestmove
    // late, so let it drain inside the turn reserve and rebalance later slots.
    const replyBy=(allocation:number)=>Math.min(allocation+150,deadline-135);
    const run:FairyRun={requested:'fairy',used:'legacy',version:fairyVersion,
      sampled:0,distinct:0,compatible:0,wallMs:0,discovery:0,crossWorld:0,rootChecks:0,
      targetWorlds:preset.worlds,budgetMs:preset.budgetMs,analysisMs:0};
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
      const adapted=new WeakMap<GameState,ReturnType<typeof adaptWorld>>();
      const target=resolved?1:preset.worlds;
      for(let batch=0;batch<3&&worlds.length<target&&performance.now()<finishAt;batch++) {
        const samples=sampledWorlds(view,conditioning,target-worlds.length,samplingRandom,finishAt,options.posterior,false,work);
        if(!samples.length) break;
        run.sampled+=samples.length;
        for(const state of samples) {
          let position=adapted.get(state);
          if(!position) {
            position=adaptWorld(state);
            adapted.set(state,position);
          }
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
        if(incompatible.size) break;
      }
      run.distinct=trials.size;
      if(incompatible.size) return fallback([...incompatible].join('; '),'incompatible');
      if(!worlds.length) return fallback('No admissible nonterminal representative worlds','sampling');
      if(finishAt-performance.now()<220) return fallback('Insufficient shared Fairy-Stockfish budget','budget');
      if(engine.startupMs===undefined) return fallback('Fairy-Stockfish was not prepared before the decision','initialization');
      run.startupMs=engine.startupMs;

      const positions=[...trials.values()].sort((a,b)=>b.occurrences-a.occurrences);
      const singleWorld=positions.length===1;
      run.singleWorldPass=singleWorld;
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
      const screenStarted=performance.now();
      options.progress?.('screening');
      const safety=screenFairyRoots(view,conditioning,positions,Math.min(finishAt-200,screenStarted+Math.min(95,budget*.05)),options.random);
      run.royalScreen={ms:performance.now()-screenStarted,screened:safety.screened,probes:safety.probes,candidates:[]};
      const candidateMoves=new Set<string>();
      const worldLeaders=new Set<string>();
      const proven=new Set<string>();
      const proofEnd=performance.now()+12;
      for(const uci of sharedRoots) {
        if(performance.now()>=proofEnd) break;
        if(positions.every(({state,position})=>applyMove(state,position.legal.get(uci)!)?.winner===view.turn))
          proven.add(uci);
      }
      const discoveryStarted=performance.now();
      const discover=singleWorld?[]:positions.length<=3?positions:[positions[0],...positions.slice(1)
        .sort((a,b)=> {
          const overlap=(trial:Trial)=>[...trial.position.legal.keys()].filter(move=>positions[0].position.legal.has(move)).length/
            Math.max(trial.position.legal.size,positions[0].position.legal.size);
          return overlap(a)-overlap(b)||b.occurrences-a.occurrences;
        }).slice(0,2)];
      const discoveryEnd=discoveryStarted+Math.max(0,finishAt-discoveryStarted)*(positions.length>3?.30:.28);
      let nodes=0;
      const recordAnalysis=({lines,drainMs}:UciAnalysis)=>{
        nodes+=Math.max(0,...lines.map(line=>line.nodes));
        if(drainMs>0) {
          run.lateReplies=(run.lateReplies??0)+1;
          run.maxReplyDrainMs=Math.max(run.maxReplyDrainMs??0,drainMs);
        }
      };
      for(const [index,{position}] of discover.entries()) {
        checkCancelled();
        const end=performance.now()+(discoveryEnd-performance.now())/(discover.length-index);
        if(end-performance.now()<65) break; // Go straight to evaluation with the public shortlist.
        const searchStarted=performance.now();
        const analysis=await engine.analyze(position,end,[],Math.min(2,position.legal.size),replyBy(end));
        run.analysisMs!+=performance.now()-searchStarted;
        if(!position.legal.has(analysis.best)) return fallback('Fairy-Stockfish returned an invalid discovery move','invalid-result');
        run.discovery++;
        recordAnalysis(analysis);
        worldLeaders.add(analysis.best);
        for(const line of analysis.lines) if(position.legal.has(line.pv[0])) candidateMoves.add(line.pv[0]);
      }
      run.discoveryMs=performance.now()-discoveryStarted;
      const safer=[...safety.roots.keys()].filter(move=>safety.roots.get(move)!.coverage>0).sort(safety.compare);
      const common=singleWorld?[]:[...new Set([...proven,...worldLeaders,...safer.slice(0,2),...candidateMoves,...safety.emergency,...safer])]
        .filter(move=>safety.roots.get(move)?.coverage).slice(0,6);
      // Keep a root for each trial even if its legal set is disjoint.
      if(!singleWorld) for(const {position} of positions) {
        if(!common.some(move=>position.legal.has(move))) common.push(safer.find(move=>position.legal.has(move))!);
      }
      options.progress?.('search');
      const evaluationStarted=performance.now();
      const evaluations:Map<string,UciLine>[]=[];
      for(const [index,{position,state}] of positions.entries()) {
        checkCancelled();
        const legal=singleWorld?[]:common.filter(move=>position.legal.has(move));
        const end=performance.now()+(finishAt-performance.now())/(positions.length-index);
        if(end-performance.now()<45) return fallback('Fairy-Stockfish cross-world allocation expired','budget');
        const searchStarted=performance.now();
        const analysis=await engine.analyze(position,end,legal,singleWorld?Math.min(5,position.legal.size):legal.length,replyBy(end));
        run.analysisMs!+=performance.now()-searchStarted;
        if(!(singleWorld?position.legal.has(analysis.best):legal.includes(analysis.best)))
          return fallback('Fairy-Stockfish returned a move outside the constrained roots','invalid-result');
        run.crossWorld++;
        recordAnalysis(analysis);
        const map=new Map<string,UciLine>();
        for(const line of analysis.lines) {
          if(!(singleWorld?position.legal.has(line.pv[0]):legal.includes(line.pv[0]))) continue;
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
        if(singleWorld) {
          for(const move of proven) map.set(move,{score:{kind:'mate',value:1},depth:0,nodes:0,pv:[move]});
          common.push(...map.keys());
        }
        evaluations.push(map);
      }
      run.evaluationMs=performance.now()-evaluationStarted;
      const weights=positions.map(trial=>trial.occurrences/worlds.length);
      const ranking=common.flatMap(move=>{
        const applicable=positions.flatMap(({position},i)=>position.legal.has(move)?[i]:[]);
        const scores=applicable.map(i=>evaluations[i].get(move));
        if(!scores.length||!scores.every((line):line is UciLine=>line!==undefined)) return [];
        const mass=applicable.reduce((sum,i)=>sum+weights[i],0);
        const values=scores.map(line=>scoreUtility(line.score));
        const mean=values.reduce((sum,value,i)=>sum+value*weights[applicable[i]]/mass,0);
        const depth=Math.min(...scores.map(line=>line.depth));
        const loss=values.reduce((sum,value,i)=>sum+(value<-.9?weights[applicable[i]]:0),0);
        const root=safety.roots.get(move)!;
        const royalRisk=Math.max(1-mass,root.risk??0);
        const utility=.77*mean+.23*Math.min(...values)-.12*loss-1.1*royalRisk;
        return [{move, scores, applicable, mass, depth, utility, royalRisk,spread:Math.max(...values)-Math.min(...values)}];
      }).sort((a,b)=>b.utility-a.utility||b.depth-a.depth);
      if(!ranking.length) return fallback('No constrained candidate received comparable scores in every world','coverage');
      const tactical=(item:typeof ranking[number]):TacticalCandidate=>({
        move:safety.roots.get(item.move)!.move,spread:item.spread,
        trials:item.applicable.map((index,i)=>({state:positions[index].state,weight:weights[index],line:item.scores[i]})),
      });
      const penalties=new Map<string,number>();
      if(options.tacticalVerification??defaultTacticalVerification) {
        const begin=performance.now();
        const end=Math.min(deadline-65,begin+45);
        const previous=ranking[0];
        const assessments:TacticalRun['assessments']=[];
        const leaders=ranking.slice(0,3).filter(item=>previous.utility-item.utility<=.49);
        for(const [index,item] of leaders.entries()) {
          const now=performance.now();
          if(end-now<5) break;
          const allocation=now+(end-now)/(leaders.length-index);
          const assessment=verifyTacticalCandidate(view,conditioning,tactical(item),worlds,allocation,options.random);
          assessments.push(assessment);
          penalties.set(item.move,assessment.adjustment);
        }
        ranking.sort((a,b)=>(b.utility-(penalties.get(b.move)??0))-(a.utility-(penalties.get(a.move)??0))||b.depth-a.depth);
        run.verification={elapsedMs:performance.now()-begin,baseline:previous.move,selected:ranking[0].move,
          changed:ranking[0]!==previous,assessments};
      }
      const baseline=ranking[0];
      if(options.concealment) {
        const begin=performance.now();
        const end=Math.min(deadline-45,begin+16);
        const details:NonNullable<FairyRun['concealment']>={model:'public movement',elapsedMs:0,baseline:baseline.move,changed:false};
        // Mate scores, shallow evaluations and checked positions keep the
        // original search order. Limit the adjustment to close tactical peers.
        if(ranking.length>1&&baseline.depth>=4&&ranking.every(item=>item.mass>.999&&item.scores.every(line=>line.score.kind==='cp'))&&
            positions.every(({state})=>!inCheck(state,view.turn))) {
          const peer=ranking.filter(item=>item.depth>=4&&item.royalRisk<=baseline.royalRisk&&
            (penalties.get(item.move)??0)<=(penalties.get(baseline.move)??0)&&baseline.utility-item.utility<=.015&&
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
      const selectedMove=safety.roots.get(top.move)!.move;
      const reserve=fairySafetyAlternatives(safety.roots,new Set(ranking.map(item=>item.move)),safety.compare);
      run.alternatives=reserve.map(move=>{
        const entry=safety.roots.get(move)!;
        return {move,source:entry.coverage?'representative':entry.targetedLegal?'targeted':'public geometry'};
      });
      run.candidateCoverage=ranking.length;
      run.ranked=ranking.map(item=>item.move);
      run.mate=run.verification?.assessments.find(item=>item.move===top.move)?.mate??assessMate(view,conditioning,tactical(top));
      run.royalScreen.candidates=[...new Set([...ranking.map(item=>item.move),...reserve])].map(move=>{
        const {coverage,risk,riskMethod,threats,stressIllegal,targetedLegal}=safety.roots.get(move)!;
        return {move,coverage,risk,method:riskMethod,threats:threats.map(({id,power})=>`${id}:${power}`),stressIllegal,targetedLegal};
      });
      run.used='fairy';
      run.wallMs=performance.now()-started;
      run.selected={move:top.move,utility:top.utility-(penalties.get(top.move)??0),
        worlds:top.scores.map((line,i)=>({...line,weight:weights[top.applicable[i]]}))};
      let snapshot:ReturnType<typeof inspectMemory>|undefined;
      let diagnosticsError:string|undefined;
      if(options.diagnostics&&beliefs.memory&&performance.now()<deadline-30) {
        try {snapshot=inspectMemory(beliefs.memory);}
        catch(error) {diagnosticsError=error instanceof Error?error.message:String(error);}
      }
      const report:AiSearchReport={source:'COMPLETED_SEARCH',termination:'Fairy-Stockfish cross-world evaluation',
        selectedMove,elapsedMs:performance.now()-started,completedDepth:top.depth,nodes,quiescenceNodes:0,ttHits:0,ttStores:0,
        sampledWorlds:worlds.length,distinctWorlds:positions.length,deeplySearchedWorlds:run.crossWorld,
        rootCandidates:safety.roots.size,screenedCandidates:safety.screened,timedOut:false,
        perWorldRootScores:[],finalCandidateScores:[...ranking.map(candidate=>candidate.move),...reserve].map(move=>({
          move:safety.roots.get(move)!.move,perWorld:[],average:null,
        })),
        diagnostics:{fairy:run,diagnosticsError,belief:snapshot?{snapshot,...work,threatMs:run.royalScreen.ms,sampling:'independent representative draws with replacement',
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
