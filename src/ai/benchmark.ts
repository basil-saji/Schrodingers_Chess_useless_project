import {
  AI_SEARCH_TIME_BUDGET_MS, allLegalMoves, applyAiIntent, applyMove, chooseAiMoveReport, createBeliefs,
  createGame, moveKey, toPublicState, updateBeliefs,
  type BeliefState, type GameState, type Piece, type Power, type Side,
} from '../game/engine';

const sides=['white','black'] as const;
const powers:Power[]=['pawn','knight','bishop','rook','queen','king'];
const opposite=(side:Side):Side=>side==='black'?'white':'black';
const randomFor=(seed:number)=>()=> {
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  return seed/2**32;
};
const piece=(side:Side,power:Power,name:string):Piece=>{
  const square={row:8-Number(name[1]),col:'abcdefgh'.indexOf(name[0])};
  return {id:`${side}-${name}`,side,power,visual:'pawn',square,initialSquare:square,hasMoved:true};
};
const position=(pieces:Piece[]):GameState=>({
  pieces,turn:'black',history:[],status:'playing',moveNumber:1,
  castling:{white:{kingSide:false,queenSide:false},black:{kingSide:false,queenSide:false}},
});
const exactBeliefs=(state:GameState,side:Side)=>Object.assign(createBeliefs(state,side),
  Object.fromEntries(state.pieces.filter(unit=>unit.side!==side).map(unit=>[unit.id,[unit.power]])));

export async function benchmarkSafety() {
  const cases=[
    ['rook rush on the queen',position([piece('black','king','a8'),piece('black','queen','d5'),piece('white','rook','h5'),piece('white','king','h4')])],
    ['defended sacrifice with multiple recaptures',position([
      piece('black','king','e1'),piece('black','queen','c6'),piece('black','rook','e3'),piece('black','bishop','a3'),
      piece('white','king','h5'),piece('white','queen','e6'),piece('white','rook','h6'),piece('white','bishop','c4'),piece('white','knight','e7'),
    ])],
    ['mate bait',position([piece('black','king','a8'),piece('black','rook','h8'),piece('white','king','c6'),piece('white','queen','b6'),piece('white','knight','h1')])],
  ] as const;
  const measurements=[];
  for(const [scenario,state] of cases) {
    const view=toPublicState(state,'black'), beliefs=exactBeliefs(state,'black');
    for(let repeat=0;repeat<3;repeat++) {
      const options={timeBudgetMs:0,random:randomFor(42+repeat)};
      const baseline=await chooseAiMoveReport(view,beliefs,{...options,random:randomFor(42+repeat),safety:'one-recapture'});
      const stronger=await chooseAiMoveReport(view,beliefs,options);
      const evidence=stronger.finalCandidateScores.filter(candidate=>candidate.evidence?.immediateMates===0);
      const bestLoss=Math.min(...evidence.map(candidate=>candidate.evidence!.worstReplyLoss));
      const measure=(move:typeof baseline.selectedMove)=>{
        const chosen=move&&stronger.finalCandidateScores.find(item=>moveKey(item.move)===moveKey(move));
        const next=move&&applyMove(state,move);
        const immediateDefenses=evidence.filter(item=>item.evidence!.worstReplyLoss===bestLoss);
        const mates=next?.status==='playing'&&allLegalMoves(next,next.turn).some(reply=>applyMove(next,reply)?.winner===next.turn);
        return {move,avoidableLoss:chosen&&Number.isFinite(bestLoss)?Math.max(0,chosen.evidence!.worstReplyLoss-bestLoss):0,
          missedImmediateDefense:!!immediateDefenses.length&&!!(mates||chosen&&chosen.evidence!.worstReplyLoss>bestLoss),
          allowedImmediateMate:!!mates};
      };
      measurements.push({scenario,repeat,baseline:measure(baseline.selectedMove),stronger:measure(stronger.selectedMove)});
    }
  }
  return measurements;
}

