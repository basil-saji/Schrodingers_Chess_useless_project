import {allLegalMoves, applyMove, isInsufficientMaterial, positionHash, type GameState, type Move, type Piece, type Power, type Square} from '../../game/engine.ts';

const symbols: Record<Power,string> = {pawn:'p', knight:'n', bishop:'b', rook:'r', queen:'q', king:'k'};
const promotions: Record<string,Power> = {q:'queen',r:'rook',b:'bishop',n:'knight'};
const files = 'abcdefgh';
const squareName = ({row,col}:Square) => files[col] + (8-row);
const parseSquare = (name:string) => ({row:8-Number(name[1]),col:files.indexOf(name[0])});
const same = (a:Square,b:Square) => a.row===b.row && a.col===b.col;
export const toUci = (move:Move) => squareName(move.from)+squareName(move.to)+(move.promotion?symbols[move.promotion]:'');
export function fromUci(move:string):Move|undefined {
  if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(move)) return;
  return {from:parseSquare(move),to:parseSquare(move.slice(2)),promotion:promotions[move[4]]};
}

function rights(state:GameState) {
  return (['white','black'] as const).map(side=>{
    const row=side==='white'?7:0;
    const unmoved=(col:number,power:Power)=>state.pieces.some(piece=>piece.side===side&&piece.power===power&&
      !piece.hasMoved&&same(piece.square,{row,col}));
    if(!unmoved(4,'king')) return '';
    const flags=(state.castling[side].kingSide&&unmoved(7,'rook')?'k':'')+
      (state.castling[side].queenSide&&unmoved(0,'rook')?'q':'');
    return side==='white'?flags.toUpperCase():flags;
  }).join('') || '-';
}

export function resolvedFen(state:GameState) {
  const board=new Map(state.pieces.map(piece=>[squareName(piece.square),piece]));
  const placement=Array.from({length:8},(_,row)=>Array.from({length:8},(_,col)=>{
    const piece=board.get(squareName({row,col}));
    if(!piece) return '1';
    return piece.side==='white'?symbols[piece.power].toUpperCase():symbols[piece.power];
  }).join('').replace(/1+/g,empty=>String(empty.length))).join('/');
  const ep=state.enPassant?.target;
  const effective=ep&&allLegalMoves(state,state.turn).some(move=>same(move.to,ep)&&move.from.col!==ep.col&&
    board.get(squareName(move.from))?.power==='pawn');
  let double = 0n;
  for (const piece of state.pieces) {
    const {row,col} = piece.square;
    if (piece.power === 'pawn' && !piece.hasMoved && row === (piece.side === 'white' ? 6 : 1)) {
      double |= 1n << BigInt((7-row)*8+col);
    }
  }
  return `${placement} ${state.turn[0]} ${rights(state)} ${effective?squareName(ep):'-'} ${state.halfMoveClock??0} ${state.moveNumber} dp=${double.toString(16)}`;
}

function incompatibility(state:GameState):string|undefined {
  if(state.pieces.some(({square:{row,col}})=>!Number.isInteger(row)||row<0||row>7||!Number.isInteger(col)||col<0||col>7)||
    new Set(state.pieces.map(piece=>squareName(piece.square))).size!==state.pieces.length) return 'Invalid resolved board occupancy';
  for(const side of ['white','black'] as const) {
    const pieces=state.pieces.filter(piece=>piece.side===side);
    const count=(power:Power)=>pieces.filter(piece=>piece.power===power).length;
    if(count('king')>1) return 'A resolved side has multiple royals';
    if(count('pawn')>8 || (['knight','bishop','rook','queen'] as const).reduce((sum,power)=>
      sum+Math.max(0,count(power)-(power==='queen'?1:2)),0)>8-count('pawn')) return 'Unsupported material inventory';
  }
}

export type ResolvedPosition = {fen:string; command:string; legal:ReadonlyMap<string,Move>};
type UnavailablePosition = {reason:string; terminal?:true};

/** Keeps the reversible public suffix when the same castling rights can be reconstructed. */
export function adaptWorld(world:GameState): ResolvedPosition | UnavailablePosition {
  if(world.status!=='playing') return {reason:'The referee has ended this position',terminal:true};
  const reason=incompatibility(world);
  if(reason) return {reason};
  const royals=world.pieces.filter(piece=>piece.power==='king').length;
  if(royals<2) return {reason:'A hypothetical royal was already captured',terminal:true};
  if((world.halfMoveClock??0)>=100||(world.positionCounts?.[positionHash(world)]??1)>=3||isInsufficientMaterial(world)) {
    return {reason:'The resolved position reaches a referee draw',terminal:true};
  }
  const legal=new Map(allLegalMoves(world,world.turn).map(move=>[toUci(move), move]));
  if(!legal.size) return {reason:'The referee has no legal root move',terminal:true};
  const currentFen=resolvedFen(world);
  const suffix:Move[]=[];
  let anchor=world;
  const first=new Map<string,number>();
  world.history.forEach((move,index)=>{if(move.pieceId&&!first.has(move.pieceId)) first.set(move.pieceId,index);});
  for(let index=world.history.length-1;index>=0&&suffix.length<(world.halfMoveClock??0);index--) {
    const move=world.history[index];
    const moving=anchor.pieces.find(piece=>piece.id===move.pieceId&&same(piece.square,move.to));
    if(!moving||moving.power==='pawn'||move.capturedPieceId||move.isCastling||move.promotion) break;
    const home=moving.side==='white'?7:0;
    const initial=first.get(moving.id)===index;
    if(initial&&move.from.row===home&&((moving.power==='king'&&move.from.col===4)||
      (moving.power==='rook'&&(move.from.col===0||move.from.col===7)))) break;
    const restored:Piece={...moving,square:move.from,hasMoved:!initial};
    const pieces=anchor.pieces.map(piece=>piece===moving?restored:piece);
    const prior=world.history[index-1];
    const priorPawn=prior&&pieces.find(piece=>piece.id===prior.pieceId&&piece.power==='pawn'&&same(piece.square,prior.to));
    const enPassant=priorPawn&&prior.doublePawnAdvance!==false&&prior.from.col===prior.to.col&&Math.abs(prior.from.row-prior.to.row)===2
      ? {pawnId:priorPawn.id,target:{row:(prior.from.row+prior.to.row)/2,col:prior.to.col},captureSquare:prior.to}
      : undefined;
    const previous:GameState={...anchor,turn:moving.side,
      pieces,moveNumber:anchor.moveNumber-Number(moving.side==='black'),enPassant,
      halfMoveClock:(anchor.halfMoveClock??1)-1,history:[],positionCounts:undefined};
    if(incompatibility(previous)||rights(previous)!==rights(anchor)) break;
    anchor=previous;
    suffix.unshift(move);
  }
  let replay={...anchor,history:[],positionCounts:undefined} as GameState;
  for(const move of suffix) {
    const next=applyMove(replay,move);
    if(!next) return {reason:'Resolved reversible history cannot be replayed'};
    replay=next;
  }
  if(suffix.length&&resolvedFen(replay)!==currentFen) return {reason:'Resolved reversible history does not match the root'};
  const hash=positionHash(world);
  if((world.positionCounts?.[hash]??1)>(replay.positionCounts?.[hash]??1)) {
    return {reason:'The known repetition trail cannot be represented'};
  }
  return {fen:currentFen,legal,command:`position fen ${resolvedFen(anchor)}${suffix.length?' moves '+suffix.map(toUci).join(' '):''}`};
}
