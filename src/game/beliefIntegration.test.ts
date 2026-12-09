import {expect, it} from 'vitest';
import {applyMove, createBeliefs, createGame, inspectPublicThreats, sampledWorlds, toPublicState, updateBeliefs, type GameState, type Power, type Side} from './engine';
import {inspectMemory} from '../ai/beliefMemory';
import {powerBit} from '../ai/jointBelief';

const square=(s:string)=>({col:'abcdefgh'.indexOf(s[0]),row:8-Number(s[1])});
function standard():GameState {
  const state=createGame(()=>.3);
  const pieces=state.pieces.map(piece=>({...piece,power:piece.visual}));
  return {...state,pieces,initialPieces:pieces,positionCounts:undefined,checkHistory:[false]};
}
function play(state:GameState, from:string,to:string) {
  const next=applyMove(state,{from:square(from),to:square(to)});
  if(!next) throw new Error(`Illegal fixture move ${from}-${to}`);
  return next;
}

it('retains a complete private transcript and rebuilds identical constraints from a serialized public history', () => {
  let game=standard();
  const side:Side='black';
  let view=toPublicState(game,side);
  let beliefs=createBeliefs(view,side);
  for(const [from,to] of [['e2','e4'],['d7','d5'],['e4','d5'],['g8','f6'],['f1','b5']]) {
    game=play(game,from,to);
    const current=toPublicState(game,side);
    beliefs=updateBeliefs(beliefs,view,current);
    expect(updateBeliefs(beliefs,view,current)).toBe(beliefs);
    view=current;
  }
  expect(view.ownKingInCheck).toBe(true);
  expect(view.ownCheckHistory?.filter(flag=>flag===true)).toHaveLength(1);
  expect(beliefs['white-pawn-4']).toEqual(['pawn']);
  expect(beliefs.memory?.pieces['white-pawn-4'].moves).toEqual([1,3]);
  expect(beliefs.memory?.evidence.some(evidence=>evidence.ply===5&&evidence.check===true)).toBe(true);
  expect(beliefs.memory?.evidence.some(evidence=>evidence.ply===4&&evidence.reason==='Own legal move leaves royal safe')).toBe(true);
  const saved=JSON.parse(JSON.stringify(view)) as typeof view;
  const recovered=createBeliefs(saved,side);
  expect(recovered.memory?.pieces).toEqual(beliefs.memory?.pieces);
  expect(recovered.probabilities).toEqual(beliefs.probabilities);
  expect(beliefs.memory?.pieces['black-pawn-4']).toBeUndefined();
  expect(view.roster?.every(piece=>!('power' in piece))).toBe(true);
  expect(view.pieces.filter(piece=>piece.side==='white').every(piece=>!('power' in piece))).toBe(true);
  expect(Object.keys(view.ownOriginalPowers??{}).every(id=>id.startsWith('black-'))).toBe(true);
  expect(sampledWorlds(saved,recovered,3,()=>.6)).toHaveLength(3);
});

it('reconstructs a contradictory in-memory deduction from retained public evidence', () => {
  const initial=standard();
  const before=toPublicState(initial,'black');
  const beliefs=createBeliefs(before,'black');
  beliefs.memory!.pieces['white-pawn-4'].mask=powerBit('knight');
  const after=toPublicState(play(initial,'e2','e4'),'black');
  const recovered=updateBeliefs(beliefs,before,after);
  expect(recovered.memory?.recovery).toContain('reconstructed');
  expect(recovered['white-pawn-4']).toEqual(['pawn']);
  expect(inspectMemory(recovered.memory!).pieces['white-pawn-4'].original[0]).toBe(1);
});

