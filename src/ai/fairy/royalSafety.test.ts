import {expect,it} from 'vitest';
import {applyAiIntent,applyMove,createBeliefs,createGame,inspectPublicThreats,toPublicState,workerFallbackReport,type GameState,type Power} from '../../game/engine';
import {buildGameExport} from '../../game/export';
import {adaptWorld,fromUci,toUci} from './position';
import {fairySafetyAlternatives,screenFairyRoots} from './royalSafety';
import {verifyTacticalCandidate} from './tacticalVerification';
import fixture from './royal-rejection-fixture.json';

const opening=(powers:Record<string,string>)=>{
  const game=createGame(()=>.25);
  const pieces=game.pieces.map(piece=>({...piece,power:powers['abcdefgh'[piece.square.col]+(8-piece.square.row)] as Power}));
  return applyMove({...game,pieces,initialPieces:pieces,positionCounts:undefined},fromUci('d2d4')!)!;
};
const actual=opening(fixture.powers);
const worlds=fixture.recordedWorlds.map(world=>opening({...fixture.powers,...world}));
const position=(state:GameState)=>{
  const result=adaptWorld(state);
  if('reason' in result) throw Error(result.reason);
  return result;
};

it('reconstructs the exported root intersection and the real hidden rook rejection',()=>{
  expect(worlds.every(world=>position(world).legal.has('f7f6'))).toBe(true);
  expect(worlds.every(world=>!position(world).legal.has('f7e6'))).toBe(true);
  const legal=worlds.map(world=>position(world).legal);
  expect([...legal[0].keys()].filter(move=>legal.every(roots=>roots.has(move)))).toEqual(['f7f6']);
  expect(applyMove(actual,fromUci('f7f6')!)).toBeNull();
  expect(applyMove(actual,fromUci('f7e6')!)).not.toBeNull();
  const view=toPublicState(actual,'black');
  const beliefs=createBeliefs(view,'black');
  const threats=inspectPublicThreats(view,beliefs,fromUci('f7f6')!);
  expect(threats).toContainEqual(expect.objectContaining({
    id:'white-pawn-5',power:'rook',royal:true,
  }));
  expect(threats).toContainEqual(expect.objectContaining({id:'white-pawn-5',power:'queen',royal:true}));
  expect(view.pieces.filter(piece=>piece.side==='white').every(piece=>piece.power===undefined)).toBe(true);
});

it('records a directed royal illegality without charging it again as an exchange loss',()=>{
  const view=toPublicState(actual,'black'),beliefs=createBeliefs(view,'black');
  const move=fromUci('f7f6')!;
  let seed=5;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
  const result=verifyTacticalCandidate(view,beliefs,{move,spread:0,trials:worlds.map(state=>({
    state,weight:1/3,line:{score:{kind:'cp',value:0},depth:8,nodes:10,pv:['f7f6']},
  }))},worlds,performance.now()+1000,random);
  expect(result.witnesses).toContainEqual(expect.objectContaining({source:'directed',rootIllegal:true,loss:0}));
  expect(result.adjustment).toBe(0);
});

it('retains the actual escape even when it is absent in every recorded representative board',()=>{
  const view=toPublicState(actual,'black'), beliefs=createBeliefs(view,'black');
  let seed=122;
  const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32);
  const trials=worlds.map(state=>({state,position:position(state),occurrences:1}));
  const screen=screenFairyRoots(view,beliefs,trials,performance.now()+1000,random);
  expect(screen.roots.get('f7f6')?.risk).toBeGreaterThan(0);
  expect(screen.roots.get('f7e6')?.coverage).toBe(0);
  const alternatives=fairySafetyAlternatives(screen.roots,new Set(['f7f6']),screen.compare);
  expect(alternatives).toContain('f7e6');
  const choice=applyAiIntent(actual,view,['f7f6',...alternatives].map(uci=>fromUci(uci)!),beliefs)!;
  expect(choice.fallback).toBe(false);
  expect(toUci(choice.next.lastMove!)).toBe('f7e6');
  expect(choice.rejections[0].reason).toBe('royal exposed to attack');
  const telemetry={...workerFallbackReport('ERROR_FALLBACK',1),ply:2,selectedMove:choice.next.lastMove!,
    diagnostics:{refereeRejections:choice.rejections}};
  expect(buildGameExport(choice.next,{humanSide:'white',aiSide:'black',telemetry:[telemetry]}))
    .toContain('referee rejected F7→F6 (royal exposed to attack)');
});
