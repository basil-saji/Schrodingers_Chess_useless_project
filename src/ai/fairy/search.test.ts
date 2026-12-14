import {expect,it,vi} from 'vitest';
import * as game from '../../game/engine';
import {fromUci,type ResolvedPosition} from './position';
import {fairyBackend} from './search';
import type {createUciEngine} from './uci';
import fixture from './royal-rejection-fixture.json';

it('folds five equivalent draws into one root check and one deep search with full posterior weight',async()=>{
  const opening=game.createGame(()=>.25);
  const powers:Record<string,string>=fixture.powers;
  const pieces=opening.pieces.map(piece=>({...piece,
    power:powers['abcdefgh'[piece.square.col]+(8-piece.square.row)] as game.Power}));
  const world=game.applyMove({...opening,pieces,initialPieces:pieces,positionCounts:undefined},fromUci('d2d4')!)!;
  const publicState=game.toPublicState(world,'black');
  const sample=vi.spyOn(game,'sampledWorlds').mockReturnValue(Array.from({length:5},()=>({...world})));
  const legalMoves=vi.fn(async(position:ResolvedPosition)=>new Set(position.legal.keys()));
  const analyze=vi.fn(async(position:ResolvedPosition,_end:number,roots:string[])=>{
    expect(roots).toEqual([]);
    const best=[...position.legal.keys()][0];
    return {best,drainMs:0,lines:[{score:{kind:'cp' as const,value:20},pv:[best],depth:12,nodes:500}]};
  });
  const engine={startupMs:1,legalMoves,analyze} as unknown as ReturnType<typeof createUciEngine>;
  try {
    const result=await fairyBackend(engine)(publicState,game.createBeliefs(publicState,'black'),{tacticalVerification:false});
    expect(sample.mock.calls[0][2]).toBe(5);
    expect(legalMoves).toHaveBeenCalledOnce();
    expect(analyze).toHaveBeenCalledOnce();
    expect(result.diagnostics?.fairy).toMatchObject({used:'fairy',targetWorlds:5,budgetMs:2500,distinct:1,
      singleWorldPass:true,discovery:0,crossWorld:1,selected:{worlds:[{weight:1}]}});
  } finally {
    sample.mockRestore();
  }
});