it('keeps captured pieces, recognizes en passant, and records castling participants by movement power', () => {
  let game=standard();
  let white=createBeliefs(toPublicState(game,'white'),'white');
  for(const [from,to] of [['e2','e4'],['a7','a6'],['e4','e5'],['d7','d5'],['e5','d6']]) {
    const next=play(game,from,to);
    white=updateBeliefs(white,toPublicState(game,'white'),toPublicState(next,'white'));
    game=next;
  }
  expect(game.lastMove?.isEnPassant).toBe(true);
  const captured=white.memory!.pieces['black-pawn-3'];
  expect(captured.square).toBeUndefined();
  expect(captured.capturedAt).toBe(5);
  expect(white.probabilities?.['black-pawn-3'].pawn).toBe(1);
  expect(Object.keys(white.memory!.pieces)).toHaveLength(16);

  game=standard();
  let black=createBeliefs(toPublicState(game,'black'),'black');
  for(const [from,to] of [['g1','f3'],['a7','a6'],['e2','e4'],['a6','a5'],['f1','e2'],['b7','b6'],['e1','g1']]) {
    const next=play(game,from,to);
    black=updateBeliefs(black,toPublicState(game,'black'),toPublicState(next,'black'));
    game=next;
  }
  expect(game.lastMove?.isCastling).toBe(true);
  expect(black['white-king-4']).toEqual(['king']);
  expect(black['white-rook-7']).toEqual(['rook']);
  expect(black.memory?.pieces['white-rook-7'].moves).toContain(7);
});

it('intersects a piece’s straight and diagonal observations without using its glyph', () => {
  let game=standard();
  const pieces=game.pieces.map(piece=>piece.id==='white-queen-3'?{...piece,visual:'pawn' as const}:piece);
  game={...game,pieces,initialPieces:pieces};
  let view=toPublicState(game,'black');
  let beliefs=createBeliefs(view,'black');
  for(const [from,to] of [['d2','d4'],['a7','a6'],['d1','d3'],['a6','a5'],['d3','b5']]) {
    game=play(game,from,to);
    const current=toPublicState(game,'black');
    beliefs=updateBeliefs(beliefs,view,current);
    if (game.history.length===3) expect(beliefs['white-queen-3']).toEqual(['rook','queen']);
    view=current;
  }
  expect(beliefs['white-queen-3']).toEqual(['queen']);
  expect(beliefs.memory?.pieces['white-queen-3'].visual).toBe('pawn');
  expect(beliefs.probabilities?.['white-pawn-0'].queen).toBe(0);
});

it('finds the possible rook attack from Game 14 even when representative worlds miss it', () => {
  const layout: Record<Side, Power[]> = {
    black:['knight','queen','rook','pawn','bishop','pawn','king','pawn','pawn','pawn','pawn','bishop','pawn','pawn','knight','rook'],
    white:['rook','pawn','pawn','pawn','knight','pawn','bishop','king','bishop','pawn','rook','pawn','pawn','knight','pawn','queen'],
  };
  let game=standard();
  const pieces=game.pieces.map(piece=>({...piece,power:layout[piece.side][piece.square.col + (piece.visual==='pawn'?8:0)]}));
  game={...game,pieces,initialPieces:pieces};
  let view=toPublicState(game,'white');
  let beliefs=createBeliefs(view,'white');
  for(const [from,to] of [['a2','f7'],['e8','f7'],['e1','d3'],['d7','f5'],['f2','h3'],['f5','h3']]) {
    game=play(game,from,to);
    const current=toPublicState(game,'white');
    beliefs=updateBeliefs(beliefs,view,current);
    view=current;
  }
  const noRookSample=[.1,.25,.5,.75,.9].some(draw=>{
    const worlds=sampledWorlds(view,beliefs,3,()=>draw);
    return worlds.length===3&&worlds.every(world=>world.pieces.find(piece=>piece.id==='black-pawn-7')?.power!=='rook');
  });
  expect(noRookSample).toBe(true);
  const threats=inspectPublicThreats(view,beliefs,{from:square('h2'),to:square('h3')});
  const rook=threats.find(attack=>attack.id==='black-pawn-7'&&attack.power==='rook'&&attack.target==='white-pawn-7');
  expect(rook?.marginal).toBeGreaterThan(.1);
  expect(play(play(game,'h2','h3'),'h7','h3').lastMove?.capturedPieceId).toBe('white-pawn-7');
});
