import {applyMove, inspectImmediateReplyLoss, inspectPublicThreats, legalMoves, sampledWorlds,
  type BeliefState, type GameState, type Move, type Power, type PublicState, type RandomSource} from '../../game/engine.ts';
import {geometricThreatProbability, type ThreatHypothesis} from '../threatBelief.ts';
import {fromUci,toUci} from './position.ts';
import type {UciLine} from './searchTypes.ts';

export type MateAssessment='sampled mate'|'sampled consensus'|'verified immediate mate'|'mate-in-one counterexample';
type Trial={state:GameState;weight:number;line:UciLine};
export type TacticalCandidate={move:Move;trials:Trial[];spread:number};
type Witness={source:'representative'|'directed'; reply?:string;attacker?:string;power?:Power;
  probability?:number;probabilityBasis?:'joint literal bound'|'marginal';loss:number;terminal:boolean;
  mateInOneRefuted:boolean;lineInterrupted?:boolean;rootIllegal?:boolean};
export type TacticalAssessment={move:string;mate?:MateAssessment;sampledMateMass:number;spread:number;
  sampledLoss:number;directedAttempts:number;witnesses:Witness[];adjustment:number};
export type TacticalRun={elapsedMs:number;baseline:string;selected:string;changed:boolean;assessments:TacticalAssessment[]};

const value:Record<Power,number>={pawn:100,knight:320,bishop:330,rook:500,queen:900,king:900};
const same=(a:Move['to'],b:Move['to'])=>a.row===b.row&&a.col===b.col;
const allLiveResolved=(view:PublicState,beliefs:BeliefState)=>beliefs.memory?.ply===view.history.length&&
  view.pieces.every(piece=>piece.side===view.turn||Array.isArray(beliefs[piece.id])&&
    (beliefs[piece.id] as Power[]).length===1);
const positive=(line:UciLine)=>line.score.kind==='mate'&&line.score.value>0;
const mateMass=(candidate:TacticalCandidate)=>candidate.trials.reduce((mass,trial)=>mass+(positive(trial.line)?trial.weight:0),0);

export function assessMate(view:PublicState,beliefs:BeliefState,candidate:TacticalCandidate):MateAssessment|undefined {
  const mass=mateMass(candidate);
  if(!mass) return;
  if(mass<.999999) return 'sampled mate';
  if(allLiveResolved(view,beliefs)&&candidate.trials.every(({state,line})=>
    line.score.value===1&&applyMove(state,candidate.move)?.winner===view.turn)) return 'verified immediate mate';
  return 'sampled consensus';
}

function targetedCapture(after:GameState,threat:ThreatHypothesis):{reply:string;loss:number;terminal:boolean}|undefined {
  const attacker=after.pieces.find(piece=>piece.id===threat.id&&piece.power===threat.power);
  const victim=after.pieces.find(piece=>piece.id===threat.target);
  if(!attacker||!victim||!legalMoves(after,attacker).some(square=>same(square,victim.square))) return;
  const reply={from:attacker.square,to:victim.square};
  const result=applyMove(after,reply);
  if(!result||result.lastMove?.capturedPieceId!==victim.id) return;
  const terminal=result.winner===attacker.side;
  const recapture=result.status==='playing'&&result.pieces.some(piece=>piece.side===result.turn&&
    legalMoves(result,piece).some(square=>same(square,victim.square)));
  const loss=terminal?900:Math.max(0,value[victim.power]-(recapture?value[result.lastMove.promotion??attacker.power]:0));
  return {reply:toUci(result.lastMove),loss,terminal};
}

/** The reference PV is a witness in its own world. A broken line alone cannot refute a longer forced mate. */
function lineInterrupted(after:GameState,line:UciLine,deadline:number) {
  let state:GameState|null=after;
  for(const token of line.pv.slice(1,5)) {
    if(performance.now()>=deadline) return;
    const move=fromUci(token);
    state=state&&move?applyMove(state,move):null;
    if(!state) return true;
    if(state.status==='over') return;
  }
}

