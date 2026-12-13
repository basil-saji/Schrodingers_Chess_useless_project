import {applyMove, emergencyAiIntents, inspectPublicThreats, publicRoyalIntents, sampledWorlds,
  type BeliefState, type GameState, type Move, type Power, type PublicState, type RandomSource} from '../../game/engine';
import {geometricThreatProbability, type ThreatHypothesis} from '../threatBelief';
import {toUci, type ResolvedPosition} from './position';

type Trial={position:ResolvedPosition;state:GameState;occurrences:number};
export type SafetyRoot={move:Move;coverage:number;royal:boolean;risk?:number;riskMethod?:'joint'|'marginal bound';
  threats:ThreatHypothesis[];stressIllegal:number;targetedLegal:boolean};

/** All assignments here are observer-scoped. Directed tests never add posterior weight. */
export function screenFairyRoots(view:PublicState, beliefs:BeliefState,trials:readonly Trial[], deadline:number,
  random?:RandomSource) {
  const roots=new Map<string,SafetyRoot>();
  const kings=publicRoyalIntents(view);
  const king=view.pieces.find(piece=>piece.side===view.turn&&piece.power==='king');
  const make=(move:Move):SafetyRoot=>({move,coverage:0,royal:move.from.row===king?.square.row&&move.from.col===king.square.col,
    threats:[],stressIllegal:0,targetedLegal:false});
  for(const trial of trials) for(const [key,move] of trial.position.legal) {
    const root=roots.get(key)??make(move);
    root.coverage+=trial.occurrences;
    roots.set(key,root);
  }
  for(const move of kings) {
    const key=toUci(move);
    if(!roots.has(key)) roots.set(key,make(move));
  }
  const lexical=(a:string,b:string)=>a<b?-1:a>b?1:0;
  const order=[...roots.keys()].sort((a,b)=>Number(roots.get(b)!.royal)-Number(roots.get(a)!.royal)||
    roots.get(b)!.coverage-roots.get(a)!.coverage||lexical(a,b));
  const cached=new Map<string,{risk:number; method:SafetyRoot['riskMethod']}>();
  const marginal=new Map<string,ThreatHypothesis>();
  const total=trials.reduce((sum,trial)=>sum+trial.occurrences,0);
  const geometryEnd=performance.now()+Math.max(0,deadline-performance.now())*.55;
  for(const key of order) {
    if(performance.now()>=geometryEnd) break;
    const entry=roots.get(key)!;
    entry.threats=inspectPublicThreats(view,beliefs,entry.move).filter(threat=>threat.royal);
    for(const threat of entry.threats) {
      if((entry.royal||entry.coverage===total)&&!trials.some(({state})=>state.pieces.some(piece=>piece.id===threat.id&&piece.power===threat.power)))
        marginal.set(`${threat.id}:${threat.power}`,threat);
    }
    const signature=entry.threats.map(({id,power})=>`${id}:${power}`).sort().join(',');
    let stats=cached.get(signature);
    if(!stats) {
      const joint=beliefs.memory&&geometricThreatProbability(beliefs.memory,entry.threats,geometryEnd);
      stats={risk:joint??Math.min(1,entry.threats.reduce((sum,threat)=>sum+threat.marginal,0)),
        method:joint===undefined?'marginal bound':'joint'};
      cached.set(signature,stats);
    }
    entry.risk=stats.risk;
    entry.riskMethod=stats.method;
  }
  const screened=order.filter(key=>roots.get(key)!.risk!==undefined).length;
  const emergency=emergencyAiIntents(view,beliefs,Math.min(5,Math.max(0,deadline-performance.now())));
  const emergencyOrder=new Map(emergency.map((move,index)=>[toUci(move),index]));
  const compare=(a:string,b:string)=>{
    const left=roots.get(a)!,right=roots.get(b)!;
    return (left.risk??.5)-(right.risk??.5)||right.coverage-left.coverage||
      (emergencyOrder.get(a)??99)-(emergencyOrder.get(b)??99)||lexical(a,b);
  };
  let probes=0;
  const sample=(conditioned:BeliefState)=>sampledWorlds(view,conditioned,1,random,deadline,undefined,true)[0];
  for(const {id,power} of [...marginal.values()].sort((a,b)=>b.marginal-a.marginal).slice(0,2)) {
    if(performance.now()>=deadline) break;
    const world=sample({...beliefs,[id]:[power]});
    if(!world) continue;
    probes++;
    for(const entry of roots.values()) {
      if(performance.now()>=deadline) break;
      if(entry.threats.some(threat=>threat.id===id&&threat.power===power)&&!applyMove(world,entry.move)) entry.stressIllegal++;
    }
  }
  // Try to validate escapes absent from the representative roots by drawing
  // from the posterior with their possible geometric attackers excluded.
  for(const key of order.filter(key=>roots.get(key)!.royal&&roots.get(key)!.coverage===0).sort(compare).slice(0,3)) {
    if(performance.now()>=deadline) break;
    const entry=roots.get(key)!;
    if(entry.risk===undefined||entry.risk>=1) continue;
    const conditioned={...beliefs};
    for(const {id,power} of entry.threats) {
      const allowed=conditioned[id];
      if(Array.isArray(allowed)) conditioned[id]=(allowed as Power[]).filter(candidate=>candidate!==power);
    }
    const world=sample(conditioned);
    if(!world) continue;
    probes++;
    entry.targetedLegal=!!applyMove(world,entry.move);
  }
  return {roots,compare,emergency:emergency.map(toUci),screened,probes};
}

export function fairySafetyAlternatives(roots:Map<string,SafetyRoot>,ranked:ReadonlySet<string>,compare:(a:string,b:string)=>number) {
  const available=[...roots.keys()].filter(key=>!ranked.has(key)).sort(compare);
  const royal=available.filter(key=>roots.get(key)!.royal);
  const other=available.filter(key=>!roots.get(key)!.royal).slice(0,8);
  return [...royal,...other].sort((a,b)=>{
    const support=(key:string)=>Number(!!roots.get(key)!.coverage||roots.get(key)!.targetedLegal);
    return support(b)-support(a)||compare(a,b);
  });
}
