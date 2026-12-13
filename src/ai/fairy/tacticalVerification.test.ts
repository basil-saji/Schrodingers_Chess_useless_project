import {expect,it} from 'vitest';
import {applyMove,createBeliefs,createGame,toPublicState,updateBeliefs,type GameState,type Power,type Side} from '../../game/engine';
import {fromUci} from './position';
import fixtures from './tactical-fixtures.json';
import {assessMate,verifyTacticalCandidate} from './tacticalVerification';
import type {UciLine} from './uci';

function replay(index:number,ply:number) {
  const fixture=fixtures[index];
  const observer=fixture.observer as Side;
  const init=createGame(()=>.25);
  const powers:Record<string,string>=fixture.powers;
  const pieces=init.pieces.map(piece=>({...piece,power:powers['abcdefgh'[piece.square.col]+(8-piece.square.row)] as Power}));
  let game:GameState={...init,pieces,initialPieces:pieces,positionCounts:undefined};
  let view=toPublicState(game,observer),beliefs=createBeliefs(view,observer);
  for(const uci of fixture.moves.slice(0,ply-1)) {
    const next=applyMove(game,fromUci(uci)!);
    if(!next) throw new Error(`Invalid recorded move ${uci}`);
    const after=toPublicState(next,observer);
    beliefs=updateBeliefs(beliefs,view,after);
    game=next;
    view=after;
  }
  return {fixture,game,view,beliefs};
}

const seeded=(seed:number)=>()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
function recorded(index:number,ply:number) {
  const replayed=replay(index,ply);
  const {fixture,game}=replayed;
  const trace=fixture.traces[String(ply) as keyof typeof fixture.traces]!;
  const move=fromUci(trace.selected)!;
  const worlds=trace.worlds.map(mapping=>{
    const powers:Record<string,string>=mapping;
    return {...game,pieces:game.pieces.map(piece=>({...piece,power:(powers[piece.id]??piece.power) as Power}))};
  });
  const signatures=worlds.map(world=>world.pieces.map(piece=>piece.power).join('/'));
  const distinct=[...new Set(signatures)];
  const trials=trace.lines.map((line,i)=>({state:worlds[signatures.indexOf(distinct[i])],
    weight:signatures.filter(signature=>signature===distinct[i]).length/worlds.length,
    line:{...line,depth:10,nodes:1,score:line.score as UciLine['score']}}));
  return {...replayed,worlds,move,candidate:{move,trials,spread:0}};
}

it('reconstructs the exact three sampled mate-in-one outcomes and the actual legal knight reply',()=>{
  const {game,view,beliefs,move,worlds}=recorded(0,46);
  expect(worlds.map(world=>applyMove(world,move)?.reason)).toEqual(['Checkmate','Checkmate','Checkmate']);
  const actual=applyMove(game,move)!;
  expect(actual.status).toBe('playing');
  expect(applyMove(actual,fromUci('a1c2')!)?.lastMove?.capturedPieceId).toBe('black-rook-7');
  expect(view.pieces.find(piece=>piece.id==='white-rook-0')?.power).toBeUndefined();
  expect(beliefs.probabilities?.['white-rook-0']?.knight).toBeCloseTo(1/6);
});

it('finds the missing jointly consistent knight recapture and downgrades sampled mate consensus',()=>{
  const {view,beliefs,worlds,candidate}=recorded(0,46);
  expect(assessMate(view,beliefs,candidate)).toBe('sampled consensus');
  const result=verifyTacticalCandidate(view,beliefs,candidate,worlds,performance.now()+1000,seeded(12));
  expect(result.mate).toBe('mate-in-one counterexample');
  expect(result.witnesses).toContainEqual(expect.objectContaining({source:'directed',attacker:'white-rook-0',
    power:'knight',reply:'a1c2',loss:580,mateInOneRefuted:true}));
  expect(result.adjustment).toBeGreaterThan(.1);
  expect(result.adjustment).toBeLessThan(.3);
});

it.each([43,45,47])('checks move %i of the second export without claiming a longer mate is refuted',ply=>{
  const {view,beliefs,worlds,candidate,game,move}=recorded(1,ply);
  expect(applyMove(game,move)).not.toBeNull();
  const result=verifyTacticalCandidate(view,beliefs,candidate,worlds,performance.now()+1000,seeded(12));
  expect(result.sampledMateMass).toBeCloseTo(1);
  if(ply!==47) expect(result.mate).toBe('sampled consensus');
  if(ply===43) expect(result.witnesses).toContainEqual(expect.objectContaining({
    source:'directed',attacker:'black-pawn-6',power:'rook',reply:'g7g6',mateInOneRefuted:false,
  }));
  expect(result.adjustment).toBeLessThan(.3);
});

it('replays the second export through the recorded checkmate',()=>{
  const {game}=replay(1,54);
  expect(game).toMatchObject({status:'over',winner:'white',reason:'Checkmate'});
});

it('labels immediate mate verified when the live enemy powers are all resolved',()=>{
  const {view,beliefs,worlds,candidate}=recorded(0,46);
  const known={...beliefs};
  for(const piece of worlds[0].pieces.filter(piece=>piece.side!==view.turn)) known[piece.id]=[piece.power];
  const resolved={...candidate,trials:[{...candidate.trials[0],weight:1}]};
  expect(assessMate(view,known,resolved)).toBe('verified immediate mate');
  expect(assessMate(view,{...known,memory:{...known.memory!,ply:known.memory!.ply-1}},resolved)).toBe('sampled consensus');
  const result=verifyTacticalCandidate(view,known,resolved,[worlds[0]],performance.now()+1000,seeded(12));
  expect(result.directedAttempts).toBe(0);
  expect(result.adjustment).toBe(0);
});

it('does not add the same capture risk when it is already visible in the representative position',()=>{
  const {game,view,beliefs,candidate}=recorded(0,46);
  const known={...beliefs};
  for(const piece of game.pieces.filter(piece=>piece.side!==view.turn)) known[piece.id]=[piece.power];
  const line:UciLine={score:{kind:'cp',value:-400},depth:8,nodes:30,pv:['h2c2','a1c2']};
  const assessed=verifyTacticalCandidate(view,known,{...candidate,trials:[{state:game,line,weight:1}]},
    [game],performance.now()+1000,seeded(12));
  expect(assessed.sampledLoss).toBeGreaterThanOrEqual(580);
  expect(assessed.directedAttempts).toBe(0);
  expect(assessed.adjustment).toBe(0);
});
