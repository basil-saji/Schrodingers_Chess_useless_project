import {expect,it} from 'vitest';
import {applyMove,createGame,toPublicState,type GameState,type Move} from '../../game/engine';
import {movementDisclosure} from './concealment';

function ordinary():GameState {
  const game=createGame(()=>.25);
  const pieces=game.pieces.map(piece=>({...piece,power:piece.visual}));
  return {...game,pieces,initialPieces:pieces,positionCounts:undefined};
}
const advance:Move={from:{row:6,col:4},to:{row:5,col:4}};
const double:Move={from:{row:6,col:4},to:{row:4,col:4}};
const knight:Move={from:{row:7,col:6},to:{row:5,col:5}};

it('measures movement-only information in consistent assignments, independent of private powers',()=>{
  const game=ordinary();
  const measure=movementDisclosure(toPublicState(game),'white',Infinity)!;
  const exact=(move:Move)=>measure(toPublicState(applyMove(game,move)!));
  // One forward step can be Pawn, Rook, Queen or King.
  expect(exact(advance)).toBeCloseTo(Math.log2(16/12));
  expect(exact(double)).toBeCloseTo(Math.log2(16/8));
  expect(exact(knight)).toBeCloseTo(Math.log2(16/2));
  const opponent=toPublicState(game,'black');
  const own=toPublicState(game,'white');
  expect(movementDisclosure(opponent,'white',Infinity)!(toPublicState(applyMove(game,knight)!,'black'))).toBe(exact(knight));
  expect(movementDisclosure(own,'white',Infinity)!(toPublicState(applyMove(game,knight)!,'white'))).toBe(exact(knight));
});

it('retains prior observations, and skips the experiment on an expired deadline',()=>{
  const first=applyMove(ordinary(),knight)!;
  const reply=applyMove(first,{from:{row:1,col:0},to:{row:2,col:0}})!;
  const back=applyMove(reply,{from:knight.to,to:knight.from})!;
  const view=toPublicState(reply);
  expect(movementDisclosure(view,'white',Infinity)!(toPublicState(back))).toBe(0);
  expect(movementDisclosure(view,'white',0)).toBeUndefined();
});
