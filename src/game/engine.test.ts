import { describe, expect, it, vi } from 'vitest';
import {
  applyAiIntent,
  applyMove,
  allLegalMoves,
  createGame,
  inCheck,
  legalMoves,
  chooseAiMove,
  chooseAiMoveReport,
  createBeliefs,
  evaluateChampion,
  toPublicState,
  toPlayerSessionView,
  updateBeliefs,
  royal,
  search,
  sampledWorlds,
  moveKey,
  positionHash,
  forecastRoot,
  zobristHash,
  type CastlingRights,
  type GameState,
  type Piece,
  type Power,
  type Side,
} from './engine';
import { benchmarkBeliefs, benchmarkSafety } from '../ai/benchmark';

const rights: CastlingRights = {
  white: { kingSide: true, queenSide: true },
  black: { kingSide: true, queenSide: true },
};

function piece(id: string, side: Side, power: Power, row: number, col: number, visual: Power = power, hasMoved = false): Piece {
  return { id, side, power, visual, square: { row, col }, initialSquare: { row, col }, hasMoved };
}

function state(pieces: Piece[], turn: Side = 'white'): GameState {
  return { pieces, turn, history: [], castling: structuredClone(rights), status: 'playing', moveNumber: 1 };
}

describe('single-player threat response', () => {
  it('uses a tactical capture during worker failure without passing actual enemy powers into the fallback', () => {
    const game = state([
      piece('bk','black','king',0,7),piece('bq','black','queen',4,3,'pawn'),
      piece('wk','white','king',7,7),piece('wr','white','rook',0,3,'bishop'),
    ],'black');
    const view=toPublicState(game,'black');
    const beliefs={...createBeliefs(view,'black'),wk:['king'] as Power[],wr:['rook'] as Power[]};
    expect(view.pieces.find(piece=>piece.id==='wr')?.power).toBeUndefined();
    const accepted=applyAiIntent(game,view,[],beliefs);
    expect(accepted?.mechanism).toBe('tactical');
    expect(accepted?.next.lastMove?.capturedPieceId).toBe('wr');
  });
  it('moves an attacked queen to safety when there is no time for deeper search', async () => {
    const game = state([
      piece('black-royal', 'black', 'king', 0, 0, 'pawn'),
      piece('black-queen', 'black', 'queen', 3, 3, 'knight'),
      piece('white-rook', 'white', 'rook', 3, 7, 'pawn'),
      piece('white-royal', 'white', 'king', 4, 7, 'bishop'),
    ], 'black');
    const beliefs = { ...createBeliefs(game, 'black'), 'white-rook': ['rook'] as Power[], 'white-royal': ['king'] as Power[] };
    const { selectedMove } = await chooseAiMoveReport(toPublicState(game, 'black'), beliefs, { timeBudgetMs: 0 });
    expect(selectedMove).not.toBeNull();
    const next = applyMove(game, selectedMove!)!;
    const queen = next.pieces.find(unit => unit.id === 'black-queen')!;
    expect(allLegalMoves(next, 'white').some(move => move.to.row === queen.square.row && move.to.col === queen.square.col)).toBe(false);
  });

  it('takes an exposed attacker after observing its actual move', async () => {
    const previous = state([
      piece('black-royal', 'black', 'king', 0, 0, 'pawn'),
      piece('black-queen', 'black', 'queen', 3, 3, 'knight'),
      piece('white-attacker', 'white', 'rook', 1, 7, 'pawn'),
      piece('white-royal', 'white', 'king', 6, 7, 'bishop'),
    ]);
    const game = applyMove(previous,{from:{row:1,col:7},to:{row:3,col:7}})!;
    const initial = {...createBeliefs(previous,'black'),'white-royal':['king'] as Power[]};
    const publicState = toPublicState(game,'black');
    const beliefs = updateBeliefs(initial,toPublicState(previous,'black'),publicState);
    expect(beliefs['white-attacker']).toEqual(['rook','queen']);
    const report = await chooseAiMoveReport(publicState,beliefs,{timeBudgetMs:0});
    expect(report.selectedMove).toEqual({from:{row:3,col:3},to:{row:3,col:7}});
  });

  it('passes up a hanging piece when the capture allows mate in one', async () => {
    const game = state([
      piece('black-royal','black','king',0,0,'pawn'),
      piece('black-rook','black','rook',0,7,'knight'),
      piece('white-royal','white','king',2,2,'bishop'),
      piece('white-queen','white','queen',2,1,'pawn'),
      piece('white-bait','white','knight',7,7,'rook'),
    ], 'black');
    const allowsMate=(position:GameState)=>allLegalMoves(position,'white')
      .some(reply=>applyMove(position,reply)?.reason==='Checkmate');
    const takingBait=applyMove(game,{from:{row:0,col:7},to:{row:7,col:7}})!;
    expect(allowsMate(takingBait)).toBe(true);
    const beliefs={...createBeliefs(game,'black'),'white-royal':['king'] as Power[],
      'white-queen':['queen'] as Power[],'white-bait':['knight'] as Power[]};
    const report=await chooseAiMoveReport(toPublicState(game,'black'),beliefs,{timeBudgetMs:0});
    expect(report.selectedMove).not.toBeNull();
    expect(allowsMate(applyMove(game,report.selectedMove!)!)).toBe(false);
  });

  it('does not confuse a rook moving two squares with castling', () => {
    const previous = state([
      piece('white-royal','white','king',7,0),
      piece('white-mover','white','rook',4,4,'king'),
      piece('black-royal','black','king',0,0),
    ]);
    const game = applyMove(previous,{from:{row:4,col:4},to:{row:4,col:6}})!;
    const beliefs = updateBeliefs(createBeliefs(previous,'black'),toPublicState(previous,'black'),toPublicState(game,'black'));
    expect(beliefs['white-mover']).toEqual(['rook','queen']);
  });

  it('updates an observed promotion to the publicly chosen power', () => {
    const previous = state([
      piece('white-royal','white','king',7,0),
      piece('white-promoter','white','pawn',1,4,'rook'),
      piece('black-royal','black','king',0,0),
    ]);
    const game = applyMove(previous,{from:{row:1,col:4},to:{row:0,col:4},promotion:'knight'})!;
    const publicState = toPublicState(game,'black');
    const beliefs = updateBeliefs(createBeliefs(previous,'black'),toPublicState(previous,'black'),publicState);
    expect(publicState.pieces.find(unit=>unit.id==='white-promoter')?.power).toBeUndefined();
    expect(beliefs['white-promoter']).toEqual(['knight']);
  });

  it('keeps authoritative repetition records out of the AI view', () => {
    const game = createGame();
    expect(game.positionCounts).toBeDefined();
    expect(toPublicState(game, 'black')).not.toHaveProperty('positionCounts');
    expect(toPublicState(game, 'black').castling).not.toHaveProperty('white');
    expect(toPublicState(game, 'black')).not.toHaveProperty('halfMoveClock');
  });

  it.each([undefined,'downside'] as const)('keeps a hidden royal swap out of worker rankings with policy %s', async experimentalRootPolicy => {
    const game=state([
      piece('bk','black','king',0,0,'bishop'), piece('br','black','rook',1,1,'pawn'),
      piece('w1','white','king',7,7,'pawn'), piece('w2','white','rook',6,5,'king'),
    ],'black');
    const swapped={...game,halfMoveClock:99,positionCounts:{hidden:2},pieces:game.pieces.map(unit=>
      unit.id==='w1'?{...unit,power:'rook' as const}:unit.id==='w2'?{...unit,power:'king' as const}:unit)};
    const input=(position:GameState)=>structuredClone({view:toPublicState(position,'black'),beliefs:createBeliefs(position,'black')});
    const original=input(game), alternative=input(swapped);
    expect(original).toEqual(alternative);
    const rank=async ({view,beliefs}:typeof original)=>
      (await chooseAiMoveReport(view,beliefs,{random:()=>0.42,timeBudgetMs:0,experimentalRootPolicy,threatDirected:true})).finalCandidateScores;
    expect(await rank(original)).toEqual(await rank(alternative));
  });

  it('announces an online check without revealing the opposing royal square or private powers', () => {
    const game=state([piece('bk','black','king',0,7,'pawn'),piece('br','black','rook',2,5,'bishop'),
      piece('wk','white','king',5,5,'pawn')],'white');
    const publicView=JSON.parse(JSON.stringify(toPublicState(game)));
    expect(publicView.castling).toEqual({});
    expect(publicView).not.toHaveProperty('ownKingInCheck');
    expect(publicView.pieces.every((item:Piece)=>!Object.hasOwn(item,'power'))).toBe(true);
    const enemyView=toPlayerSessionView(game,'black');
    expect(enemyView.inCheck).toBe(true);
    expect(enemyView.checkSquare).toBeUndefined();
    expect(enemyView.legalMoves).toEqual({});
    expect(toPlayerSessionView(game,'white').checkSquare).toEqual({row:5,col:5});
  });
});