export function verifyTacticalCandidate(view:PublicState,beliefs:BeliefState,candidate:TacticalCandidate,
  representative:readonly GameState[],deadline:number,random?:RandomSource):TacticalAssessment {
  const mate=assessMate(view,beliefs,candidate);
  const sampledMateMass=mateMass(candidate);
  const result:TacticalAssessment={move:toUci(candidate.move),mate,sampledMateMass,spread:candidate.spread,
    sampledLoss:0,directedAttempts:0,witnesses:[],adjustment:0};
  if(!beliefs.memory||beliefs.memory.ply!==view.history.length||mate==='verified immediate mate'||performance.now()>=deadline) return result;
  const immediateMate=candidate.trials.some(({line})=>positive(line)&&line.score.value===1);
  const immediateConsensus=immediateMate&&sampledMateMass>.999999&&candidate.trials.every(({line})=>line.score.value===1);
  const seekAlternateRoyal=!!mate||candidate.spread>=.65;
  const threats=inspectPublicThreats(view,beliefs,candidate.move,320);
  if(!seekAlternateRoyal&&!threats.length) return result;
  const ownsQueen=(id:string)=>view.pieces.some(piece=>piece.id===id&&piece.power==='queen');
  const priority=(threat:ThreatHypothesis)=>Number(ownsQueen(threat.target)||candidate.move.promotion==='queen')*2+
    threat.marginal-Number(threat.royal)*2;
  threats.sort((a,b)=>priority(b)-priority(a));
  let sampledTerminal=false;
  let sampledComplete=true;
  for(const {state,weight,line} of candidate.trials) {
    if(performance.now()>=deadline) {sampledComplete=false;break;}
    const after=applyMove(state,candidate.move);
    if(after?.status!=='playing') continue;
    if(positive(line)&&line.score.value===1) {
      result.witnesses.push({source:'representative',loss:0,terminal:false,probability:weight,mateInOneRefuted:true});
    }
    const reply=inspectImmediateReplyLoss(after,deadline);
    sampledComplete&&=reply.complete;
    result.sampledLoss=Math.max(result.sampledLoss,reply.loss);
    sampledTerminal||=reply.terminal;
  }
  const sample=(id:string,power:Power)=>sampledWorlds(view,{...beliefs,[id]:[power]},1,random,deadline,undefined,true)[0];
  const checked=new Set<string>();
  const record=(world:GameState,threat:ThreatHypothesis|{id:string;power:Power;marginal:number})=>{
    const after=applyMove(world,candidate.move);
    if(!after) {
      // Root illegality is already covered by the royal-safety ranking.
      result.witnesses.push({source:'directed',attacker:threat.id,power:threat.power,rootIllegal:true,
        loss:0,terminal:false,mateInOneRefuted:immediateMate});
      return;
    }
    const mateInOneRefuted=immediateMate&&after.winner!==view.turn;
    if(after.status!=='playing'&&!mateInOneRefuted) return;
    const capture=after.status==='playing'&&'target' in threat?targetedCapture(after,threat):undefined;
    const check=after.status==='playing'&&performance.now()<deadline?inspectImmediateReplyLoss(after,deadline):undefined;
    const line=candidate.trials.find(trial=>positive(trial.line))?.line;
    const interrupted=line&&after.status==='playing'?lineInterrupted(after,line,deadline):undefined;
    const terminal=capture?.terminal??!!check?.terminal;
    const loss=capture?.loss??check?.loss??0;
    if(!loss&&!terminal&&!mateInOneRefuted&&!interrupted) return;
    const geometric=geometricThreatProbability(beliefs.memory!,[{...threat,target:'',royal:false}],deadline);
    const probability=geometric??threat.marginal;
    result.witnesses.push({source:'directed',attacker:threat.id,power:threat.power,reply:capture?.reply,probability,
      probabilityBasis:geometric===undefined?'marginal':'joint literal bound',loss,terminal,mateInOneRefuted,lineInterrupted:interrupted});
    // Each witness establishes a feasible reply. Its literal probability
    // bounds the event from above because the legality can depend on other
    // powers. Take the largest adjustment, rather than summing correlated risks.
    const extraLoss=sampledComplete?Math.max(0,loss-result.sampledLoss):0;
    const material=.58*(extraLoss/900)*Math.sqrt(probability);
    const counterMate=immediateConsensus&&mateInOneRefuted ? .02+.82*probability : 0;
    const terminalRisk=sampledComplete&&terminal&&!sampledTerminal ? .78*Math.sqrt(probability) : 0;
    result.adjustment=Math.max(result.adjustment,Math.min(.49,Math.max(material,counterMate,terminalRisk)));
  };
  for(const threat of threats) {
    if(result.directedAttempts>=3||performance.now()>=deadline) break;
    const key=`${threat.id}:${threat.power}`;
    if(checked.has(key)||representative.some(world=>world.pieces.some(piece=>piece.id===threat.id&&piece.power===threat.power))) continue;
    checked.add(key);
    result.directedAttempts++;
    const world=sample(threat.id,threat.power);
    if(world) record(world,threat);
  }
  // A different hidden royal can break a mating line even when no valuable
  // piece is geometrically capturable in the sampled assignments.
  if(seekAlternateRoyal&&result.directedAttempts<4&&performance.now()<deadline&&!allLiveResolved(view,beliefs)) {
    const royal=view.pieces.filter(piece=>piece.side!==view.turn&&
      !representative.some(world=>world.pieces.some(unit=>unit.id===piece.id&&unit.power==='king')))
      .map(piece=>({id:piece.id,power:'king' as const,marginal:beliefs.probabilities?.[piece.id]?.king??0}))
      .sort((a,b)=>b.marginal-a.marginal)[0];
    if(royal?.marginal) {
      result.directedAttempts++;
      const world=sample(royal.id,royal.power);
      if(world) record(world,royal);
    }
  }
  if(result.witnesses.some(item=>item.mateInOneRefuted)) result.mate='mate-in-one counterexample';
  return result;
}