function recordCalibration(state:GameState,beliefs:BeliefState) {
  let samples=0, retained=0, brier=0;
  for(const unit of state.pieces) {
    if(unit.side===beliefs.observer) continue;
    const candidates=beliefs[unit.id];
    if(!Array.isArray(candidates)) continue;
    const distribution=beliefs.probabilities?.[unit.id];
    samples++;
    if(candidates.includes(unit.power)) retained++;
    brier+=powers.reduce((sum,power)=>sum+((distribution?.[power]??0)-Number(power===unit.power))**2,0);
  }
  return {samples,retained,brier};
}

export async function benchmarkBeliefs() {
  let samples=0,retained=0,brier=0,priorBrier=0;
  for(const seed of [17,42,101,204]) {
    const random=randomFor(seed);
    let state=createGame(random);
    const beliefs={white:createBeliefs(state,'white'),black:createBeliefs(state,'black')};
    const prior={...beliefs};
    for(let ply=0;ply<24&&state.status==='playing';ply++) {
      const side=state.turn, observer=opposite(side);
      const moves=allLegalMoves(state,side);
      if(!moves.length) break;
      const next=applyMove(state,moves[Math.floor(random()*moves.length)])!;
      beliefs[observer]=updateBeliefs(beliefs[observer],toPublicState(state,observer),toPublicState(next,observer));
      const measured=recordCalibration(next,beliefs[observer]);
      samples+=measured.samples;
      retained+=measured.retained;
      brier+=measured.brier;
      priorBrier+=recordCalibration(next,prior[observer]).brier;
      state=next;
    }
  }
  return {samples,retained,brier:brier/samples,priorBrier:priorBrier/samples};
}

export async function benchmarkPairedGames(timeBudgetMs=AI_SEARCH_TIME_BUDGET_MS,maxPlies=20) {
  const boards=[
    position([piece('black','king','f3'),piece('black','queen','e2'),
      piece('white','king','h1'),piece('white','pawn','a5')]),
    position([piece('black','king','a8'),piece('black','queen','d6'),piece('black','pawn','f4'),
      piece('white','king','h1'),piece('white','rook','g2'),piece('white','pawn','c4')]),
    position([piece('black','king','c6'),piece('black','rook','d5'),piece('black','pawn','b5'),
      piece('white','king','g2'),piece('white','bishop','e3'),piece('white','pawn','h4')]),
  ];
  const games=[];
  for(const [board,start] of boards.entries()) for(const planner of sides) {
    const beliefs={white:createBeliefs(start,'white'),black:createBeliefs(start,'black')};
    const latency:Record<Side,number[]>={white:[],black:[]};
    let state=start, sharedMoves=0, fallbacks=0;
    for(let ply=0;ply<maxPlies&&state.status==='playing';ply++) {
      const side=state.turn, observer=opposite(side), view=toPublicState(state,side);
      const report=await chooseAiMoveReport(view,beliefs[side],{
        random:randomFor(1000*board+ply),timeBudgetMs,planning:side===planner,
      });
      latency[side].push(report.elapsedMs);
      if(report.finalCandidateScores[0]?.evidence?.sharedReplyScore!==undefined) sharedMoves++;
      const accepted=applyAiIntent(state,view,report.finalCandidateScores.map(candidate=>candidate.move));
      if(!accepted) break;
      if(accepted.fallback) fallbacks++;
      beliefs[observer]=updateBeliefs(beliefs[observer],toPublicState(state,observer),toPublicState(accepted.next,observer));
      state=accepted.next;
    }
    games.push({board,planner,plies:state.history.length,result:state.status==='playing'?'unfinished':state.winner===planner?'planner win':state.winner?'baseline win':'draw',
      reason:state.reason,sharedMoves,fallbacks,plannerLatencyMs:latency[planner],baselineLatencyMs:latency[opposite(planner)]});
  }
  return games;
}