describe('advanced search regressions', () => {
  const exact=(game:GameState)=>Object.assign(createBeliefs(game,game.turn),Object.fromEntries(
    game.pieces.filter(unit=>unit.side!==game.turn).map(unit=>[unit.id,[unit.power]])));
  const seeded=(seed:number)=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
  const sq=(name:string)=>({row:8-Number(name[1]),col:'abcdefgh'.indexOf(name[0])});
  const move=(from:string,to:string)=>({from:sq(from),to:sq(to)});

  it('preserves all promotion branches and underpromotes to avoid stalemate', async () => {
    const game=state([piece('bk','black','king',3,0),piece('bp','black','pawn',6,1,'bishop'),
      piece('wk','white','king',5,0)],'black');
    const promotion=move('b2','b1');
    expect(applyMove(game,{...promotion,promotion:'queen'})?.reason).toBe('Stalemate');
    const report=await chooseAiMoveReport(toPublicState(game,'black'),exact(game),{timeBudgetMs:0,random:seeded(42)});
    const branches=report.finalCandidateScores.filter(({move:m})=>moveKey({...m,promotion:undefined})===moveKey(promotion));
    expect(new Set(branches.map(({move:m})=>m.promotion))).toEqual(new Set(['queen','rook','bishop','knight']));
    expect(report.selectedMove).toEqual({...promotion,promotion:'rook'});
    expect(applyMove(game,report.selectedMove!)?.pieces.find(unit=>unit.id==='bp')?.visual).toBe('bishop');
  });

  it('reconstructs repetition and avoids taking the draw while a rook ahead', async () => {
    let game=state([piece('bk','black','king',2,2),piece('br','black','rook',3,3),
      piece('wk','white','king',7,7)],'white');
    game.castling={white:{kingSide:false,queenSide:false},black:{kingSide:false,queenSide:false}};
    for(const [from,to] of [['h1','h2'],['d5','d4'],['h2','h1'],['d4','d5'],['h1','h2'],['d5','d4'],['h2','h1']]) {
      game=applyMove(game,move(from,to))!;
    }
    const drawing=move('d4','d5'), view=toPublicState(game,'black'), beliefs=exact(game);
    const [world]=sampledWorlds(view,beliefs,1,seeded(22));
    expect(world.halfMoveClock).toBe(7);
    expect(applyMove(world,drawing)?.reason).toBe('Draw by Threefold Repetition');
    expect(applyMove(game,drawing)?.reason).toBe('Draw by Threefold Repetition');
    const report=await chooseAiMoveReport(view,beliefs,{timeBudgetMs:0,random:seeded(22)});
    expect(report.finalCandidateScores.find(candidate=>moveKey(candidate.move)===moveKey(drawing))?.evidence?.draws).toBe(3);
    expect(applyMove(game,report.selectedMove!)?.status).toBe('playing');
  });

  it('calculates different reversible clocks for indistinguishable pawn and rook moves', () => {
    const previous=state([piece('bk','black','king',0,6),piece('br','black','rook',1,5),
      piece('wk','white','king',7,7),piece('wx','white','rook',4,0,'pawn')]);
    const game=applyMove(previous,move('a4','a5'))!;
    const view=toPublicState(game,'black');
    const beliefs={...exact(game),wx:['pawn','rook'] as Power[],
      probabilities:{wx:{pawn:0.5,rook:0.5},wk:{king:1}}};
    const worlds=sampledWorlds(view,beliefs,24,seeded(910));
    expect(new Set(worlds.map(world=>world.halfMoveClock))).toEqual(new Set([0,1]));
    for(const world of worlds) {
      expect(world.positionCounts?.[positionHash(world)]).toBe(1);
      expect(world.halfMoveClock).toBe(world.pieces.find(unit=>unit.id==='wx')?.power==='pawn'?0:1);
    }
  });

  it('reconstructs a 99-ply reversible history from public moves alone', () => {
    let game=state([piece('bk','black','king',0,7),piece('br','black','rook',0,1),
      piece('wk','white','king',7,0),piece('wr','white','rook',7,4)],'black');
    game.castling={white:{kingSide:false,queenSide:false},black:{kingSide:false,queenSide:false}};
    const circuits={black:['b8','c8','d8','d7','d6','d5','c5','b5','b6','b7'],
      white:['e1','f1','g1','g2','g3','f3','e3','e2']};
    for(let ply=0;ply<99;ply++) {
      const circuit=circuits[game.turn], offset=Math.floor(ply/2);
      game=applyMove(game,move(circuit[offset%circuit.length],circuit[(offset+1)%circuit.length]))!;
      expect(game.status).toBe('playing');
    }
    const [world]=sampledWorlds(toPublicState(game,game.turn),exact(game),1,seeded(42));
    expect(world.halfMoveClock).toBe(99);
    const quiet=allLegalMoves(world,world.turn).find(intent=>applyMove(world,intent)?.reason==='Draw by 50-Move Rule');
    expect(quiet).toBeDefined();
    expect(applyMove(game,quiet!)?.reason).toBe('Draw by 50-Move Rule');
  });

  it('ranks a quiet knight fork and advances a pawn that wins the promotion race', async () => {
    const fork=state([piece('bk','black','king',0,7),piece('bn','black','knight',2,2),
      piece('wk','white','king',7,7),piece('wr','white','rook',6,0),piece('wq','white','queen',5,3)],'black');
    const first=await chooseAiMoveReport(toPublicState(fork,'black'),exact(fork),{timeBudgetMs:0,random:seeded(42)});
    expect(first.selectedMove).toEqual(move('c6','b4'));
    const after=applyMove(fork,first.selectedMove!)!;
    expect(after.lastMove?.capturedPieceId).toBeUndefined();
    expect(inCheck(after,'white')).toBe(false);

    const race=state([piece('bk','black','king',0,0),piece('bp','black','pawn',5,1),
      piece('wk','white','king',7,7),piece('wp','white','pawn',2,6)],'black');
    const second=await chooseAiMoveReport(toPublicState(race,'black'),exact(race),{timeBudgetMs:100,random:seeded(42)});
    expect(second.selectedMove).toEqual(move('b3','b2'));
  });

  it('keeps an absolutely pinned attacker out of the ranked intents', async () => {
    const game=state([piece('bk','black','king',0,4),piece('bn','black','knight',2,4),
      piece('wk','white','king',7,7),piece('wr','white','rook',7,4),piece('wq','white','queen',3,2)],'black');
    const report=await chooseAiMoveReport(toPublicState(game,'black'),exact(game),{timeBudgetMs:0,random:seeded(42)});
    expect(report.finalCandidateScores.some(candidate=>moveKey(candidate.move)===moveKey(move('e6','c5')))).toBe(false);
  });

  it('adjudicates a short forced mate before heuristic endgame ordering', async () => {
    const game=state([piece('bk','black','king',5,5),piece('bq','black','queen',6,4),
      piece('wk','white','king',7,6)],'black');
    const report=await chooseAiMoveReport(toPublicState(game,'black'),exact(game),{timeBudgetMs:65,random:seeded(42)});
    expect(report.finalCandidateScores[0]?.evidence?.forcedMatePlies).toBe(1);
    expect(applyMove(game,report.selectedMove!)?.reason).toBe('Checkmate');
  });

  it.each([undefined,'downside','expected'] as const)('labels a resolved 5, 3, 1 ply mating sequence with policy %s', async experimentalRootPolicy => {
    let game=state([piece('bk','black','king',3,3),piece('bq','black','queen',6,4),
      piece('wk','white','king',7,7)],'black');
    const turns=[
      {win:5,intent:move('d5','e4'),reply:move('h1','g1')},
      {win:3,intent:move('e4','f3'),reply:move('g1','h1')},
      {win:1,intent:move('e2','g2')},
    ];
    for(const {win,intent,reply} of turns) {
      const report=await chooseAiMoveReport(toPublicState(game,'black'),exact(game),
        {timeBudgetMs:1800,random:seeded(42),diagnostics:true,experimentalRootPolicy,threatDirected:true,
          experimentalTerminalValidation:experimentalRootPolicy==='expected'?'challenge':undefined});
      expect(report.source).toBe('PROVEN_MATE');
      expect(report.matePlies).toBe(win);
      expect(report.mateNodes).toBeGreaterThan(0);
      expect(report.completedDepth).toBe(0);
      expect(report.nodes).toBe(0);
      expect(report.terminalValidation).toBeUndefined();
      expect(report.finalCandidateScores[0].evidence?.forecast).toBeUndefined();
      expect(report.stages?.mate).toBeGreaterThanOrEqual(0);
      expect(report.finalCandidateScores.find(({move})=>moveKey(move)===moveKey(intent))?.evidence?.forcedMatePlies).toBe(win);
      game=applyMove(game,intent)!;
      if(reply) game=applyMove(game,reply)!;
    }
    expect(game.reason).toBe('Checkmate');
  });

  it('validates a speculative opening from public input and keeps the incumbent on interruption', async () => {
    const game=createGame(seeded(19));
    const pawns:Power[]=['king','bishop','pawn','queen','pawn','bishop','rook','pawn'];
    const back:Power[]=['pawn','rook','pawn','pawn','knight','pawn','pawn','knight'];
    game.pieces=game.pieces.map(unit=>unit.side==='white'?{...unit,
      power:(unit.square.row===6?pawns:back)[unit.square.col]}:unit);
    const hiddenRoyal=game.pieces.find(unit=>unit.side==='black'&&unit.power==='king')!;
    const hiddenPawn=game.pieces.find(unit=>unit.side==='black'&&unit.power==='pawn')!;
    const swapped={...game,pieces:game.pieces.map(unit=>unit===hiddenRoyal?{...unit,power:'pawn' as const}:
      unit===hiddenPawn?{...unit,power:'king' as const}:unit)};
    const input=(position:GameState)=>structuredClone({view:toPublicState(position,'white'),beliefs:createBeliefs(position,'white')});
    expect(input(game)).toEqual(input(swapped));
    const run=async ({view,beliefs}:ReturnType<typeof input>,step:number)=>{
      let now=0;
      const clock=vi.spyOn(performance,'now').mockImplementation(()=>now+=step);
      try {
        return await chooseAiMoveReport(view,beliefs,{timeBudgetMs:100,random:seeded(47),diagnostics:true,
          experimentalRootPolicy:'expected',experimentalTerminalValidation:'challenge',threatDirected:true});
      } finally {clock.mockRestore();}
    };
    // The fractional tick models ample time even with solver deadline polls.
    const original=await run(input(game),0.04);
    const alternate=await run(input(swapped),0.04);
    expect(original.terminalValidation?.status).toBe('complete');
    expect(original.finalCandidateScores).toEqual(alternate.finalCandidateScores);
    const validated=original.finalCandidateScores.flatMap(candidate=>candidate.evidence?.validation?[candidate.evidence.validation]:[]);
    expect(validated.some(evidence=>evidence.stress.some(probe=>probe.outcome==='illegal'))).toBe(true);
    expect(validated.every(evidence=>evidence.representatives.every(probe=>!('purpose' in probe)))).toBe(true);
    const interrupted=await run(input(game),0.3);
    expect(interrupted.terminalValidation?.status).toBe('interrupted');
    expect(interrupted.terminalValidation?.incumbent).toBe(interrupted.terminalValidation?.selected);
    expect(interrupted.finalCandidateScores.every(candidate=>!candidate.evidence?.validation)).toBe(true);
  });

  it('keeps conditional wins, defeats and draws out of the positional mean', () => {
    const outcomes=[{kind:'win'},{kind:'loss'},{kind:'draw'},{kind:'position',centipawns:0}] as const;
    const expected=forecastRoot(outcomes,'expected',true);
    expect(expected).toMatchObject({observations:4,wins:1,losses:1,draws:1,positionalMean:0,expectedPoints:0.5,priority:0.5});
    expect(forecastRoot(outcomes,'downside',true).priority).toBeLessThan(expected.priority);
    expect(forecastRoot([{kind:'win'}],'expected',true).positionalMean).toBeNull();
    expect(forecastRoot([{kind:'win'}],'posterior',true).priority).toBeLessThan(1);
    expect(forecastRoot([{kind:'win'}],'downside',false).priority).toBe(1);
  });

  it('restores the indexed board and matches incremental summaries to cold recomputation', () => {
    let game=createGame(seeded(23));
    for(let iteration=0;iteration<24&&game.status==='playing';iteration++) {
      const before=structuredClone(game);
      const expectedMoves=allLegalMoves(before,before.turn).map(moveKey);
      const moves=allLegalMoves(game,game.turn);
      expect(moves.map(moveKey)).toEqual(expectedMoves);
      expect(allLegalMoves(game,game.turn).map(moveKey)).toEqual(expectedMoves);
      expect(game).toEqual(before);
      if(!moves.length) break;
      game=applyMove(game,moves[(iteration*17)%moves.length])!;
      const cold=structuredClone(game);
      expect(positionHash(game)).toBe(positionHash(cold));
      expect(zobristHash(game)).toBe(zobristHash(cold));
      expect(evaluateChampion(game)).toBeCloseTo(evaluateChampion(cold),8);
    }
  });

  it('matches the standard opening move tree when visual identities equal movement powers', () => {
    const randomized=createGame(seeded(71));
    const game={...randomized,positionCounts:undefined,pieces:randomized.pieces.map(unit=>({...unit,power:unit.visual}))};
    function count(position:GameState,depth:number):number {
      const moves=allLegalMoves(position,position.turn);
      return depth===1?moves.length:moves.reduce((sum,intent)=>sum+count(applyMove(position,intent)!,depth-1),0);
    }
    expect(count(game,1)).toBe(20);
    expect(count(game,2)).toBe(400);
    expect(count(game,3)).toBe(8902);
  });

  it('keeps partial and fallback results explicit at tiny positive budgets', async () => {
    const game=createGame(seeded(8)), view=toPublicState(game,game.turn);
    const report=await chooseAiMoveReport(view,createBeliefs(view,game.turn),
      {timeBudgetMs:2,random:seeded(37),diagnostics:true});
    expect(report.elapsedMs).toBeLessThan(180);
    expect(report.source).toBeDefined();
    expect(report.attemptedDepth).toBeGreaterThanOrEqual(report.completedDepth);
    if(report.selectedMove) expect(applyMove(game,report.selectedMove)).toBeTruthy();
  });

  it('records unscreened worlds as unknown instead of assigning a chess score', async () => {
    const game=state([piece('bk','black','king',0,7),piece('br','black','rook',2,4),
      piece('wk','white','king',7,0),piece('wr','white','rook',5,2)],'black');
    let time=0;
    const clock=vi.spyOn(performance,'now').mockImplementation(()=>++time);
    try {
      const report=await chooseAiMoveReport(toPublicState(game,'black'),exact(game),{timeBudgetMs:9,random:seeded(43)});
      const pending=report.finalCandidateScores.find(candidate=>candidate.worldEvidence?.some(world=>world.status==='not-screened'));
      expect(pending?.average).toBeNull();
      expect(pending?.perWorld).toEqual([]);
      expect(report.timedOut).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });

  it('counts repetition across an uncapturable en passant marker', () => {
    let game=state([piece('bk','black','king',0,7),piece('bp','black','pawn',1,4),
      piece('wk','white','king',7,0),piece('br','black','rook',0,2)],'black');
    game=applyMove(game,move('e7','e5'))!;
    expect(game.enPassant).toBeDefined();
    expect(positionHash(game)).toBe(positionHash({...game,enPassant:undefined}));
    const cycle=[move('a1','a2'),move('h8','h7'),move('a2','a1'),move('h7','h8')];
    for(const intent of [...cycle,...cycle.slice(0,3)]) game=applyMove(game,intent)!;
    const [world]=sampledWorlds(toPublicState(game,'black'),exact(game),1,seeded(1));
    expect(applyMove(world,cycle[3])?.reason).toBe('Draw by Threefold Repetition');
    expect(applyMove(game,cycle[3])?.reason).toBe('Draw by Threefold Repetition');
  });

  it('identifies legal en passant and effective castling rights without incidental move flags', () => {
    const game=state([piece('bk','black','king',0,7),piece('bp','black','pawn',3,4),
      piece('wk','white','king',7,4),piece('wp','white','pawn',3,3),piece('wr','white','rook',7,7)]);
    const ep={target:sq('e6'),captureSquare:sq('e5'),pawnId:'bp'};
    const pinned={...game,pieces:[...game.pieces.map(unit=>unit.id==='wk'?{...unit,square:sq('d1')}:unit),
      piece('br','black','rook',0,3)]};
    expect(positionHash({...pinned,enPassant:ep})).toBe(positionHash(pinned));
    expect(positionHash({...game,enPassant:ep})).not.toBe(positionHash(game));
    const blocked={...game,pieces:[...game.pieces,piece('wn','white','knight',7,6)]};
    const movedKnight={...blocked,pieces:blocked.pieces.map(unit=>unit.id==='wn'?{...unit,hasMoved:true}:unit)};
    expect(positionHash(blocked)).toBe(positionHash(movedKnight));
    expect(zobristHash(blocked)).toBe(zobristHash(movedKnight));
    const movedRook={...blocked,pieces:blocked.pieces.map(unit=>unit.id==='wr'?{...unit,hasMoved:true}:unit)};
    expect(positionHash(movedRook)).not.toBe(positionHash(blocked));
    expect(zobristHash(movedRook)).not.toBe(zobristHash(blocked));
  });

  it('keeps poor play soft but excludes a pawn when the observed back-rank move did not promote', () => {
    const game=state([piece('bk','black','king',0,7),piece('wk','white','king',6,0),
      piece('wr','white','rook',1,4,'pawn'),piece('wb','white','bishop',4,2)]);
    const view=toPublicState(game,'black');
    const start=createBeliefs(view,'black');
    const next=applyMove(game,move('e7','e8'))!;
    const valid=updateBeliefs(start,view,toPublicState(next,'black'));
    expect(valid.wr).toEqual(['rook','queen']);
    expect(valid.probabilities?.wr?.rook).toBeGreaterThan(0);
    expect(valid.probabilities?.wr?.queen).toBeGreaterThan(0);
  });

  it('uses the announced absence of check to rule out an unmoved slider power', () => {
    const game=state([piece('bk','black','king',0,7),piece('wk','white','king',7,0),
      piece('hidden','white','bishop',3,7,'rook'),piece('pawn','white','pawn',6,1)]);
    const previous=toPublicState(game,'black');
    const current=toPublicState(applyMove(game,move('b2','b3'))!,'black');
    expect(current.ownKingInCheck).toBe(false);
    const beliefs=updateBeliefs(createBeliefs(previous,'black'),previous,current);
    expect(beliefs.hidden).toEqual(['pawn','knight','bishop','king']);
    expect(sampledWorlds(current,beliefs,3,seeded(15)).every(world=>!inCheck(world,'black'))).toBe(true);
  });

  it('accepts a slider landing on an en passant square without taking the pawn', () => {
    const game=state([piece('wk','white','king',7,7),piece('bk','black','king',0,7),
      piece('wp','white','pawn',6,3),piece('bb','black','bishop',3,1)]);
    const afterDouble=applyMove(game,move('d2','d4'))!;
    const afterSlider=applyMove(afterDouble,move('b5','d3'))!;
    expect(afterSlider.lastMove?.isEnPassant).toBe(false);
    const previous=toPublicState(afterDouble,'white');
    const beliefs=updateBeliefs(createBeliefs(previous,'white'),previous,toPublicState(afterSlider,'white'));
    expect(beliefs.bb).toEqual(['bishop','queen']);
  });

  it('reuses compatible particles through a promotion and excludes inventory conflicts with known captures', () => {
    const game=createGame(seeded(48));
    const humans=game.pieces.filter(unit=>unit.side==='white');
    const promoted=humans.find(unit=>unit.power==='pawn')!;
    const captured=humans.find(unit=>unit.power==='queen')!;
    const initial=toPublicState(game,'black');
    const beliefs=createBeliefs(initial,'black');
    // This hand-built legacy snapshot omits the historical positions of the
    // promoted and captured pieces. Exercise compatibility with its old format.
    delete beliefs.memory;
    for(const unit of humans) beliefs[unit.id]=[unit.id===promoted.id?'queen':unit.power];
    const ambiguous=humans.find(unit=>unit.power==='bishop')!;
    beliefs[ambiguous.id]=['bishop','knight'];
    const observed={...initial,pieces:initial.pieces.filter(unit=>unit.id!==captured.id).map(unit=>
      unit.id===promoted.id?{...unit,square:sq('a3'),hasMoved:true}:unit),ownKingInCheck:undefined,
      history:[{...move('a7','a8'),pieceId:promoted.id,promotion:'queen' as const},
        {...move('c2','c1'),capturedPieceId:captured.id}]};
    const posterior={particles:[Object.fromEntries(humans.map(unit=>[unit.id,unit.power]))]};
    const worlds=sampledWorlds(observed,beliefs,3,seeded(77),Infinity,posterior);
    expect(worlds).toHaveLength(3);
    expect(worlds[0].pieces.find(unit=>unit.id===promoted.id)?.power).toBe('queen');
    expect(posterior.particles[0][promoted.id]).toBe('queen');
    expect(worlds.every(world=>world.pieces.find(unit=>unit.id===ambiguous.id)?.power==='bishop')).toBe(true);
    const extra=humans.find(unit=>unit.power==='rook')!;
    beliefs[extra.id]=['queen'];
    expect(sampledWorlds(observed,beliefs,3,seeded(77),Infinity,posterior)).toEqual([]);
  });

  it('matches an exhaustive shallow reference for both perspectives and after a narrow TT probe', () => {
    const fixture=state([piece('bk','black','king',0,0),piece('br','black','rook',2,2),
      piece('wk','white','king',7,7),piece('wr','white','rook',4,4)],'black');
    const context=(aiSide:Side)=>({aiSide,deadline:performance.now()+15000,table:new Map(),
      timedOut:false,killers:new Map<number,string[]>(),history:new Map<string,number>()});
    function minimax(game:GameState,depth:number,side:Side,ply=0):number {
      if(game.status==='over') return !game.winner?0:game.winner===side?1000000-ply:ply-1000000;
      if(!depth) return search(game,0,-Infinity,Infinity,context(side),ply,0);
      const scores=allLegalMoves(game,game.turn).map(intent=>minimax(applyMove(game,intent)!,depth-1,side,ply+1));
      return game.turn===side?Math.max(...scores):Math.min(...scores);
    }
    for(const side of ['black','white'] as const) {
      const full=minimax(fixture,2,side);
      const shared=context(side);
      expect(search(fixture,2,full-30,full-20,shared,0,0)).toBeGreaterThanOrEqual(full-20);
      expect(search(fixture,2,-Infinity,Infinity,shared,0,0)).toBeCloseTo(full,7);
      expect(shared.timedOut).toBe(false);
    }
  });

  it('searches quiet alternatives beyond the first eight root candidates', async () => {
    const randomized=createGame(seeded(4));
    const game={...randomized,positionCounts:undefined,pieces:randomized.pieces.map(unit=>({...unit,power:unit.visual}))};
    const view=toPublicState(game,'white'), beliefs=exact(game);
    const screen=await chooseAiMoveReport(view,beliefs,{timeBudgetMs:0,random:seeded(42)});
    const originalLeaders=new Set(screen.finalCandidateScores.slice(0,8).map(candidate=>moveKey(candidate.move)));
    const report=await chooseAiMoveReport(view,beliefs,{timeBudgetMs:1200,random:seeded(42)});
    const discovery=report.finalCandidateScores.find(candidate=>{
      if(!candidate.evidence?.searchedDepth||originalLeaders.has(moveKey(candidate.move))) return false;
      const next=applyMove(game,candidate.move)!;
      return !next.lastMove?.capturedPieceId&&!next.lastMove?.promotion&&!inCheck(next,'black');
    });
    expect(discovery).toBeDefined();
  });

  it('reduces avoidable loss on the fixed safety scenarios and avoids the mating reply', async () => {
    const records=await benchmarkSafety();
    const losses=(mode:'baseline'|'stronger')=>records.reduce((sum,item)=>sum+item[mode].avoidableLoss,0);
    expect(losses('stronger')).toBeLessThan(losses('baseline'));
    expect(records.every(item=>!item.stronger.allowedImmediateMate)).toBe(true);
  });

  it('keeps the actual power in the candidate set across seeded public histories', async () => {
    const {retained,samples,brier,priorBrier}=await benchmarkBeliefs();
    expect(samples).toBeGreaterThan(100);
    expect(retained).toBe(samples);
    expect(brier).toBeLessThan(priorBrier);
  });
});

describe('Schrödinger special rules', () => {
  it('creates exactly one independent randomized power permutation per side', () => {
    const game = createGame();
    for (const side of ['white', 'black'] as Side[]) {
      const counts = game.pieces.filter(item => item.side === side).reduce<Record<Power, number>>((result, item) => {
        result[item.power] = (result[item.power] ?? 0) + 1;
        return result;
      }, {} as Record<Power, number>);
      expect(counts).toEqual({ pawn: 8, knight: 2, bishop: 2, rook: 2, queen: 1, king: 1 });
      expect(game.pieces.filter(item => item.side === side && item.power === 'king')).toHaveLength(1);
    }
    expect(game.pieces.filter(item => item.side === 'white').map(item => item.power)).not.toBe(game.pieces.filter(item => item.side === 'black').map(item => item.power));
  });

  it('keeps power assignments stable through ordinary moves', () => {
    const game = state([
      piece('white-king', 'white', 'king', 7, 4), piece('white-pawn', 'white', 'pawn', 6, 0),
      piece('black-king', 'black', 'king', 0, 4),
    ]);
    const next = applyMove(game, { from: { row: 6, col: 0 }, to: { row: 5, col: 0 } });
    expect(next?.pieces.find(item => item.id === 'white-pawn')?.power).toBe('pawn');
    expect(next?.pieces.find(item => item.id === 'white-king')?.power).toBe('king');
  });

  it('uses PAWN power for direction, double advance, captures, and blocking', () => {
    const game = state([
      piece('white-royal', 'white', 'king', 7, 4), piece('white-pawn', 'white', 'pawn', 6, 3, 'rook'),
      piece('black-royal', 'black', 'king', 0, 4), piece('black-target', 'black', 'knight', 5, 4),
    ]);
    expect(legalMoves(game, game.pieces[1])).toEqual(expect.arrayContaining([{ row: 5, col: 3 }, { row: 4, col: 3 }, { row: 5, col: 4 }]));
    const blocked = { ...game, pieces: [...game.pieces, piece('white-blocker', 'white', 'rook', 5, 3)] };
    expect(legalMoves(blocked, blocked.pieces[1])).not.toContainEqual({ row: 4, col: 3 });
    const fakePawn = { ...game, pieces: game.pieces.map(item => item.id === 'white-pawn' ? { ...item, power: 'rook' as Power } : item) };
    expect(legalMoves(fakePawn, fakePawn.pieces[1])).toContainEqual({ row: 3, col: 3 });
  });
  it('castles kingside using KING and ROOK powers, not visual identity', () => {
    const game = state([
      piece('white-royal', 'white', 'king', 7, 4, 'knight'),
      piece('white-rook', 'white', 'rook', 7, 7, 'bishop'),
      piece('black-royal', 'black', 'king', 0, 4),
    ]);
    const king = game.pieces[0];
    expect(legalMoves(game, king)).toContainEqual({ row: 7, col: 6 });
    const next = applyMove(game, { from: king.square, to: { row: 7, col: 6 } });
    expect(next?.pieces.find(item => item.id === 'white-royal')?.square).toEqual({ row: 7, col: 6 });
    expect(next?.pieces.find(item => item.id === 'white-rook')?.square).toEqual({ row: 7, col: 5 });
  });

  it('rejects castling through an attacked square and when blocked', () => {
    const blocked = state([
      piece('white-royal', 'white', 'king', 7, 4), piece('white-rook', 'white', 'rook', 7, 7),
      piece('white-blocker', 'white', 'bishop', 7, 5), piece('black-royal', 'black', 'king', 0, 4),
    ]);
    expect(legalMoves(blocked, blocked.pieces[0])).not.toContainEqual({ row: 7, col: 6 });
    const attacked = state([
      piece('white-royal', 'white', 'king', 7, 4), piece('white-rook', 'white', 'rook', 7, 7),
      piece('black-royal', 'black', 'king', 0, 4), piece('black-rook', 'black', 'rook', 3, 5),
    ]);
    expect(legalMoves(attacked, attacked.pieces[0])).not.toContainEqual({ row: 7, col: 6 });
  });

  it('supports both sides of castling rights through actual movement', () => {
    const game = state([
      piece('white-royal', 'white', 'king', 7, 4), piece('white-left-rook', 'white', 'rook', 7, 0),
      piece('black-royal', 'black', 'king', 0, 4),
    ]);
    expect(legalMoves(game, game.pieces[0])).toContainEqual({ row: 7, col: 2 });
    const moved = { ...game, pieces: game.pieces.map(item => item.id === 'white-royal' ? { ...item, hasMoved: true } : item) };
    expect(legalMoves(moved, moved.pieces[0])).not.toContainEqual({ row: 7, col: 2 });
  });

  it('supports black queenside castling with power-based identities', () => {
    const game = state([
      piece('black-royal', 'black', 'king', 0, 4, 'queen'), piece('black-rook', 'black', 'rook', 0, 0, 'knight'),
      piece('white-royal', 'white', 'king', 7, 4),
    ], 'black');
    const next = applyMove(game, { from: { row: 0, col: 4 }, to: { row: 0, col: 2 } });
    expect(next?.pieces.find(item => item.id === 'black-royal')?.square).toEqual({ row: 0, col: 2 });
    expect(next?.pieces.find(item => item.id === 'black-rook')?.square).toEqual({ row: 0, col: 3 });
  });

  it('rejects castling into an attack revealed by moving the king', () => {
    const game = state([
      piece('white-royal', 'white', 'king', 7, 4), piece('white-rook', 'white', 'rook', 7, 7),
      piece('black-royal', 'black', 'king', 0, 0), piece('black-rook', 'black', 'rook', 7, 0),
    ]);
    expect(legalMoves(game, game.pieces[0])).not.toContainEqual({ row: 7, col: 6 });
  });

  it('handles immediate en passant and removes the captured PAWN-powered piece', () => {
    const game = state([
      piece('white-king', 'white', 'king', 7, 4), piece('white-pawn', 'white', 'pawn', 3, 4, 'queen'),
      piece('black-king', 'black', 'king', 0, 4), piece('black-pawn', 'black', 'pawn', 1, 3),
    ], 'black');
    const afterDouble = applyMove(game, { from: { row: 1, col: 3 }, to: { row: 3, col: 3 } });
    expect(afterDouble?.enPassant?.target).toEqual({ row: 2, col: 3 });
    const afterCapture = applyMove(afterDouble!, { from: { row: 3, col: 4 }, to: { row: 2, col: 3 } });
    expect(afterCapture?.pieces.some(item => item.id === 'black-pawn')).toBe(false);
    expect(afterCapture?.pieces.find(item => item.id === 'white-pawn')?.square).toEqual({ row: 2, col: 3 });
  });

  it('supports black en passant with a non-pawn visual identity', () => {
    const game = state([
      piece('white-king', 'white', 'king', 7, 4), piece('white-pawn', 'white', 'pawn', 6, 3, 'rook'),
      piece('black-king', 'black', 'king', 0, 4), piece('black-pawn', 'black', 'pawn', 3, 4, 'bishop'),
    ], 'white');
    const afterDouble = applyMove(game, { from: { row: 6, col: 3 }, to: { row: 4, col: 3 } })!;
    expect(legalMoves(afterDouble, afterDouble.pieces.find(item => item.id === 'black-pawn')!)).toContainEqual({ row: 4, col: 3 });
    const afterCapture = applyMove(afterDouble, { from: { row: 3, col: 4 }, to: { row: 4, col: 3 } });
    expect(afterCapture?.pieces.find(item => item.id === 'white-pawn')).toBeUndefined();
  });

  it('rejects en passant for a visually-pawn piece without PAWN power', () => {
    const game = state([
      piece('white-king', 'white', 'king', 7, 0), piece('white-pawn', 'white', 'pawn', 6, 3),
      piece('black-king', 'black', 'king', 0, 4), piece('black-fake-pawn', 'black', 'rook', 3, 4, 'pawn'),
    ], 'white');
    const afterDouble = applyMove(game, { from: { row: 6, col: 3 }, to: { row: 4, col: 3 } })!;
    expect(legalMoves(afterDouble, afterDouble.pieces.find(item => item.id === 'black-fake-pawn')!)).not.toContainEqual({ row: 4, col: 3 });
  });

  it('expires en passant after one intervening move', () => {
    const game = state([
      piece('white-king', 'white', 'king', 7, 4), piece('white-pawn', 'white', 'pawn', 3, 4),
      piece('black-king', 'black', 'king', 0, 4), piece('black-pawn', 'black', 'pawn', 1, 3),
    ], 'black');
    const afterDouble = applyMove(game, { from: { row: 1, col: 3 }, to: { row: 3, col: 3 } })!;
    const quiet = applyMove(afterDouble, { from: { row: 7, col: 4 }, to: { row: 6, col: 4 } })!;
    expect(quiet.enPassant).toBeUndefined();
    expect(legalMoves(quiet, quiet.pieces.find(item => item.id === 'white-pawn')!)).not.toContainEqual({ row: 2, col: 3 });
  });

  it('promotes a PAWN-powered non-pawn visual while preserving its visual identity', () => {
    const game = state([
      piece('white-promoter', 'white', 'pawn', 1, 0, 'knight'), piece('white-king', 'white', 'king', 7, 4),
      piece('black-king', 'black', 'king', 0, 4),
    ]);
    const next = applyMove(game, { from: { row: 1, col: 0 }, to: { row: 0, col: 0 }, promotion: 'rook' });
    const promoted = next?.pieces.find(item => item.id === 'white-promoter');
    expect(promoted?.power).toBe('rook');
    expect(promoted?.visual).toBe('knight');
  });

  it('allows only Queen, Rook, Bishop, and Knight promotion powers', () => {
    for (const promotion of ['queen', 'rook', 'bishop', 'knight'] as Power[]) {
      const game = state([
        piece('white-promoter', 'white', 'pawn', 1, 0, 'bishop'), piece('white-king', 'white', 'king', 7, 4),
        piece('black-king', 'black', 'king', 0, 4),
      ]);
      expect(applyMove(game, { from: { row: 1, col: 0 }, to: { row: 0, col: 0 }, promotion })?.pieces.find(item => item.id === 'white-promoter')?.power).toBe(promotion);
    }
    const game = state([
      piece('white-promoter', 'white', 'pawn', 1, 0), piece('white-king', 'white', 'king', 7, 4),
      piece('black-king', 'black', 'king', 0, 4),
    ]);
    expect(applyMove(game, { from: { row: 1, col: 0 }, to: { row: 0, col: 0 }, promotion: 'king' })).toBeNull();
  });

  it('does not promote a visually-pawn piece whose power is not PAWN', () => {
    const game = state([
      piece('white-fake-pawn', 'white', 'rook', 1, 0, 'pawn'), piece('white-king', 'white', 'king', 7, 4),
      piece('black-king', 'black', 'king', 0, 4),
    ]);
    const next = applyMove(game, { from: { row: 1, col: 0 }, to: { row: 0, col: 0 }, promotion: 'queen' });
    expect(next?.pieces.find(item => item.id === 'white-fake-pawn')?.power).toBe('rook');
    expect(next?.pieces.find(item => item.id === 'white-fake-pawn')?.visual).toBe('pawn');
  });

  it('uses the KING-powered piece for royal status, check, and self-check', () => {
    const game = state([
      piece('white-royal', 'white', 'king', 7, 4, 'bishop'), piece('white-visual-king', 'white', 'rook', 6, 2, 'king'),
      piece('black-royal', 'black', 'king', 0, 0), piece('black-rook', 'black', 'rook', 3, 4),
    ]);
    expect(royal(game, 'white')?.id).toBe('white-royal');
    expect(inCheck(game, 'white')).toBe(true);
    expect(allLegalMoves(game, 'white').some(move => move.from.row === 7 && move.from.col === 4)).toBe(true);
  });

  it('distinguishes checkmate from stalemate using the KING-powered piece', () => {
    const checkmate = state([
      piece('white-royal', 'white', 'king', 7, 7), piece('black-royal', 'black', 'king', 5, 5), piece('black-queen', 'black', 'queen', 6, 6),
    ]);
    expect(inCheck(checkmate, 'white')).toBe(true);
    expect(allLegalMoves(checkmate, 'white')).toEqual([]);
    const stalemate = state([
      piece('white-royal', 'white', 'king', 7, 7), piece('black-royal', 'black', 'king', 6, 5), piece('black-queen', 'black', 'queen', 5, 6),
    ]);
    expect(inCheck(stalemate, 'white')).toBe(false);
    expect(allLegalMoves(stalemate, 'white')).toHaveLength(0);
  });

  it('scores stalemate as a neutral draw instead of rewarding self-stalemate', () => {
    const stalemate = { ...state([
      piece('black-royal', 'black', 'king', 6, 5), piece('black-queen', 'black', 'queen', 5, 6),
      piece('white-royal', 'white', 'king', 7, 7),
    ], 'white'), status: 'over' as const, reason: 'Stalemate' };
    const active = state([
      piece('black-royal', 'black', 'king', 0, 0), piece('black-queen', 'black', 'queen', 3, 3),
      piece('white-royal', 'white', 'king', 7, 7),
    ], 'black');
    expect(allLegalMoves(stalemate, 'white')).toEqual([]);
    expect(evaluateChampion(stalemate, 'black')).toBe(0);
    expect(evaluateChampion(active, 'black')).toBeGreaterThan(evaluateChampion(stalemate, 'black'));
  });

  it('selects a terminal mating capture over material-only alternatives', () => {
    const game = state([
      piece('black-royal', 'black', 'king', 0, 7), piece('black-queen', 'black', 'queen', 3, 3),
      piece('white-royal', 'white', 'king', 7, 7), piece('white-rook', 'white', 'rook', 6, 0),
    ], 'black');
    const best = allLegalMoves(game, 'black').find(move => move.from.row === 3 && move.from.col === 3 && move.to.row === 7 && move.to.col === 7);
    expect(best).toBeDefined();
    expect(search({ ...game, pieces: game.pieces }, 1)).toBeGreaterThan(500000);
  });

  it('keeps terminal scores decisive in evaluation and quiescence', () => {
    const won = { ...state([piece('black-king', 'black', 'king', 0, 0), piece('white-king', 'white', 'king', 7, 7)]), status: 'over' as const, winner: 'black' as Side, reason: 'King captured' };
    const lost = { ...won, winner: 'white' as Side };
    const draw = { ...won, winner: undefined, reason: 'Stalemate' };
    expect(evaluateChampion(won, 'black')).toBe(1000000);
    expect(search(won, 0)).toBe(1000000);
    expect(evaluateChampion(lost, 'black')).toBe(-1000000);
    expect(search(lost, 0)).toBe(-1000000);
    expect(evaluateChampion(draw, 'black')).toBe(0);
    expect(search(draw, 0)).toBe(0);
  });

  it('normalizes ply-dependent mate scores in the transposition table', () => {
    const game = state([
      piece('black-royal', 'black', 'king', 0, 7), piece('black-queen', 'black', 'queen', 3, 3),
      piece('white-royal', 'white', 'king', 7, 7), piece('white-rook', 'white', 'rook', 6, 0),
    ], 'black');
    const context = { deadline: performance.now() + 10000, table: new Map(), timedOut: false, aiSide: 'black' as Side, killers: new Map<number, string[]>(), history: new Map<string, number>() };
    const rootScore = search(game, 1, -Infinity, Infinity, context, 0);
    const deeperScore = search(game, 1, -Infinity, Infinity, context, 4);
    expect(rootScore).toBeGreaterThan(500000);
    expect(deeperScore).toBe(rootScore - 4);
  });

  it('penalizes a valuable undefended piece the enemy king can legally take', () => {
    const exposed = state([
      piece('black-royal', 'black', 'king', 0, 0), piece('black-queen', 'black', 'queen', 6, 6),
      piece('white-royal', 'white', 'king', 7, 7),
    ], 'white');
    const safe = { ...exposed, pieces: exposed.pieces.map(item => item.id === 'black-queen' ? { ...item, square: { row: 4, col: 4 } } : item) };
    expect(evaluateChampion(safe, 'black')).toBeGreaterThan(evaluateChampion(exposed, 'black'));
  });

  it('quiescence sees a hanging high-value piece beyond the nominal leaf', () => {
    const game = state([
      piece('black-king', 'black', 'king', 0, 0), piece('black-rook', 'black', 'rook', 3, 3),
      piece('white-king', 'white', 'king', 7, 7), piece('white-queen', 'white', 'queen', 3, 5),
    ], 'black');
    expect(search(game, 0)).toBeGreaterThan(evaluateChampion(game));
  });

  it('adds a mop-up gradient when materially ahead', () => {
    const cornered = state([
      piece('black-king', 'black', 'king', 7, 7), piece('black-queen', 'black', 'queen', 4, 4),
      piece('white-king', 'white', 'king', 0, 0),
    ], 'black');
    const centralized = { ...cornered, pieces: cornered.pieces.map(item => item.id === 'white-king' ? { ...item, square: { row: 3, col: 3 } } : item) };
    expect(evaluateChampion(cornered)).toBeGreaterThan(evaluateChampion(centralized));
  });

  it('uses stable internal hashing for equivalent search positions', () => {
    const first = state([piece('white-king', 'white', 'king', 7, 4), piece('black-king', 'black', 'king', 0, 4)]);
    const equivalent = state([piece('black-king', 'black', 'king', 0, 4), piece('white-king', 'white', 'king', 7, 4)]);
    expect(zobristHash(first)).toBe(zobristHash(equivalent));
    expect(zobristHash(first)).not.toBe(zobristHash({ ...first, pieces: first.pieces.map(item => item.id === 'white-king' ? { ...item, square: { row: 6, col: 4 } } : item) }));
  });

  it('benchmarks a king-and-rook endgame inside the configured search budget', async () => {
    const game = state([
      piece('black-royal', 'black', 'king', 2, 2), piece('black-rook', 'black', 'rook', 3, 3),
      piece('white-royal', 'white', 'king', 7, 7),
    ], 'black');
    const publicState = toPublicState(game, 'black');
    const beliefs = createBeliefs(game, 'black');
    const started = performance.now();
    const move = await chooseAiMove(publicState, beliefs);
    const elapsed = performance.now() - started;
    console.info(`AI endgame benchmark: ${elapsed.toFixed(1)}ms, move=${move ? 'found' : 'none'}`);
    expect(move).toBeTruthy();
    expect(elapsed).toBeLessThan(2200);
  }, 3000);

  it('evaluates by movement power rather than visual identity', () => {
    const visualA = state([
      piece('black-king', 'black', 'king', 0, 0), piece('black-rook', 'black', 'rook', 3, 3, 'pawn'),
      piece('white-king', 'white', 'king', 7, 7),
    ], 'black');
    const visualB = { ...visualA, pieces: visualA.pieces.map(item => item.id === 'black-rook' ? { ...item, visual: 'queen' as Power } : item) };
    expect(evaluateChampion(visualA)).toBe(evaluateChampion(visualB));
  });
});

describe('AI development telemetry benchmarks', () => {
  const seeded = (seed:number): (() => number) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
  const benchmarkState = (pieces:Piece[]):GameState => state(pieces, 'black');
  const run = async (name:string, game:GameState, candidates:Record<string,Power[]>) => {
    const publicState = toPublicState(game, 'black');
    const beliefs = { ...createBeliefs(game, 'black'), ...candidates };
    const report = await chooseAiMoveReport(publicState, beliefs, { random: seeded(42), timeBudgetMs: 180 });
    const deterministicA = sampledWorlds(publicState, beliefs, 3, seeded(42));
    const deterministicB = sampledWorlds(publicState, beliefs, 3, seeded(42));
    expect(deterministicA.map(world => world.pieces.map(piece => `${piece.id}:${piece.power}`).join('|')))
      .toEqual(deterministicB.map(world => world.pieces.map(piece => `${piece.id}:${piece.power}`).join('|')));
    for (const world of deterministicA) {
      expect(world.pieces.filter(piece => piece.side === 'white' && piece.power === 'king')).toHaveLength(1);
      expect(world.pieces.filter(piece => piece.side === 'black' && piece.power === 'king')).toHaveLength(1);
      if (report.selectedMove) expect(applyMove(world, report.selectedMove)).not.toBeNull();
    }
    expect(report.sampledWorlds).toBe(3);
    expect(report.nodes).toBeGreaterThanOrEqual(0);
    console.info(JSON.stringify({ scenario:name, selectedMove:report.selectedMove, elapsedMs:report.elapsedMs.toFixed(1), completedDepth:report.completedDepth, nodes:report.nodes, ttHits:report.ttHits, ttStores:report.ttStores, quiescenceNodes:report.quiescenceNodes, sampledWorlds:report.sampledWorlds, rootCandidates:report.rootCandidates, perWorldRootScores:report.perWorldRootScores, timedOut:report.timedOut }));
  };

  it('runs deterministic A-G hidden-information probes with telemetry', async () => {
    const exact = { 'w-k':['king'] as Power[], 'w-q':['queen'] as Power[] };
    await run('A infiltrator', benchmarkState([piece('b-k','black','king',0,4),piece('b-r','black','rook',4,4),piece('w-k','white','king',7,7),piece('w-q','white','queen',5,4)]), exact);
    await run('B undefended infiltrator', benchmarkState([piece('b-k','black','king',0,4),piece('b-r','black','rook',4,4),piece('w-k','white','king',7,7),piece('w-q','white','queen',5,4)]), exact);
    await run('C multiple-target threat', benchmarkState([piece('b-k','black','king',0,4),piece('b-r','black','rook',6,0),piece('b-b','black','bishop',6,2),piece('b-n','black','knight',5,1),piece('w-k','white','king',0,7),piece('w-q','white','queen',4,4)]), exact);
    await run('D AI royal endgame', benchmarkState([piece('b-k','black','king',2,2),piece('b-r','black','rook',3,3),piece('w-k','white','king',7,7)]), { 'w-k':['king'] });
    await run('E opponent royal endgame', benchmarkState([piece('b-k','black','king',0,0),piece('b-r','black','rook',3,3),piece('w-k','white','king',7,7)]), { 'w-k':['king'] });
    await run('F quiet check evasion', benchmarkState([piece('b-k','black','king',4,4),piece('b-p','black','pawn',4,3),piece('w-k','white','king',0,7),piece('w-r','white','rook',4,0)]), { 'w-k':['king'], 'w-r':['rook'] });
    await run('G hidden-world uncertainty', benchmarkState([piece('b-k','black','king',0,4),piece('b-r','black','rook',3,3),piece('w-k','white','king',7,7),piece('w-x','white','queen',4,4)]), { 'w-k':['king'], 'w-x':['queen','rook','bishop','knight'] });
  }, 10000);
});
