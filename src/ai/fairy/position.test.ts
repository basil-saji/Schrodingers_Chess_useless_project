import {describe, expect, it} from 'vitest';
import {applyMove, createGame, type GameState, type Piece, type Power, type Side} from '../../game/engine';
import {adaptWorld,fromUci,toUci} from './position';
import {parseInfo} from './uci';

function fixture(pieces:Piece[],turn:Side='white'):GameState {
  return {...createGame(()=>.45),pieces,initialPieces:undefined,turn,positionCounts:undefined,checkHistory:undefined};
}
function piece(side:Side,power:Power,at:string,hasMoved=false):Piece {
  const square=fromUci(at+at)!.from;
  return {id:side+at,side,visual:power==='king'?'pawn':'king',power,square,initialSquare:square,hasMoved};
}
const play=(state:GameState,uci:string)=>applyMove(state,fromUci(uci)!)!;
const analyze=(state:GameState)=>{
  const result=adaptWorld(state);
  if('reason' in result) throw Error(result.reason);
  return result;
};
describe('Fairy-Stockfish referee adapter',()=>{
  it('uses movement powers, canonical castling and authoritative transitions',()=>{
    const world=fixture([piece('white','king','e1'),piece('white','rook','h1'),
      piece('black','king','e8'),piece('black','rook','a8')]);
    const position=analyze(world);
    expect(position.fen).toBe('r3k3/8/8/8/8/8/8/4K2R w Kq - 0 1 dp=0');
    expect(position.legal.has('e1g1')).toBe(true);
    const next=applyMove(world,position.legal.get('e1g1')!)!;
    expect(next.lastMove?.isCastling).toBe(true);
    expect(analyze(next).fen).toContain('/5RK1 b q ');
  });

  it('converts en passant and all promotion moves',()=>{
    const ep=play(fixture([piece('white','king','e1'),piece('white','pawn','e5',true),
      piece('black','king','e8'),piece('black','pawn','d7')],'black'),'d7d5');
    const position=analyze(ep);
    expect(position.fen).toContain(' w - d6 ');
    expect(applyMove(ep,position.legal.get('e5d6')!)?.lastMove?.isEnPassant).toBe(true);
    const promote=fixture([piece('white','king','h1'),piece('white','pawn','a7',true),
      piece('black','king','h8'),piece('black','rook','b8')]);
    const roots=analyze(promote).legal;
    expect([...roots.keys()].filter(move=>move.startsWith('a7b8')).sort()).toEqual(['a7b8b','a7b8n','a7b8q','a7b8r']);
    expect(applyMove(promote,roots.get('a7b8n')!)?.lastMove?.promotion).toBe('knight');
    expect(fromUci('a7b8k')).toBeUndefined();
    const declined=play(play(fixture([piece('white','king','h1'),piece('white','pawn','e5',true),
      piece('black','king','h8'),piece('black','pawn','d7')],'black'),'d7d5'),'h1h2');
    expect(analyze(declined).command).toMatch(/ w - d6 0 2 dp=0 moves h1h2$/);
  });

  it('replays reversible history and honors referee terminal results',()=>{
    let state=fixture([piece('white','king','a1'),piece('white','rook','d2'),
      piece('black','king','h8'),piece('black','rook','e7')]);
    for(const move of ['a1b1','h8g8','b1a1','g8h8','a1b1','h8g8','b1a1']) state=play(state,move);
    expect(analyze(state).command).toContain('moves a1b1 h8g8 b1a1 g8h8 a1b1 h8g8 b1a1');
    const draw=play(state,'g8h8');
    expect(draw.reason).toBe('Draw by Threefold Repetition');
    expect(adaptWorld(draw)).toEqual({reason:'The referee has ended this position',terminal:true});
  });

  it('encodes back-rank pawns, spent double advances and royal captures',()=>{
    const kings=[piece('white','king','a1'),piece('black','king','h8')];
    expect(analyze(fixture([...kings,piece('white','pawn','b1')])).legal.has('b1b2')).toBe(true);
    const moved=fixture([...kings,piece('white','pawn','b2',true)]);
    expect(applyMove(moved,fromUci('b2b4')!)).toBeNull();
    expect(analyze(moved).fen).toMatch(/ dp=0$/);
    expect(analyze(fixture([...kings,piece('white','pawn','b2')])).fen).toMatch(/ dp=200$/);
    const capture=fixture([...kings,piece('white','rook','h2')]);
    expect(play(capture,'h2h8').reason).toBe('King captured');
    expect(analyze(capture).legal.has('h2h8')).toBe(true);
  });

  it('classifies a hypothetical captured royal as terminal for a game in progress',()=>{
    const capturedRoyal=fixture([piece('white','king','a1'),piece('black','rook','h8')]);
    expect(adaptWorld(capturedRoyal)).toEqual({reason:'A hypothetical royal was already captured',terminal:true});
  });
});

it('keeps mate and centipawn UCI scores separate and rejects bounds',()=>{
  expect(parseInfo('info depth 8 multipv 2 score mate -3 nodes 1400 pv h2h1q a1a2')).toMatchObject({
    index:2,line:{score:{kind:'mate',value:-3},depth:8,nodes:1400,pv:['h2h1q','a1a2']},
  });
  expect(parseInfo('info depth 2 score cp 10 upperbound pv a2a4')).toBeUndefined();
  expect(toUci(fromUci('e1g1')!)).toBe('e1g1');
});
