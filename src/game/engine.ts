import {initialMemory, inferMemory, inspectMemory, matchesEvents, projectMemory, remember, type BeliefInspection, type BeliefMemory, type RosterPiece} from '../ai/beliefMemory.ts';
import {allPowerMask, powerBit, type PowerEvent} from '../ai/jointBelief.ts';
import {geometricThreatProbability, threatHypotheses, type ThreatHypothesis} from '../ai/threatBelief.ts';
import type {WorkerFailure, WorkerStage} from '../ai/workerProtocol.ts';
import type {BackendName, FairyRun} from '../ai/fairy/searchTypes.ts';

export type Side = 'white' | 'black';
export type Power = 'pawn' | 'knight' | 'bishop' | 'rook' | 'queen' | 'king';
export type Visual = Power;
export type Square = { row: number; col: number };
export type Piece = { id: string; side: Side; visual: Visual; power: Power; square: Square; hasMoved: boolean; initialSquare: Square };
export type Move = { from: Square; to: Square; promotion?: Power; pieceId?: string; capturedPieceId?: string; isCastling?: boolean; isEnPassant?: boolean; doublePawnAdvance?: boolean };
export type CastlingRights = { white: { kingSide: boolean; queenSide: boolean }; black: { kingSide: boolean; queenSide: boolean } };
export type EnPassantState = { target: Square; captureSquare: Square; pawnId: string };
export type GameState = { pieces: Piece[]; initialPieces?: Piece[]; turn: Side; lastMove?: Move; history: Move[]; castling: CastlingRights; enPassant?: EnPassantState; status: 'playing' | 'over'; winner?: Side; reason?: string; moveNumber: number; promotionsCount?: Record<Side, number>; halfMoveClock?: number; positionCounts?: Record<string, number>; checkHistory?: (boolean | null)[] };
export type PublicPiece = Omit<Piece, 'power'> & { power?: Power };
export type PublicState = { pieces: PublicPiece[]; turn: Side; lastMove?: Move; history: Move[]; castling: Partial<CastlingRights>; enPassant?: EnPassantState; moveNumber: number; promotionsCount: Record<Side, number>; ownKingInCheck?: boolean; roster?: RosterPiece[]; ownCheckHistory?: (boolean | null)[]; ownOriginalPowers?: Record<string, Power> };
export type RandomSource = () => number;

const powers: Power[] = ['pawn','pawn','pawn','pawn','pawn','pawn','pawn','pawn','knight','knight','bishop','bishop','rook','rook','queen','king'];
const back: Visual[] = ['rook','knight','bishop','queen','king','bishop','knight','rook'];
const diagonals: Square[] = [{row:1,col:1},{row:1,col:-1},{row:-1,col:1},{row:-1,col:-1}];
const orthogonals: Square[] = [{row:1,col:0},{row:-1,col:0},{row:0,col:1},{row:0,col:-1}];
const same = (a: Square,b: Square) => a.row===b.row && a.col===b.col;
const inside = (s: Square) => s.row>=0 && s.row<8 && s.col>=0 && s.col<8;
const other = (side: Side): Side => side==='white'?'black':'white';
const key = (s: Square) => `${s.row},${s.col}`;
const rank = (side: Side) => side==='white'?7:0;
const direction = (side: Side) => side==='white'?-1:1;
function secureRandom():number{const a=new Uint32Array(1);crypto.getRandomValues(a);return a[0]/2**32;}
function shuffle<T>(items:T[],random:RandomSource=secureRandom){const result=[...items];for(let i=result.length-1;i>0;i-=1){const j=Math.floor(random()*(i+1));[result[i],result[j]]=[result[j],result[i]];}return result;}
const freshCastling=():CastlingRights=>({white:{kingSide:true,queenSide:true},black:{kingSide:true,queenSide:true}});

export function createGame(random:RandomSource=secureRandom):GameState{
  const pieces:Piece[]=[];
  (['black','white'] as Side[]).forEach(side=>{const home=rank(side), pawnRow=side==='white'?6:1, assigned=shuffle(powers,random);
    back.forEach((visual,col)=>pieces.push({id:`${side}-${visual}-${col}`,side,visual,power:assigned[col],square:{row:home,col},initialSquare:{row:home,col},hasMoved:false}));
    for(let col=0;col<8;col+=1)pieces.push({id:`${side}-pawn-${col}`,side,visual:'pawn',power:assigned[8+col],square:{row:pawnRow,col},initialSquare:{row:pawnRow,col},hasMoved:false});
  });
  const initial={pieces,turn:'white' as Side,history:[],castling:freshCastling(),status:'playing' as const,moveNumber:1,promotionsCount:{white:0,black:0},halfMoveClock:0};
  return {...initial,initialPieces:pieces.map(piece=>({...piece,square:{...piece.square},initialSquare:{...piece.initialSquare}})),positionCounts:{[positionHash(initial)]:1},
    checkHistory:[inCheck(initial,'white')]};
}
const squareIndex=(square:Square)=>square.row*8+square.col;
const squares=Array.from({length:64},(_,index)=>Object.freeze({row:index>>3,col:index&7}));
const steps=[...orthogonals,...diagonals];
const kingDirections=[4,5,6,7,0,1,2,3];
const knightSteps=[[-2,-1],[-2,1],[-1,-2],[-1,2],[1,-2],[1,2],[2,-1],[2,1]];
const knightTargets=squares.map(square=>knightSteps.map(([row,col])=>({row:square.row+row,col:square.col+col})).filter(inside).map(squareIndex));
const rays=squares.map(square=>steps.map(step=>{
  const line:number[]=[];
  for(let row=square.row+step.row,col=square.col+step.col;inside({row,col});row+=step.row,col+=step.col) line.push(row*8+col);
  return line;
}));
type BoardIndex={occupants:Array<Piece|undefined>;white?:Piece;black?:Piece;summary?:PositionSummary};
const boardIndexes=new WeakMap<Piece[],BoardIndex>();
function boardIndex(state:GameState):BoardIndex {
  const cached=boardIndexes.get(state.pieces);
  if(cached) return cached;
  const board:BoardIndex={occupants:new Array(64)};
  for(const piece of state.pieces) {
    board.occupants[squareIndex(piece.square)]=piece;
    if(piece.power==='king') board[piece.side]=piece;
  }
  boardIndexes.set(state.pieces,board);
  return board;
}
function at(state:GameState,square:Square){return inside(square)?boardIndex(state).occupants[squareIndex(square)]:undefined;}
const legacyPositionHash=(state:GameState)=>`${state.turn}|${JSON.stringify(state.castling)}|${state.enPassant?`${key(state.enPassant.target)}:${state.enPassant.pawnId}`:'-'}|${state.pieces.map(piece=>`${piece.side}:${piece.power}:${key(piece.square)}`).sort().join(';')}`;
function rightsMask(rights:CastlingRights){
  return Number(rights.white.kingSide)|(Number(rights.white.queenSide)<<1)|(Number(rights.black.kingSide)<<2)|(Number(rights.black.queenSide)<<3);
}
function effectiveRights(state:GameState):number {
  const board=boardIndex(state).occupants;
  let mask=0;
  for(const side of ['white','black'] as const) {
    const home=rank(side)*8, king=board[home+4], rights=state.castling[side];
    if(king?.side!==side||king.power!=='king'||king.hasMoved) continue;
    const short=board[home+7], long=board[home], offset=side==='white'?0:2;
    if(rights.kingSide&&short?.side===side&&short.power==='rook'&&!short.hasMoved) mask|=1<<offset;
    if(rights.queenSide&&long?.side===side&&long.power==='rook'&&!long.hasMoved) mask|=2<<offset;
  }
  return mask;
}
function effectiveEnPassant(state:GameState):Square|undefined {
  const target=state.enPassant?.target;
  if(!target||at(state,target)) return;
  const row=target.row-direction(state.turn);
  for(const col of [target.col-1,target.col+1]) {
    const pawn=at(state,{row,col});
    if(pawn?.side===state.turn&&enPassantTarget(state,pawn,target)&&keepsKingSafe(state,pawn,target)) return target;
  }
}
export function positionHash(state:GameState):string {
  const ep=effectiveEnPassant(state);
  return `v2:${state.turn[0]}${effectiveRights(state)}|${ep?squareIndex(ep):'-'}|${positionSummary(state).placement}`;
}
function ray(state:GameState,piece:Piece,start:number,end:number,capturesOnly=false,result:Square[]=[]){
  const board=boardIndex(state).occupants, lines=rays[squareIndex(piece.square)];
  for(let direction=start;direction<end;direction++) for(const index of lines[direction]) {
    const target=board[index];
    if(target?target.side!==piece.side:!capturesOnly) result.push(squares[index]);
    if(target) break;
  }
  return result;
}
function castleTarget(piece:Piece,target:Square){return piece.power==='king'&&piece.square.row===rank(piece.side)&&piece.square.col===4&&target.row===piece.square.row&&(target.col===2||target.col===6);}
function rookColumn(target:Square){return target.col===6?7:0;}
function canCastle(state:GameState,piece:Piece,target:Square){
  if(!castleTarget(piece,target)||piece.hasMoved||inCheck(state,piece.side))return false;
  const rights=state.castling[piece.side], kingSide=target.col===6;
  if(!(kingSide?rights.kingSide:rights.queenSide))return false;
  const rook=at(state,{row:piece.square.row,col:rookColumn(target)});
  if(!rook||rook.side!==piece.side||rook.power!=='rook'||rook.hasMoved)return false;
  const start=kingSide?5:1,end=kingSide?6:3;
  for(let col=start;col<=end;col+=1)if(at(state,{row:piece.square.row,col}))return false;
  const transit={row:piece.square.row,col:kingSide?5:3};
  return keepsKingSafe(state,piece,transit)&&keepsKingSafe(state,piece,target);
}
function enPassantTarget(state:GameState,piece:Piece,target:Square){
  const ep=state.enPassant;
  if(piece.power!=='pawn'||!ep||!same(ep.target,target)||Math.abs(target.col-piece.square.col)!==1||
    target.row!==piece.square.row+direction(piece.side)) return false;
  const captured=at(state,ep.captureSquare);
  return captured?.id===ep.pawnId&&captured.side!==piece.side&&captured.power==='pawn';
}
function pseudo(state:GameState,piece:Piece,capturesOnly=false){
  const {row,col}=piece.square;
  if(piece.power==='bishop')return ray(state,piece,4,8,capturesOnly);
  if(piece.power==='rook')return ray(state,piece,0,4,capturesOnly);
  if(piece.power==='queen')return ray(state,piece,0,4,capturesOnly,ray(state,piece,4,8,capturesOnly));
  if(piece.power==='king'){
    const result:Square[]=[];
    const board=boardIndex(state).occupants, lines=rays[squareIndex(piece.square)];
    // Match the move ordering of the full generator.
    for(const dir of kingDirections) {
      const index=lines[dir][0];
      if(index===undefined) continue;
      const target=board[index];
      if(target?target.side!==piece.side:!capturesOnly) result.push(squares[index]);
    }
    if(!capturesOnly&&col===4&&row===rank(piece.side)) for(const offset of [2,-2]) {
      const target=squares[row*8+col+offset];
      if(canCastle(state,piece,target)) result.push(target);
    }
    return result;
  }
  if(piece.power==='knight'){
    const board=boardIndex(state).occupants;
    const result:Square[]=[];
    for(const index of knightTargets[squareIndex(piece.square)]) {
      const target=board[index];
      if(target?target.side!==piece.side:!capturesOnly) result.push(squares[index]);
    }
    return result;
  }
  const result:Square[]=[];const dir=direction(piece.side);
  [-1,1].forEach(delta=>{const square={row:row+dir,col:col+delta};const target=inside(square)?at(state,square):undefined;if(inside(square)&&((target&&target.side!==piece.side)||enPassantTarget(state,piece,square)))result.push(square);});
  const one={row:row+dir,col};if((!capturesOnly||one.row===rank(other(piece.side)))&&inside(one)&&!at(state,one)){result.push(one);const two={row:row+2*dir,col};const start=piece.side==='white'?6:1;if(!piece.hasMoved&&row===start&&inside(two)&&!at(state,two))result.push(two);}
  return result;
}
function attacksFrom(state:GameState,piece:Piece,square:Square):boolean {
    const dr=square.row-piece.square.row, dc=square.col-piece.square.col;
    const distance=Math.max(Math.abs(dr),Math.abs(dc));
    if(!distance) return false;
    if(piece.power==='pawn') return dr===direction(piece.side)&&Math.abs(dc)===1;
    if(piece.power==='knight') return Math.abs(dr*dc)===2;
    if(piece.power==='king') return distance===1;
    const diagonal=Math.abs(dr)===Math.abs(dc), straight=dr===0||dc===0;
    if(!diagonal&&!straight||piece.power==='bishop'&&!diagonal||piece.power==='rook'&&!straight) return false;
    const board=boardIndex(state).occupants, origin=squareIndex(piece.square), stride=8*Math.sign(dr)+Math.sign(dc);
    for(let step=1;step<distance;step++) if(board[origin+step*stride]) return false;
    return true;
}
function attackedOn(board:BoardIndex,square:Square,by:Side):boolean {
  const origin=squareIndex(square), occupants=board.occupants;
  for(const target of knightTargets[origin]) {
    const piece=occupants[target];
    if(piece?.side===by&&piece.power==='knight') return true;
  }
  const pawnRow=square.row-direction(by);
  if(pawnRow>=0&&pawnRow<8) {
    const left=square.col>0?occupants[pawnRow*8+square.col-1]:undefined;
    const right=square.col<7?occupants[pawnRow*8+square.col+1]:undefined;
    if(left?.side===by&&left.power==='pawn'||right?.side===by&&right.power==='pawn') return true;
  }
  const lines=rays[origin];
  for(let dir=0;dir<8;dir++) {
    const line=lines[dir];
    for(let distance=0;distance<line.length;distance++) {
      const piece=occupants[line[distance]];
      if(!piece) continue;
      if(piece.side===by&&(piece.power==='queen'||piece.power===(dir<4?'rook':'bishop')||
        distance===0&&piece.power==='king')) return true;
      break;
    }
  }
  return false;
}
export function isAttacked(state:GameState,square:Square,by:Side){
  return inside(square)&&attackedOn(boardIndex(state),square,by);
}
export function royal(state:GameState,side:Side){return boardIndex(state)[side];}
export function inCheck(state:GameState,side:Side){const board=boardIndex(state),king=board[side];return !!king&&attackedOn(board,king.square,other(side));}
function doublePawn(piece:Piece,to:Square){return piece.power==='pawn'&&piece.square.col===to.col&&Math.abs(piece.square.row-to.row)===2;}
function enPassantAfter(piece:Piece,to:Square):EnPassantState|undefined {
  return doublePawn(piece,to)?{target:{row:(piece.square.row+to.row)/2,col:to.col},captureSquare:{...to},pawnId:piece.id}:undefined;
}
function simulatePieces(state:GameState,piece:Piece,to:Square,promotion?:Power):Piece[]{
  const castle=castleTarget(piece,to), ep=enPassantTarget(state,piece,to), capturedId=ep?state.enPassant?.pawnId:at(state,to)?.side!==piece.side?at(state,to)?.id:undefined;
  const rook=castle?at(state,{row:piece.square.row,col:rookColumn(to)}):undefined;
  const shifted={...piece,square:{...to},hasMoved:true,power:promotion??piece.power};
  const rookShifted=rook&&{...rook,square:{row:to.row,col:to.col===6?5:3},hasMoved:true};
  const pieces:Piece[]=[];
  for(const candidate of state.pieces) {
    if(candidate.id===capturedId) continue;
    if(candidate===piece) pieces.push(shifted);
    else if(candidate===rook) pieces.push(rookShifted!);
    else pieces.push(candidate);
  }
  const before=boardIndex(state);
  const after:BoardIndex={occupants:before.occupants.slice(),white:before.white,black:before.black,
    summary:before.summary&&{...before.summary}};
  const captured=ep?at(state,state.enPassant!.captureSquare):capturedId?at(state,to):undefined;
  const edit=(unit:Piece,sign:number)=>{
    after.occupants[squareIndex(unit.square)]=sign>0?unit:undefined;
    if(unit.power==='king') after[unit.side]=sign>0?unit:undefined;
    if(after.summary) editSummary(after.summary,unit,sign);
  };
  edit(piece,-1);
  if(captured) edit(captured,-1);
  if(rook) edit(rook,-1);
  edit(shifted,1);
  if(rookShifted) edit(rookShifted,1);
  boardIndexes.set(pieces,after);
  return pieces;
}
function simulate(state:GameState,piece:Piece,to:Square,promotion?:Power):GameState {
  return {...state,pieces:simulatePieces(state,piece,to,promotion)};
}
/** Temporarily update the indexed occupancy for a hypothetical attack probe. */
function attackedAfter(state:GameState,piece:Piece,to:Square,side:Side,promotion?:Power):boolean {
  const board=boardIndex(state), king=board[side];
  if(!king) return false;
  const occupants=board.occupants, from=squareIndex(piece.square), target=squareIndex(to);
  const victim=occupants[target], mover=occupants[from];
  if(victim===king) return false;
  const ep=enPassantTarget(state,piece,to)?squareIndex(state.enPassant!.captureSquare):-1;
  const pawn=occupants[ep];
  const castle=castleTarget(piece,to), rookFrom=castle?to.row*8+rookColumn(to):-1;
  const rookTo=castle?to.row*8+(to.col===6?5:3):-1;
  const rook=occupants[rookFrom], rookDestination=occupants[rookTo];
  occupants[from]=undefined;
  occupants[target]=promotion?{...piece,power:promotion}:piece;
  if(ep>=0) occupants[ep]=undefined;
  if(castle) { occupants[rookFrom]=undefined; occupants[rookTo]=rook; }
  try {
    return attackedOn(board,piece.id===king.id?to:king.square,other(side));
  } finally {
    occupants[from]=mover;
    occupants[target]=victim;
    if(ep>=0) occupants[ep]=pawn;
    if(castle) { occupants[rookFrom]=rook; occupants[rookTo]=rookDestination; }
  }
}
function keepsKingSafe(state: GameState, piece: Piece, to: Square) {
  return !attackedAfter(state,piece,to,piece.side);
}
export function legalMoves(state:GameState,piece:Piece){return pseudo(state,piece).filter(to=>keepsKingSafe(state,piece,to));}
function hasLegalMove(state: GameState) {
  return state.pieces.some(piece => piece.side === state.turn && pseudo(state, piece).some(to => keepsKingSafe(state, piece, to)));
}
const promotionPowers = ['queen','rook','bishop','knight'] as const;
function moveChoices(piece:Piece,to:Square):Move[] {
  const move={from:piece.square,to};
  return piece.power==='pawn'&&to.row===rank(other(piece.side))
    ?promotionPowers.map(promotion=>({...move,promotion})): [move];
}
export function allLegalMoves(state:GameState,side:Side):Move[] {
  const moves:Move[]=[];
  for(const piece of state.pieces) if(piece.side===side) for(const to of pseudo(state,piece)) {
    if(!keepsKingSafe(state,piece,to)) continue;
    if(piece.power==='pawn'&&to.row===rank(other(piece.side))) {
      for(const promotion of promotionPowers) moves.push({from:piece.square,to,promotion});
    } else moves.push({from:piece.square,to});
  }
  return moves;
}
function revokeCastling(rights:CastlingRights,unit:Piece,captured=false):CastlingRights {
  const current=rights[unit.side];
  if(!current.kingSide&&!current.queenSide) return rights;
  if(unit.power==='king'&&!captured) return {...rights,[unit.side]:{kingSide:false,queenSide:false}};
  if(unit.power!=='rook'||unit.square.row!==rank(unit.side)) return rights;
  if(unit.square.col===7&&current.kingSide) return {...rights,[unit.side]:{...current,kingSide:false}};
  if(unit.square.col===0&&current.queenSide) return {...rights,[unit.side]:{...current,queenSide:false}};
  return rights;
}
export function isInsufficientMaterial(state:GameState):boolean{const active=state.pieces; if(active.length===2)return active.every(piece=>piece.power==='king'); if(active.length!==3)return false; const nonKings=active.filter(piece=>piece.power!=='king'); return active.filter(piece=>piece.power==='king').length===2&&nonKings.length===1&&(nonKings[0].power==='bishop'||nonKings[0].power==='knight');}
export function applyMove(state:GameState,move:Move):GameState|null{
  const firstHash=Object.keys(state.positionCounts??{})[0];
  if(firstHash&&!firstHash.startsWith('v2:')&&state.initialPieces) {
    let replay:GameState|null={pieces:state.initialPieces,turn:'white',castling:freshCastling(),
      status:'playing',history:[],moveNumber:1};
    for(const prior of state.history) {
      replay=applyMove(replay,prior);
      if(!replay) break;
    }
    if(replay&&positionHash(replay)===positionHash(state)) state={...state,positionCounts:replay.positionCounts};
  }
  const piece=at(state,move.from);if(!piece||piece.side!==state.turn||!pseudo(state,piece).some(square=>same(square,move.to))||!keepsKingSafe(state,piece,move.to))return null;
  return applyGeneratedMove(state,move,piece);
}
function applyGeneratedMove(state:GameState,move:Move,piece=at(state,move.from)!,recordHistory=true):GameState|null {
  const ep=enPassantTarget(state,piece,move.to), captured=ep?at(state,state.enPassant!.captureSquare):at(state,move.to);const promotionRank=piece.power==='pawn'&&(move.to.row===0||move.to.row===7);const promotion=promotionRank?(move.promotion??'queen'):undefined;
  if(promotion&&!promotionPowers.some(power=>power===promotion))return null;
  const pieces=simulatePieces(state,piece,move.to,promotion), nextTurn=other(state.turn);
  const ownRights=revokeCastling(state.castling,piece), halfMoveClock=piece.power==='pawn'||!!captured?0:(state.halfMoveClock??0)+1;
  const nextCastling=captured?revokeCastling(ownRights,captured,true):ownRights;
  const future:GameState={...state,pieces,turn:nextTurn,castling:nextCastling,enPassant:enPassantAfter(piece,move.to),halfMoveClock};
  const previousCounts=halfMoveClock===0?{}:state.positionCounts??{[positionHash(state)]:1};
  const nextHash=positionHash(future);
  const previousHash=Object.keys(previousCounts)[0];
  const v1Hash=previousHash&&!previousHash.startsWith('v2:')?
    `${future.turn[0]}${rightsMask(future.castling)}|${future.enPassant?`${squareIndex(future.enPassant.target)}:${future.enPassant.pawnId}`:'-'}|${positionSummary(future).placement}`:undefined;
  const legacyCount=v1Hash?(previousCounts[v1Hash]??previousCounts[legacyPositionHash(future)]):undefined;
  const occurrences=(previousCounts[nextHash]??legacyCount??0)+1;
  future.positionCounts={...previousCounts,[nextHash]:occurrences};
  if(recordHistory) {
    const recorded={...move,promotion,pieceId:piece.id,capturedPieceId:captured?.id,
      isCastling:castleTarget(piece,move.to),isEnPassant:!!ep, doublePawnAdvance: !!future.enPassant};
    if (state.checkHistory || state.initialPieces) {
      future.checkHistory = [...(state.checkHistory ?? Array<null>(state.history.length + 1).fill(null)), inCheck(future, nextTurn)];
    }
    future.lastMove=recorded;
    future.history=[...state.history,recorded];
    future.moveNumber=state.moveNumber+Number(state.turn==='black');
    const counts=state.promotionsCount??{white:0,black:0};
    future.promotionsCount=promotion?{...counts,[state.turn]:counts[state.turn]+1}:counts;
  }
  if(captured?.power==='king') {
    future.status='over'; future.winner=state.turn; future.reason='King captured';
    return future;
  }
  const canMove=hasLegalMove(future);
  const checkmate=!canMove&&inCheck(future,nextTurn), insufficient=isInsufficientMaterial(future);
  const automaticDraw=!checkmate&&!insufficient&&(halfMoveClock>=100||occurrences>=3);
  future.status=canMove&&!automaticDraw&&!insufficient?'playing':'over';
  future.winner=checkmate?state.turn:undefined;
  future.reason=checkmate?'Checkmate':insufficient?'Draw by Insufficient Material':automaticDraw?
    (halfMoveClock>=100?'Draw by 50-Move Rule':'Draw by Threefold Repetition'):future.status==='over'?'Stalemate':undefined;
  return future;
}

/** Search adjudicates from the position trail; only the public root needs a move transcript. */
const applySearchMove=(state:GameState,move:Move)=>applyGeneratedMove(state,move,undefined,false)!;

/** Ends the authoritative game when the human forfeits. */
export function forfeitGame(state:GameState,winner:Side):GameState {
  if(state.status==='over') return state;
  return {...state,status:'over',winner,reason:'Forfeit'};
}

export type BeliefDistribution = Partial<Record<Power, number>>;
export type BeliefState = Record<string, Power[] | number | Side | BeliefDistribution | Record<Power, number> | BeliefMemory> & {
  promotionsCount: number;
  observer: Side;
  /** Optional confidence data. The candidate arrays remain supported for save compatibility. */
  probabilities?: Record<string, BeliefDistribution>;
  observations?: Record<string, number>;
  memory?: BeliefMemory;
};
const allPowers: Power[] = ['pawn','knight','bishop','rook','queen','king'];
const standardCapacity: Record<Power, number> = {pawn:8,knight:2,bishop:2,rook:2,queen:1,king:1};
const value: Record<Power, number> = {pawn:100,knight:320,bishop:330,rook:500,queen:900,king:20000};

function publicMove({from,to,promotion,pieceId,capturedPieceId,isCastling,isEnPassant,doublePawnAdvance}:Move):Move {
  return {from:{...from},to:{...to},promotion,pieceId,capturedPieceId,isCastling,isEnPassant,doublePawnAdvance};
}

export function toPublicState(state:GameState,observer?:Side):PublicState {
  const enPassant=state.enPassant;
  return {
    pieces:state.pieces.map(({id,side,visual,power,square,initialSquare,hasMoved})=>({
      id,side,visual,square:{...square},initialSquare:{...initialSquare},hasMoved,
      ...(side===observer?{power}:{})
    })),
    turn:state.turn,lastMove:state.lastMove&&publicMove(state.lastMove),history:state.history.map(publicMove),
    castling:observer?{[observer]:{...state.castling[observer]}}:{},
    enPassant:enPassant&&{target:{...enPassant.target},captureSquare:{...enPassant.captureSquare},pawnId:enPassant.pawnId},
    moveNumber:state.moveNumber,promotionsCount:{...(state.promotionsCount??{white:0,black:0})},
    ownKingInCheck:state.turn===observer?inCheck(state,observer):undefined,
    roster: state.initialPieces?.map(({id,side,visual,initialSquare})=>({id,side,visual,initialSquare:{...initialSquare}})),
    ownCheckHistory: observer && state.checkHistory?.map((checked, ply) =>
      ((state.history.length - ply) % 2 === 0 ? state.turn : other(state.turn)) === observer ? checked : null),
    ownOriginalPowers: observer && state.initialPieces && Object.fromEntries(state.initialPieces
      .filter(piece => piece.side === observer).map(piece => [piece.id, piece.power])),
  };
}

export function toPlayerSessionView(state:GameState,side:Side) {
  const checked=inCheck(state,state.turn);
  const ownTurn=state.turn===side;
  return {
    state:toPublicState(state,side),
    legalMoves:ownTurn&&state.status==='playing'
      ?Object.fromEntries(state.pieces.filter(piece=>piece.side===side).map(piece=>[piece.id,legalMoves(state,piece)])):{},
    inCheck:checked,
    checkSquare:checked&&ownTurn?royal(state,side)?.square:undefined,
  };
}

/** Deterministic public fallback order. Only the rules engine tests these intents. */
export function applyAiIntent(state:GameState,view:PublicState,ranked:readonly Move[],beliefs?:BeliefState) {
  const rejections:{move:Move;reason:string}[]=[];
  for(const move of ranked) {
    const next=applyMove(state,move);
    if(next) return {next,fallback:false,mechanism:'engine' as const,rejections};
    const mover=at(state,move.from);
    const reason=!mover||mover.side!==state.turn?'wrong mover':
      !pseudo(state,mover).some(to=>same(to,move.to))?'movement or castling constraints':
      !keepsKingSafe(state,mover,move.to)?'royal exposed to attack':'invalid promotion or transition';
    rejections.push({move,reason});
  }
  if(beliefs) {
    for(const move of emergencyAiIntents(view,beliefs)) {
      const next=applyMove(state,move);
      if(next) return {next,fallback:true,mechanism:'tactical' as const,rejections};
    }
  }
  // Only the controller checks ground-truth legality of these public geometries.
  const visible=worldFromPublic(view);
  for(const piece of visible.pieces) {
    if(piece.side!==view.turn) continue;
    const goals=pseudo(visible,piece);
    if(piece.power==='king'&&piece.square.row===rank(piece.side)&&piece.square.col===4) {
      for(const col of [2,6]) {
        const row=piece.square.row;
        if(!goals.some(target=>target.row===row&&target.col===col)) goals.push({row,col});
      }
    }
    for(const to of goals.sort((a,b)=>squareIndex(a)-squareIndex(b))) {
      const next=applyMove(state,{from:piece.square,to});
      if(next) return {next,fallback:true,mechanism:'legal' as const,rejections};
    }
  }
  return null;
}

export function publicRoyalIntents(view:PublicState) {
  const board=worldFromPublic(view), king=royal(board,view.turn);
  return king?steps.map(delta=>({row:king.square.row+delta.row,col:king.square.col+delta.col}))
    .filter(to=>inside(to)&&at(board,to)?.side!==view.turn).map(to=>({from:king.square,to})):[];
}

/** Public-only emergency ordering. No joint solver or recursive search is required. */
export function emergencyAiIntents(view:PublicState,beliefs:BeliefState,budgetMs=12):Move[] {
  const deadline=performance.now()+Math.min(12,Math.max(0,budgetMs));
  const board=worldFromPublic(view), side=beliefs.observer;
  const enemy=view.pieces.filter(piece=>piece.side!==side);
  const powerOptions=Object.fromEntries(enemy.map(piece=>{
    const candidates=beliefs[piece.id];
    const allowed=Array.isArray(candidates)&&candidates.length?candidates:allPowers;
    return [piece.id,allowed.map(power=>({power,weight:beliefs.probabilities?.[piece.id]?.[power]??1/allowed.length}))];
  }));
  const risk=(position:GameState,victim:Piece)=>{
    let highest=0;
    for(const attacker of position.pieces) {
      if(attacker.side===side) continue;
      const odds=powerOptions[attacker.id]?.reduce((sum,{power,weight})=>
        sum+(attacksFrom(position,{...attacker,power},victim.square)?weight:0),0)??0;
      highest=Math.max(highest,odds);
    }
    return highest;
  };
  const last=view.history.at(-2);
  const candidates=board.pieces.filter(piece=>piece.side===side).flatMap(piece=>pseudo(board,piece).flatMap(to=>
    moveChoices(piece,to).map(move=>{
      const victim=at(board,to)??(enPassantTarget(board,piece,to)?at(board,board.enPassant!.captureSquare):undefined);
      const gain=victim?powerOptions[victim.id]?.reduce((sum,{power,weight})=>sum+value[power]*weight,0)??100:0;
      const center=(square:Square)=>7-Math.abs(square.row-3.5)-Math.abs(square.col-3.5);
      const reverse=last&&same(last.to,move.from)&&same(last.from,move.to);
      return {piece,move,score:gain+6*(center(to)-center(piece.square))+(move.promotion?value[move.promotion]-100:0)-(reverse?110:0)};
    }))).sort((a,b)=>b.score-a.score);
  const ranked:typeof candidates=[];
  for(const candidate of candidates) {
    if(ranked.length>=48||performance.now()>=deadline) break;
    const {piece,move}=candidate;
    const after=simulate(board,piece,move.to,move.promotion);
    let exposure=0;
    for(const unit of after.pieces) {
      if(unit.side!==side||unit.power!=='king'&&unit.power!=='queen'&&unit.id!==piece.id) continue;
      const defended=unit.power!=='king'&&after.pieces.some(defender=>defender.side===side&&defender.id!==unit.id&&
        attacksFrom(after,defender,unit.square));
      exposure+=risk(after,unit)*Math.min(value[unit.power],2500)*(defended?.5:1);
    }
    ranked.push({...candidate,score:candidate.score-exposure});
  }
  return ranked.sort((a,b)=>b.score-a.score).map(({move})=>move);
}

type BeliefInput = {pieces:ReadonlyArray<Pick<PublicPiece,'id'|'side'> & Partial<RosterPiece>>;promotionsCount?:Record<Side,number>;roster?:RosterPiece[]};

export function createBeliefs(state:BeliefInput,observer:Side):BeliefState{
  const roster = (state.roster ?? state.pieces).filter((piece): piece is RosterPiece =>
    piece.side !== observer && !!piece.visual && !!piece.initialSquare);
  if (roster.length === 16) {
    const memory = 'history' in state ? replayBeliefMemory(state as PublicState, observer, roster) : initialMemory(roster);
    return beliefFromMemory(memory, observer, state.promotionsCount?.[other(observer)] ?? 0);
  }
  const result:Record<string,Power[]> = {};
  const probabilities:Record<string,BeliefDistribution>={};
  for(const piece of state.pieces.filter(item=>item.side!==observer)) {
    result[piece.id]=[...allPowers];
    probabilities[piece.id]=normaliseDistribution(standardCapacity);
  }
  return Object.assign(result,{promotionsCount:state.promotionsCount?.[other(observer)] ?? 0,observer,probabilities,observations:{}}) as BeliefState;
}

function movementShape(power:Power, from:Square, to:Square, state:PublicState, side:Side):boolean {
  const dr=to.row-from.row, dc=to.col-from.col, distance=Math.max(Math.abs(dr),Math.abs(dc));
  if(!inside(to)||(!dr&&!dc)) return false;
  if(power==='king') return distance===1;
  if(power==='knight') return Math.abs(dr)*Math.abs(dc)===2;
  if(power==='pawn') {
    const target=state.pieces.find(piece=>same(piece.square,to));
    if(dc===0&&dr===direction(side)) return !target;
    if(dc===0&&dr===2*direction(side)&&from.row===(side==='white'?6:1)) return !target
      && !state.pieces.some(piece=>(same(piece.square,from)&&piece.hasMoved)||same(piece.square,{row:from.row+direction(side),col:from.col}));
    return Math.abs(dc)===1&&dr===direction(side)&&(!!target&&target.side!==side||!!state.enPassant&&same(state.enPassant.target,to));
  }
  const diagonal=Math.abs(dr)===Math.abs(dc), straight=dr===0||dc===0;
  if(power==='bishop'&&!diagonal || power==='rook'&&!straight || power==='queen'&&!(diagonal||straight)) return false;
  if(power==='bishop'||power==='rook'||power==='queen'){
    const step={row:Math.sign(dr),col:Math.sign(dc)}; for(let i=1;i<distance;i++) if(state.pieces.some(piece=>same(piece.square,{row:from.row+step.row*i,col:from.col+step.col*i}))) return false;
  }
  return true;
}

function hasTacticalAlternative(power:Power, moved:PublicPiece, state:PublicState):boolean {
  const game=worldFromPublic(state), actual=game.pieces.find(piece=>piece.id===moved.id);
  if(!actual)return false;
  const replacement={...actual,power};
  const hypothetical={...game,pieces:game.pieces.map(piece=>piece.id===moved.id?replacement:piece)};
  return pseudo(hypothetical,replacement).some(target=>{
    const occupant=state.pieces.find(piece=>same(piece.square,target));
    if(occupant&&occupant.side!==moved.side)return true;
    return inCheck(simulate(hypothetical,replacement,target),other(moved.side));
  });
}

function beliefFromMemory(memory:BeliefMemory, observer:Side, promotionsCount:number):BeliefState {
  const projected = projectMemory(memory);
  return Object.assign(projected.candidates, {observer, memory, promotionsCount, probabilities: projected.probabilities,
    observations: Object.fromEntries(Object.entries(memory.pieces).map(([id, piece]) => [id, piece.moves.length]))}) as unknown as BeliefState;
}

function observePublicTurn(memory:BeliefMemory, previous:PublicState, current:PublicState, observer:Side, movementOnly=false):BeliefMemory {
  const move = current.lastMove;
  const moved = move && previous.pieces.find(piece => piece.id === move.pieceId || same(piece.square, move.from));
  let movement: Record<string, number> | undefined;
  let reason: string | undefined;
  if (moved && moved.side !== observer && move) {
    let mask = allPowers.reduce((bits, power) => {
      const allowed = movementShape(power, move.from, move.to, previous, moved.side)
        && (power !== 'pawn' || move.doublePawnAdvance !== false || Math.abs(move.to.row - move.from.row) !== 2)
        && (power !== 'pawn' || previous.pieces.some(piece => same(piece.square, move.to)) ||
          move.from.col === move.to.col || !!move.isEnPassant)
        && (power !== 'pawn' || move.promotion || move.to.row !== rank(observer));
      return allowed ? bits | powerBit(power) : bits;
    }, 0);
    if (move.isCastling) {
      mask = powerBit('king');
      reason = 'Castling';
    } else if (move.promotion || move.doublePawnAdvance || move.isEnPassant || current.enPassant?.pawnId === moved.id) {
      mask = powerBit('pawn');
      reason = move.promotion ? 'Promotion proves original pawn power' : move.isEnPassant ? 'En passant' : 'Public double pawn advance';
    }
    const promoted = memory.pieces[moved.id]?.promotion;
    movement = {[moved.id]: promoted ? (mask & powerBit(promoted.power) ? powerBit('pawn') : 0) : mask};
    if (move.isCastling) {
      const rook = previous.pieces.find(piece => piece.square.row === move.from.row && piece.square.col === (move.to.col === 6 ? 7 : 0));
      if (rook) movement[rook.id] = powerBit('rook');
    }
    if (move.isEnPassant && move.capturedPieceId && memory.pieces[move.capturedPieceId]) {
      movement[move.capturedPieceId] = powerBit('pawn');
    }
  } else if (move?.isEnPassant && move.capturedPieceId && memory.pieces[move.capturedPieceId]) {
    movement = {[move.capturedPieceId]: powerBit('pawn')};
    reason = 'Captured en passant';
  }
  if(movementOnly) return remember(memory,current.history.length,current.pieces,move,movement,undefined,reason);
  const board = worldFromPublic(current);
  const ownRoyal = royal(board, observer);
  const ownMove = moved?.side === observer;
  const checked = ownMove ? false : current.ownKingInCheck;
  const threats: Record<string, number> = {};
  const royalSafety: Record<string, number> = {};
  if (checked !== undefined && ownRoyal) for (const unit of board.pieces) {
    if (unit.side === observer) continue;
    const promoted = move?.pieceId === unit.id && move.promotion || memory.pieces[unit.id]?.promotion?.power;
    const mask = promoted
      ? (attacksFrom(board, {...unit, power: promoted}, ownRoyal.square) ? powerBit('pawn') : 0)
      : allPowers.reduce((bits,power) => attacksFrom(board,{...unit,power},ownRoyal.square) ? bits | powerBit(power) : bits, 0);
    if (mask) threats[unit.id] = mask;
    if (moved?.side === other(observer) && isAttacked(board, unit.square, observer)) {
      royalSafety[unit.id] = allPowerMask ^ powerBit('king');
    }
  }
  return remember(memory,current.history.length,current.pieces,move,movement,checked !== undefined && ownRoyal
    ? {present:checked,attackers:threats,reason:ownMove ? 'Own legal move leaves royal safe' : undefined} : undefined,reason,royalSafety);
}

function replayBeliefMemory(view:PublicState, observer:Side, roster:RosterPiece[], previousMemory?:BeliefMemory,
  movementOnly=false, deadline=Infinity) {
  let memory = initialMemory(roster);
  const fullRoster = view.roster ?? view.pieces;
  const priorChecks = new Map(previousMemory?.evidence.flatMap(event => event.check === undefined ? [] : [[event.ply, event.check] as const]));
  const checkAt = (ply:number) => ply === view.history.length ? view.ownKingInCheck :
    view.ownCheckHistory?.[ply] ?? priorChecks.get(ply);
  const shown:PublicPiece[] = fullRoster.map(({id,side,visual,initialSquare}) => ({id,side,visual,initialSquare,
    square:initialSquare, hasMoved:false, ...(side === observer ? {power:view.ownOriginalPowers?.[id] ??
      view.pieces.find(unit=>unit.id===id)?.power} : {})}));
  const opening: PublicState = {...view, pieces:shown, history:[], lastMove:undefined, enPassant:undefined, ownKingInCheck:checkAt(0)};
  let previous = opening;
  if (opening.ownKingInCheck !== undefined && !movementOnly) memory = observePublicTurn(memory, opening, opening, observer);
  for(const [index,move] of view.history.entries()) {
    if(performance.now()>=deadline) break;
    const moved = previous.pieces.find(piece => piece.id === move.pieceId || same(piece.square, move.from));
    const ply = index + 1;
    const enPassant = moved && (move.doublePawnAdvance || view.enPassant?.pawnId === moved.id && ply === view.history.length)
      ? enPassantAfter({...moved,power:'pawn'},move.to) : undefined;
    const pieces = previous.pieces.flatMap(piece => {
      if (piece.id === move.capturedPieceId) return [];
      if (piece === moved) return [{...piece,square:move.to,hasMoved:true,
        ...(piece.side === observer && move.promotion ? {power:move.promotion} : {})}];
      if (move.isCastling && piece.square.row === move.from.row && piece.square.col === (move.to.col === 6 ? 7 : 0)) {
        return [{...piece,hasMoved:true,square:{row:piece.square.row,col:move.to.col===6?5:3}}];
      }
      return [piece];
    });
    const current = {...view,pieces,history:view.history.slice(0,ply),lastMove:move,enPassant,ownKingInCheck:checkAt(ply)};
    memory = observePublicTurn(memory, previous, current, observer,movementOnly);
    previous = current;
  }
  return memory;
}

/** The opponent-observable movement subset, independent of either private map. */
export function publicMovementMemory(view:PublicState, mover:Side, deadline:number) {
  const roster=view.roster?.filter(piece=>piece.side===mover);
  if(roster?.length!==16) return;
  const memory=replayBeliefMemory({...view,ownOriginalPowers:undefined,ownCheckHistory:undefined,ownKingInCheck:undefined},
    other(mover),roster,undefined,true,deadline);
  if(memory.ply===view.history.length) return memory;
}

export function observePublicMovement(memory:BeliefMemory, previous:PublicState, next:PublicState, mover:Side) {
  return observePublicTurn(memory,previous,next,other(mover),true);
}

/** Incorporates only public evidence; it never turns a belief into engine ground truth. */
export function updateBeliefs(previousBeliefs:BeliefState, previous:PublicState, current:PublicState):BeliefState {
  const {memory, observer} = previousBeliefs;
  if (!memory) return updateLegacyBeliefs(previousBeliefs,previous,current);
  if (memory.ply === current.history.length) return previousBeliefs;
  const roster = (current.roster ?? previous.roster)?.filter(piece => piece.side !== observer);
  const next = memory.ply === previous.history.length && current.history.length === memory.ply + 1
    ? observePublicTurn(memory, previous, current, observer)
    : roster ? replayBeliefMemory(current, observer, roster, memory) : memory;
  const promotions = current.promotionsCount[other(observer)];
  const projected = beliefFromMemory(next, observer, promotions);
  if (Object.values(next.pieces).some(piece => !piece.mask) || !Object.values(projected.probabilities ?? {})
    .some(distribution => Object.values(distribution).some(probability => probability > 0))) {
    const reconstructed = roster ? replayBeliefMemory(current, observer, roster, memory) : next;
    return beliefFromMemory({...reconstructed,recovery:'Contradiction detected; reconstructed from public history'},observer,promotions);
  }
  return projected;
}

function updateLegacyBeliefs(previousBeliefs:BeliefState, previous:PublicState, current:PublicState):BeliefState {
  const next:Record<string,Power[]> = Object.fromEntries(Object.entries(previousBeliefs).filter(([id,candidates])=>Array.isArray(candidates)).map(([id,candidates])=>[id,[...(candidates as Power[])]]));
  const probabilities:Record<string,BeliefDistribution>=Object.fromEntries(Object.entries(previousBeliefs.probabilities??{}).map(([id,distribution])=>[id,{...distribution}]));
  const observations={...(previousBeliefs.observations??{})};
  let promotionsCount=previousBeliefs.promotionsCount;
  const move=current.lastMove; if(!move) return Object.assign(next,{promotionsCount:previousBeliefs.promotionsCount,observer:previousBeliefs.observer,probabilities,observations}) as BeliefState;
  const moved=previous.pieces.find(piece=>same(piece.square,move.from));
  if(moved?.side===other(previousBeliefs.observer)){
    const candidates=next[moved.id] ?? allPowers;
    const compatible=allPowers.filter(power=>movementShape(power,move.from,move.to,previous,moved.side)
      &&(power!=='pawn'||(move.promotion||move.to.row!==rank(other(moved.side)))
        &&(power!=='pawn'||move.isEnPassant||!previous.enPassant||!same(move.to,previous.enPassant.target)||move.from.col===move.to.col)));
    const observed=candidates.filter(power=>compatible.includes(power));
    next[moved.id]=observed.length?observed:compatible;
    const oldDistribution=probabilities[moved.id];
    const updated:BeliefDistribution={};
    const observedCapture=!!previous.pieces.find(piece=>same(piece.square,move.to)&&piece.side===previousBeliefs.observer);
    for(const power of next[moved.id]) {
      const likelihood=!observedCapture&&!current.ownKingInCheck&&hasTacticalAlternative(power,moved,previous)?0.8:1;
      updated[power]=Math.max(0.0001,oldDistribution?.[power]??standardCapacity[power]/16)*likelihood;
    }
    probabilities[moved.id]=normaliseDistribution(updated);
    observations[moved.id]=(observations[moved.id]??0)+1;
    if(move.isEnPassant||current.enPassant?.pawnId===moved.id) { next[moved.id]=['pawn']; probabilities[moved.id]={pawn:1}; }
    if(move.isCastling){
      next[moved.id]=['king'];
      probabilities[moved.id]={king:1};
      const rookFrom={row:move.from.row,col:move.to.col===6?7:0}; const rook=previous.pieces.find(piece=>same(piece.square,rookFrom)); if(rook) { next[rook.id]=['rook']; probabilities[rook.id]={rook:1}; }
    }
    if(move.promotion){next[moved.id]=[move.promotion]; probabilities[moved.id]={[move.promotion]:1};}
  }
  const observer=previousBeliefs.observer;
  if(current.ownKingInCheck!==undefined) {
    const board=worldFromPublic(current);
    const ownRoyal=current.pieces.find(piece=>piece.side===observer&&piece.power==='king');
    if(ownRoyal) {
      const threats=board.pieces.filter(piece=>piece.side!==observer).map(piece=>{
        const available=next[piece.id]??allPowers;
        const checking=available.filter(power=>attacksFrom(board,{...piece,power},ownRoyal.square));
        return {id:piece.id,available,checking};
      }).filter(entry=>entry.checking.length);
      for(const {id,available,checking} of threats) {
        const supported=current.ownKingInCheck?(threats.length===1?checking:available):
          available.filter(power=>!checking.includes(power));
        if(!supported.length||supported.length===available.length) continue;
        next[id]=supported;
        probabilities[id]=normaliseDistribution(Object.fromEntries(supported.map(power=>
          [power,probabilities[id]?.[power]??standardCapacity[power]])));
      }
    }
  }
  const promoted=new Set(current.history.flatMap(item=>item.promotion&&item.pieceId?[item.pieceId]:[]));
  const roster=Object.entries(next).map(([id,powers])=>({id,powers:promoted.has(id)?['pawn' as const]:powers}));
  if(roster.length===16&&fitsDistribution(roster)) {
    const supportedByMask=new Map<number,Power[]>();
    for(const unit of roster) {
      if(promoted.has(unit.id)||unit.powers.length===1) continue;
      // Identical initial-power constraints are interchangeable in the roster matching.
      const mask=unit.powers.reduce((bits,power)=>bits|(1<<powerIndex[power]),0);
      let supported=supportedByMask.get(mask);
      if(!supported) {
        supported=unit.powers.filter(power=>fitsDistribution(roster,unit.id,power));
        supportedByMask.set(mask,supported);
      }
      next[unit.id]=supported;
      probabilities[unit.id]=normaliseDistribution(Object.fromEntries(supported.map(power=>
        [power,probabilities[unit.id]?.[power]??standardCapacity[power]])));
    }
  }
  promotionsCount=current.promotionsCount[other(previousBeliefs.observer)];
  return Object.assign(next,{promotionsCount,observer:previousBeliefs.observer,probabilities,observations}) as unknown as BeliefState;
}

/** Bipartite matching preserves every power supported by some full initial distribution. */
function fitsDistribution(roster:Array<{id:string;powers:Power[]}>,fixedId?:string,fixedPower?:Power):boolean {
  const slots=new Int8Array(powers.length).fill(-1);
  const masks=roster.map(unit=>(unit.id===fixedId?[fixedPower!]:unit.powers)
    .reduce((mask,power)=>mask|inventorySlots[power],0));
  let seen=0;
  const place=(piece:number):boolean=>{
    let open=masks[piece]&~seen;
    while(open) {
      const slot=open&-open;
      open^=slot;
      if(seen&slot) continue;
      seen|=slot;
      const index=31-Math.clz32(slot);
      if(slots[index]<0||place(slots[index])) {
        slots[index]=piece;
        return true;
      }
    }
    return false;
  };
  return masks.every((_,index)=>{seen=0;return place(index);});
}
const inventorySlots:Record<Power,number>={pawn:0,knight:0,bishop:0,rook:0,queen:0,king:0};
powers.forEach((power,index)=>{inventorySlots[power]|=1<<index;});

function normaliseDistribution(distribution:BeliefDistribution):BeliefDistribution {
  const total=Object.values(distribution).reduce((sum,weight)=>sum+(weight??0),0);
  if(!total)return distribution;
  return Object.fromEntries(Object.entries(distribution).map(([power,weight])=>[power,(weight??0)/total])) as BeliefDistribution;
}

function worldFromPublic(publicState:PublicState):GameState {
  return {pieces:publicState.pieces.map(piece=>({...piece,power:piece.power ?? 'pawn'})),turn:publicState.turn,lastMove:publicState.lastMove,history:publicState.history,castling:{...freshCastling(),...publicState.castling},enPassant:publicState.enPassant,status:'playing',moveNumber:publicState.moveNumber,promotionsCount:publicState.promotionsCount};
}

function reconstructHistory(world:GameState,observer:Side):GameState {
  const firstMove=new Map<string,number>();
  world.history.forEach((move,index)=>{
    if(move.pieceId&&!firstMove.has(move.pieceId)) firstMove.set(move.pieceId,index);
  });
  const rightsAt=(pieces:Piece[],ply:number):CastlingRights=>{
    const rights=freshCastling();
    for(const side of ['white','black'] as const) {
      const eligible=(power:Power,col:number)=>pieces.some(piece=>piece.side===side&&piece.power===power
        &&piece.initialSquare.row===rank(side)&&piece.initialSquare.col===col
        &&same(piece.square,piece.initialSquare)
        &&(firstMove.has(piece.id)?firstMove.get(piece.id)!>=ply:!piece.hasMoved));
      const own=side===observer?world.castling[side]:undefined;
      const king=eligible('king',4);
      rights[side]={kingSide:king&&eligible('rook',7)&&(own?.kingSide??true),
        queenSide:king&&eligible('rook',0)&&(own?.queenSide??true)};
    }
    return rights;
  };
  const current={...world,castling:rightsAt(world.pieces,world.history.length)};
  const positionCounts:Record<string,number>={};
  let previous=current, halfMoveClock=0, recordPositions=true;
  for(let ply=world.history.length;ply>=0;ply--) {
    if(recordPositions) {
      const hash=positionHash(previous);
      positionCounts[hash]=(positionCounts[hash]??0)+1;
    }
    if(!ply) break;
    const move=world.history[ply-1];
    const moved=move.pieceId?previous.pieces.find(piece=>piece.id===move.pieceId):at(previous,move.to);
    if(move.capturedPieceId||move.promotion||move.isEnPassant||!moved||moved.power==='pawn') break;
    halfMoveClock++;
    if(move.isCastling) recordPositions=false;
    const pieces=previous.pieces.map(piece=>piece.id===moved.id?{...piece,square:move.from,hasMoved:(firstMove.get(piece.id)??ply-1)<ply-1}:piece);
    const prior=world.history[ply-2];
    const priorMover=prior?.pieceId?pieces.find(piece=>piece.id===prior.pieceId):undefined;
    const castling=rightsAt(pieces,ply-1);
    if(firstMove.get(moved.id)===ply-1&&moved.initialSquare.row===rank(moved.side)&&same(move.from,moved.initialSquare)) {
      const home=rank(moved.side);
      const eligible=(power:Power,col:number)=>pieces.some(piece=>piece.side===moved.side&&piece.power===power
        &&!piece.hasMoved&&same(piece.square,{row:home,col})&&same(piece.initialSquare,piece.square));
      if(eligible('king',4)&&(moved.power==='king'&&(eligible('rook',0)||eligible('rook',7))
        ||moved.power==='rook'&&(move.from.col===0||move.from.col===7))) recordPositions=false;
    }
    previous={...previous,pieces,castling,turn:other(previous.turn),
      enPassant:prior&&priorMover?enPassantAfter({...priorMover,square:prior.from},prior.to):undefined};
  }
  return {...current,positionCounts,halfMoveClock};
}

function weightedOrder(options:Power[],pieceId:string,beliefs:BeliefState,random:RandomSource):Power[] {
  const distribution=beliefs.probabilities?.[pieceId];
  return options.map(power=>({
    power,
    priority:-Math.log(Math.max(Number.MIN_VALUE,random()))/(distribution?.[power]??standardCapacity[power]/16),
  })).sort((a,b)=>a.priority-b.priority).map(option=>option.power);
}

type Particle=Record<string,Power>;
export type BeliefPosterior={particles:Particle[]};
type BeliefWork={inferenceMs:number; samplingMs:number; states?:number; approximation?:string; method?:string};

function beliefWorlds(publicState:PublicState, beliefs:BeliefState, count:number, random:RandomSource,
  deadline:number, posterior?:BeliefPosterior, stopBeforeReconstruction=false, work?:BeliefWork) {
  const started=performance.now();
  const memory=beliefs.memory!;
  const base=worldFromPublic(publicState);
  const constraints:Record<string,number>={};
  for (const [id,piece] of Object.entries(memory.pieces)) {
    const visible=publicState.pieces.find(unit=>unit.id===id);
    const allowed=beliefs[id];
    const currentMask=visible?.power ? powerBit(visible.power) : Array.isArray(allowed)
      ? allowed.reduce((mask,power)=>mask|powerBit(power),0) : allPowerMask;
    if (piece.promotion) constraints[id]=currentMask&powerBit(piece.promotion.power) ? powerBit('pawn') : 0;
    else constraints[id]=currentMask;
  }
  // State-count bounds contain normal work. A separate short wall cap can
  // expire during browser scheduling before even the factorized proposal.
  const inference=inferMemory(memory,constraints,deadline);
  const sampledAt=performance.now();
  const worlds:GameState[]=[];
  const particles:Particle[]=[];
  const restored=new Map<string,GameState>();
  const countLimit=posterior&&base.pieces.filter(piece=>piece.side!==beliefs.observer)
    .every(piece=>Array.isArray(beliefs[piece.id])&&(beliefs[piece.id] as Power[]).length===1) ? 1 : count;
  for (let attempts=0; attempts<count*24 && worlds.length<countLimit && performance.now()<deadline; attempts++) {
    const assignment=inference.model.sample(random);
    if (!assignment) break;
    if (inference.method!=='exact'&&!matchesEvents(assignment,inference.clauses)) continue;
    const pieces=base.pieces.map(piece=>assignment[piece.id]?
      {...piece,power:memory.pieces[piece.id].promotion?.power??assignment[piece.id]} : piece);
    const world={...base,pieces};
    if (publicState.ownKingInCheck!==undefined && inCheck(world,beliefs.observer)!==publicState.ownKingInCheck) continue;
    if (publicState.turn===beliefs.observer && publicState.lastMove?.pieceId &&
      memory.pieces[publicState.lastMove.pieceId] && inCheck(world,other(beliefs.observer))) continue;
    if (stopBeforeReconstruction && performance.now()>=deadline) break;
    const signature=pieces.map(piece=>piece.power).join('/');
    let position=restored.get(signature);
    if (!position) {
      position=reconstructHistory(world,beliefs.observer);
      restored.set(signature,position);
    }
    worlds.push(position);
    particles.push(assignment);
  }
  if (posterior) posterior.particles=particles;
  if (work) {
    work.inferenceMs=sampledAt-started;
    work.samplingMs=performance.now()-sampledAt;
    work.states=inference.model.states;
    work.approximation=inference.model.limitReason??inference.approximation;
    work.method=inference.method;
  }
  return worlds;
}

/** Completes hidden powers subject to candidate sets and per-side global capacities. */
export function sampledWorlds(publicState:PublicState, beliefs:BeliefState, count=2, random:RandomSource=secureRandom,
  deadline=Infinity,posterior?:BeliefPosterior,stopBeforeReconstruction=false,work?:BeliefWork):GameState[] {
  if (beliefs.memory?.ply===publicState.history.length) {
    return beliefWorlds(publicState,beliefs,count,random,deadline,posterior,stopBeforeReconstruction,work);
  }
  if (beliefs.memory && publicState.roster) {
    const roster=publicState.roster.filter(piece=>piece.side!==beliefs.observer);
    const restored=replayBeliefMemory(publicState,beliefs.observer,roster,beliefs.memory);
    const revised=beliefFromMemory(restored,beliefs.observer,beliefs.promotionsCount);
    return beliefWorlds(publicState,revised,count,random,deadline,posterior,stopBeforeReconstruction,work);
  }
  const hidden=publicState.pieces.filter(piece=>piece.power===undefined);
  const base=worldFromPublic(publicState);
  if(!hidden.length) return [reconstructHistory(base,beliefs.observer)];
  const hiddenSide=other(beliefs.observer), limits={...standardCapacity};
  const promotions=new Map<string,Power>();
  for(const move of publicState.history) {
    if(move.promotion&&move.pieceId&&Array.isArray(beliefs[move.pieceId])) {
      promotions.set(move.pieceId,move.promotion);
      limits.pawn-=1;
      limits[move.promotion]+=1;
    }
    const captured=move.capturedPieceId?beliefs[move.capturedPieceId]:undefined;
    if(Array.isArray(captured)&&captured.length===1) limits[captured[0]]-=1;
  }
  const known={pawn:0,knight:0,bishop:0,rook:0,queen:0,king:0};
  for(const piece of publicState.pieces) if(piece.side===hiddenSide&&piece.power) known[piece.power]+=1;
  const constraints=hidden.map(piece=>{
    const options=beliefs[piece.id];
    const forced=publicState.enPassant?.pawnId===piece.id?'pawn':promotions.get(piece.id);
    return {id:piece.id,powers:forced?[forced]:Array.isArray(options)&&options.length?options:allPowers};
  });
  const sampleLimit=posterior&&(hidden.length===1||constraints.every(item=>item.powers.length===1))?1:count;
  const roster=Object.entries(beliefs).flatMap(([id,available])=>Array.isArray(available)
    ?[{id,powers:promotions.has(id)?['pawn' as const]:available}]:[]);
  const worlds:GameState[]=[];
  const nextParticles:Particle[]=[];
  const seen=new Set<string>();
  const accept=(assignment:Particle,allowDuplicate:boolean):boolean=>{
    const signature=constraints.map(({id})=>assignment[id]).join('/');
    if(!allowDuplicate&&seen.has(signature)) return false;
    if(roster.length===16&&publicState.pieces.length<32&&!fitsDistribution(roster.map(unit=>{
      const fixed=promotions.has(unit.id)?'pawn':assignment[unit.id]??publicState.pieces.find(piece=>piece.id===unit.id)?.power;
      return fixed?{id:unit.id,powers:[fixed]}:unit;
    }))) return false;
    const world={...base,pieces:base.pieces.map(piece=>assignment[piece.id]?{...piece,power:assignment[piece.id]}:piece)};
    if(publicState.ownKingInCheck!==undefined&&inCheck(world,beliefs.observer)!==publicState.ownKingInCheck) return false;
    if(publicState.turn===beliefs.observer&&publicState.lastMove?.pieceId&&
      world.pieces.some(piece=>piece.id===publicState.lastMove?.pieceId&&piece.side===hiddenSide)&&inCheck(world,hiddenSide)) return false;
    seen.add(signature);
    worlds.push(world);
    nextParticles.push(assignment);
    return true;
  };
  // Preserve one valid particle between turns. Fresh samples keep behavioral priors and diversity responsive.
  if(posterior&&sampleLimit>1) for(const particle of posterior.particles) {
    if(performance.now()>=deadline) break;
    const used={...known}, assignment:Particle={};
    if(constraints.every(({id,powers})=>{
      const power=promotions.get(id)??particle[id];
      if(!powers.includes(power)||++used[power]>limits[power]) return false;
      assignment[id]=power;
      return true;
    })&&used.king===1&&accept(assignment,false)) break;
  }
  for(let attempt=0;attempt<count*20&&worlds.length<sampleLimit&&performance.now()<deadline;attempt++){
    const used={...known}, assignment:Record<string,Power>={};
    const candidates=shuffle(constraints,random).map(piece=>{
      return {id:piece.id, powers:weightedOrder(piece.powers,piece.id,beliefs,random)};
    }).sort((a,b)=>a.powers.length-b.powers.length);
    let remaining=512;
    const assign=(index:number):boolean=>{
      if(index===candidates.length) return used.king===1;
      if(--remaining<0||(!used.king&&!candidates.slice(index).some(candidate=>candidate.powers.includes('king')))) return false;
      const {id,powers}=candidates[index];
      for(const power of powers){
        if(used[power]>=limits[power]) continue;
        assignment[id]=power;
        used[power]+=1;
        if(assign(index+1)) return true;
        used[power]-=1;
        delete assignment[id];
      }
      return false;
    };
    if(!assign(0)) continue;
    accept(assignment,!posterior||attempt>=count*3||constraints.every(item=>item.powers.length===1));
  }
  if(posterior) posterior.particles=nextParticles;
  const reconstructed=new Map<string,GameState>();
  const restoredWorlds:GameState[]=[];
  for(const [index,world] of worlds.entries()) {
    if(stopBeforeReconstruction&&performance.now()>=deadline) break;
    const signature=constraints.map(({id})=>nextParticles[index][id]).join('/');
    const cached=reconstructed.get(signature);
    if(cached) {restoredWorlds.push(cached);continue;}
    const restored=reconstructHistory(world,beliefs.observer);
    reconstructed.set(signature,restored);
    restoredWorlds.push(restored);
  }
  return restoredWorlds;
}

const makePst=(power:Power,endgame:boolean)=>Array.from({length:64},(_,index)=>{const row=Math.floor(index/8),col=index%8,center=3.5-Math.max(Math.abs(3.5-row),Math.abs(3.5-col));if(power==='pawn')return (7-row)*(endgame?7:4)+Math.max(0,3-Math.abs(3.5-col));if(power==='knight')return center*(endgame?9:6)-Math.abs(row-3.5)*(endgame?1:2);if(power==='bishop')return center*(endgame?6:4)+(row===col||row+col===7?3:0);if(power==='rook')return (7-row)*(endgame?2:1)+(col===0||col===7?0:2);if(power==='queen')return center*(endgame?3:2);return endgame?center*8:((row>=6?8:0)-Math.max(0,center)*2);});
const pstMid:Record<Power,number[]>=Object.fromEntries((['pawn','knight','bishop','rook','queen','king'] as Power[]).map(power=>[power,makePst(power,false)])) as Record<Power,number[]>;
const pstEnd:Record<Power,number[]>=Object.fromEntries((['pawn','knight','bishop','rook','queen','king'] as Power[]).map(power=>[power,makePst(power,true)])) as Record<Power,number[]>;
const phaseWeight:Record<Power,number>={pawn:0,knight:1,bishop:1,rook:2,queen:4,king:0};
function gamePhase(state:GameState){return Math.min(1,positionSummary(state).phase/24);}
function mobilityScore(state:GameState,side:Side){const weights:Record<Power,number>={pawn:1,knight:2,bishop:3,rook:3,queen:4,king:1};return state.pieces.filter(piece=>piece.side===side).reduce((sum,piece)=>sum+pseudo(state,piece).length*weights[piece.power],0);}
function kingSafety(state:GameState,side:Side,phase:number){
  const board=boardIndex(state), king=board[side];
  if(!king) return 0;
  const row=king.square.row+direction(side);
  if(row<0||row>7) return 0;
  let shield=0;
  for(let col=Math.max(0,king.square.col-1);col<=Math.min(7,king.square.col+1);col++) {
    const piece=board.occupants[row*8+col];
    if(piece?.side===side&&piece.power==='pawn') shield+=8;
  }
  return shield*phase;
}

const centerDistance=(square:Square)=>Math.max(Math.abs(3.5-square.row),Math.abs(3.5-square.col));
const chebyshev=(a:Square,b:Square)=>Math.max(Math.abs(a.row-b.row),Math.abs(a.col-b.col));
function materialEdge(state:GameState,forSide:Side){return positionSummary(state).material*(forSide==='black'?1:-1);}
/** Area reachable without crossing the mating side's current attack lines. */
function kingRegion(state:GameState,king:Piece,attacker:Side):number {
  const board={...state,pieces:state.pieces.filter(piece=>piece.id!==king.id)};
  const queue=[king.square], visited=new Set([key(king.square)]);
  for(let i=0;i<queue.length;i++) {
    const square=queue[i];
    for(const delta of [...diagonals,...orthogonals]) {
      const next={row:square.row+delta.row,col:square.col+delta.col}, id=key(next);
      if(!inside(next)||visited.has(id)) continue;
      visited.add(id);
      if(!at(board,next)&&!isAttacked(board,next,attacker)) queue.push(next);
    }
  }
  return queue.length;
}

function mopUpBonus(state:GameState,forSide:Side){
  const edge=materialEdge(state,forSide);
  const pieceCount=state.pieces.length;
  // Activate once we have a clear material advantage; the scale below already tapers by piece count
  if(edge<400||pieceCount>12) return 0;
  const enemy=other(forSide),myKing=royal(state,forSide),theirKing=royal(state,enemy);
  if(!myKing||!theirKing) return 0;
  const scale=Math.min(2.8, Math.max(0.55, (edge-200)/650) * (pieceCount<=6 ? 2.2 : pieceCount<=8 ? 1.7 : pieceCount<=12 ? 1.2 : 0.9));
  let bonus=centerDistance(theirKing.square)*28*scale; // push to edge harder
  // Bishop corner trapping
  for(const piece of state.pieces)if(piece.side===forSide&&piece.power==='bishop'){
    const light=(piece.square.row+piece.square.col)%2===0;
    const corners:Square[]=light?[{row:0,col:0},{row:7,col:7}]:[{row:0,col:7},{row:7,col:0}];
    bonus+=(7-Math.min(...corners.map(c=>chebyshev(theirKing.square,c))))*5*scale;
  }
  // Bring our king closer and reduce enemy king mobility aggressively
  bonus+=(7-chebyshev(myKing.square,theirKing.square))*20*scale;
  const enemyKingMoves=legalMoves(state,theirKing).length;
  bonus+=(8-enemyKingMoves)*20*scale;
  if(pieceCount<=6) bonus+=(64-kingRegion(state,theirKing,forSide))*5
    +(7-chebyshev(myKing.square,theirKing.square))*42;
  // Reward every one of our pieces that is close to the enemy king (forces coordination)
  for(const piece of state.pieces){
    if(piece.side!==forSide||piece.power==='king') continue;
    const dist=chebyshev(piece.square,theirKing.square);
    if(dist<=3) bonus+=(4-dist)*6*scale;
  }
  return bonus;
}
/** Penalize leaving our own pieces adjacent to enemy king when unprotected. */
function kingRadiusExposurePenalty(state:GameState,forSide:Side){
  const enemy=other(forSide),theirKing=royal(state,enemy);
  if(!theirKing) return 0;
  const nearby=state.pieces.filter(piece=>piece.side===forSide&&chebyshev(piece.square,theirKing.square)===1);
  if(!nearby.length) return 0;
  let penalty=0;
  const theirKingMoves=legalMoves(state,theirKing);
  for(const piece of nearby){
    const defended=isAttacked(state,piece.square,forSide);
    const canCapture=theirKingMoves.some(square=>same(square,piece.square));
    if(canCapture&&!defended) penalty+=value[piece.power]*1.8;
  }
  return penalty;
}
/** Heavy penalty for opponent pieces that have infiltrated our half of the board (especially high-value ones). */
function infiltratorPenalty(state:GameState,forSide:Side):number{
  const enemy=other(forSide);
  const ourHome=forSide==='white'?[4,5,6,7]:[0,1,2,3]; // rows that belong more to us
  let penalty=0;
  for(const piece of state.pieces){
    if(piece.side!==enemy||piece.power==='king') continue;
    const advanced=ourHome.includes(piece.square.row);
    if(!advanced) continue;
    // Base infiltration cost scaled by power value
    const depthFactor=forSide==='white'?(piece.square.row-3.5):(3.5-piece.square.row);
    const base=value[piece.power]*0.32 + Math.max(0,depthFactor)*35;
    // Extra if the infiltrator is currently safe (not under attack) – forces us to eliminate it
    const underFire=isAttacked(state,piece.square,forSide);
    penalty+=underFire?base*0.55:base*1.25;
  }
  return penalty;
}
/** Bonus for attacking high-value enemy pieces (encourages active defence). */
function attackPressure(state:GameState,forSide:Side):number{
  const enemy=other(forSide);
  let pressure=0;
  for(const piece of state.pieces){
    if(piece.side!==enemy||piece.power==='king') continue;
    if(isAttacked(state,piece.square,forSide)){
      const defended=isAttacked(state,piece.square,enemy);
      // Prefer attacking undefended high-value pieces hardest
      pressure+=value[piece.power]*(defended?0.12:0.35);
    }
  }
  return pressure;
}
function promotionUrgency(state:GameState,forSide:Side):number {
  const enemy=other(forSide), step=direction(forSide);
  const phaseScale=1-gamePhase(state)*0.55;
  let score=0, fastest=Infinity;
  for(const piece of state.pieces.filter(piece=>piece.side===forSide&&piece.power==='pawn')) {
    const distance=Math.abs(rank(enemy)-piece.square.row);
    if(distance>4||distance===0) continue;
    const advances=legalMoves(state,piece);
    let fastestRoute=Infinity;
    for(const first of advances) {
      const after=simulate(state,piece,first);
      let moves=1;
      for(let row=first.row;;row+=step) {
        const square={row,col:first.col};
        if(row!==first.row) {
          if(at(after,square)) { moves=Infinity; break; }
          moves++;
        }
        if(isAttacked(after,square,enemy)) moves+=isAttacked(after,square,forSide)?1:3;
        if(row===rank(enemy)) break;
      }
      fastestRoute=Math.min(fastestRoute,moves);
    }
    fastest=Math.min(fastest,fastestRoute);
    score+=Math.max(0,6-fastestRoute)**2*9;
  }
  // Both sides are evaluated with the same clock, so a rival about to queen cancels the bonus.
  return (score+Math.max(0,5-fastest)*18+(fastest===1&&state.turn===forSide?45:0))*phaseScale;
}
const DRAW_SCORE=0;
const MATE_SCORE=1000000;

export function evaluateChampion(state:GameState,forSide:Side='black',full=true):number {
  if(state.status==='over')return state.winner?(state.winner===forSide?MATE_SCORE:-MATE_SCORE):DRAW_SCORE;
  const enemy=other(forSide), phase=gamePhase(state), summary=positionSummary(state);
  const sign=forSide==='black'?1:-1;
  let score=(summary.material+summary.mid*phase+summary.end*(1-phase))*sign;
  for(const piece of state.pieces){
    const sign=piece.side===forSide?1:-1;
    if(piece.power==='king'||!full&&piece.side!==state.turn) continue;
    const attacked=isAttacked(state,piece.square,other(piece.side)), defended=attacked&&isAttacked(state,piece.square,piece.side);
    // Stronger hanging-piece logic: almost full value loss when hanging, extra for high-value
    if(attacked&&!defended){
      const hangFactor=piece.power==='queen'||piece.power==='rook'?1.05:0.92;
      score-=sign*value[piece.power]*hangFactor;
    }
  }
  // More aggressive check rewards / penalties
  if(inCheck(state,enemy)) score+=40+Math.round(phase*45);
  if(inCheck(state,forSide)) score-=55+Math.round(phase*45);
  if(full) score+=(mobilityScore(state,forSide)-mobilityScore(state,enemy))*((phase*2.2+1)/3);
  score+=kingSafety(state,forSide,phase)-kingSafety(state,enemy,phase);
  score+=mopUpBonus(state,forSide)-mopUpBonus(state,enemy);
  score-=kingRadiusExposurePenalty(state,forSide);
  score+=kingRadiusExposurePenalty(state,enemy)*0.7;
  // Core new terms for the reported problems
  if(full) {
    score-=infiltratorPenalty(state,forSide);
    score+=infiltratorPenalty(state,enemy)*0.85;
    score+=attackPressure(state,forSide)-attackPressure(state,enemy)*0.7;
  }
  score+=promotionUrgency(state,forSide)-promotionUrgency(state,enemy);
  // A draw is especially costly while ahead: avoid shuffling into the 50-move/repetition boundary.
  const edge=materialEdge(state,forSide);
  if(Math.abs(edge)>=350) {
    const repetition=state.positionCounts?.[positionHash(state)]??0;
    score-=Math.sign(edge)*(Math.max(0,(state.halfMoveClock??0)-70)*6+(repetition>=2?160:0));
  }
  return score;
}

const zobristTable=new Int32Array(2*64*6+64);let zobristSeed=0x6d2b79f5;for(let index=0;index<zobristTable.length;index+=1){zobristSeed|=0;zobristSeed=(zobristSeed+0x6d2b79f5)|0;let value=zobristSeed;value=Math.imul(value^(value>>>15),1|value);value^=value+Math.imul(value^(value>>>7),61|value);zobristTable[index]=value^(value>>>14);}
const powerIndex:Record<Power,number>={pawn:0,knight:1,bishop:2,rook:3,queen:4,king:5};
type PositionSummary={placement:string;hash:number;material:number;phase:number;mid:number;end:number};
function editSummary(summary:PositionSummary,piece:Piece,delta:number) {
  const index=squareIndex(piece.square), white=piece.side==='white', power=piece.power;
  const tableIndex=(white?56-(index&56)+(index&7):index);
  const sign=white?-delta:delta;
  summary.material+=sign*value[power];
  summary.phase+=delta*phaseWeight[power];
  summary.mid+=sign*pstMid[power][tableIndex];
  summary.end+=sign*pstEnd[power][tableIndex];
  summary.hash^=zobristTable[((white?0:1)*64+index)*6+powerIndex[power]];
  const spentPawnDouble=power==='pawn'&&piece.hasMoved&&piece.square.row===(white?6:1);
  if(spentPawnDouble) summary.hash^=zobristTable[768+index];
  const mark=delta<0?'.':spentPawnDouble?(white?'O':'P'):String.fromCharCode(65+powerIndex[power]+(white?0:6));
  summary.placement=summary.placement.slice(0,index)+mark+summary.placement.slice(index+1);
}
function positionSummary(state:GameState):PositionSummary {
  const board=boardIndex(state);
  if(!board.summary) {
    board.summary={placement:'.'.repeat(64),hash:0,material:0,phase:0,mid:0,end:0};
    for(const piece of state.pieces) editSummary(board.summary,piece,1);
  }
  return board.summary;
}
export function zobristHash(state:GameState):number {
  let hash=positionSummary(state).hash^(state.turn==='white'?0x9e3779b9:0x85ebca6b);
  const rights=effectiveRights(state), ep=effectiveEnPassant(state);
  hash^=Math.imul(rights,0x45d9f3b);
  if(ep) hash^=zobristTable[768+squareIndex(ep)];
  return hash;
}
export type SearchTelemetry = { nodes:number; ttHits:number; ttStores:number; quiescenceNodes:number };
type SearchEntry={depth:number;score:number;bound:'exact'|'lower'|'upper';move:string};
type SearchContext = { deadline: number; table: Map<string, SearchEntry>; timedOut: boolean; aiSide: Side; killers: Map<number,string[]>; history: Map<string,number>; telemetry?:SearchTelemetry; drawValue?:number; quietChecks?:boolean; fullLeafEvaluation?:boolean; pvs?:boolean };
const MAX_SEARCH_ENTRIES=8192;
export const AI_SEARCH_TIME_BUDGET_MS=1800;
export const AI_SEARCH_GRACE_MS=45;
export const AI_WORKER_TRANSPORT_MS=70;
const DIRECT_SEARCH_TIME_BUDGET_MS=250;
const QUIESCENCE_DEPTH=4;
const MATE_TT_THRESHOLD=MATE_SCORE-10000;
function terminalScore(state:GameState,aiSide:Side,ply:number,drawValue=DRAW_SCORE){if(state.status==='over')return state.winner?(state.winner===aiSide?MATE_SCORE-ply:-MATE_SCORE+ply):drawValue;return undefined;}
function rootDrawValue(state:GameState,side:Side) {
  const edge=materialEdge(state,side);
  return Math.abs(edge)<300?0:-Math.sign(edge)*Math.min(180,Math.abs(edge)*0.2);
}
function restoreTtScore(score:number,ply:number){return score>=MATE_TT_THRESHOLD?score-ply:score<=-MATE_TT_THRESHOLD?score+ply:score;}
function storeTtScore(score:number,ply:number){return score>=MATE_TT_THRESHOLD?score+ply:score<=-MATE_TT_THRESHOLD?score-ply:score;}
function isCaptureMove(state:GameState,move:Move):boolean{const target=at(state,move.to);return !!target&&target.side!==state.turn||!!enPassantTarget(state,at(state,move.from)!,move.to);}
function givesCheckAfter(state:GameState,move:Move):boolean{const moving=at(state,move.from);return !!moving&&attackedAfter(state,moving,move.to,other(state.turn),move.promotion);}
function quiescence(state:GameState,alpha:number,beta:number,aiSide:Side,depthGuard=8,context?:SearchContext,ply=0):number{
  if(context){context.telemetry??={nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0};context.telemetry.quiescenceNodes+=1;}
  const terminal=terminalScore(state,aiSide,ply,context?.drawValue);if(terminal!==undefined)return terminal;
  if(context&&performance.now()>=context.deadline){context.timedOut=true;return 0;}
  const maximizing=state.turn===aiSide, evading=inCheck(state,state.turn);
  if(ply===0&&!hasLegalMove(state)) return evading?(maximizing?-MATE_SCORE:MATE_SCORE):DRAW_SCORE;
  const standPat=evading?0:evaluateChampion(state,aiSide,context?.fullLeafEvaluation??state.pieces.length<=8);
  if(!evading){
    if(depthGuard<=0)return standPat;
    if(maximizing){if(standPat>=beta)return beta;alpha=Math.max(alpha,standPat);}else{if(standPat<=alpha)return alpha;beta=Math.min(beta,standPat);}
  }
  // Prioritise captures of high-value / infiltrating pieces and checks; when in check, every legal escape is a candidate
  const noisy:Move[]=[];
  const capturesOnly=!evading&&(context?.quietChecks===false||depthGuard!==QUIESCENCE_DEPTH||state.pieces.length>12);
  for(const piece of state.pieces) {
    if(piece.side!==state.turn) continue;
    for(const to of pseudo(state,piece,capturesOnly)) {
      const promotion=piece.power==='pawn'&&to.row===rank(other(piece.side));
      if(!capturesOnly&&!evading&&!promotion&&!at(state,to)&&!enPassantTarget(state,piece,to)&&
        !attackedAfter(state,piece,to,other(piece.side))) continue;
      if(!keepsKingSafe(state,piece,to)) continue;
      if(promotion) for(const power of promotionPowers) noisy.push({from:piece.square,to,promotion:power});
      else noisy.push({from:piece.square,to});
    }
  }
  const noisyMoves=noisy
    .map(move=>({move,order:moveOrderValue(state,move)}))
    .sort((a,b)=>b.order-a.order);
  if(!noisyMoves.length)return evading?(maximizing?-MATE_SCORE+ply:MATE_SCORE-ply):standPat;
  for(const {move} of noisyMoves) {
    if(context&&performance.now()>=context.deadline){context.timedOut=true;return 0;}
    const next=applySearchMove(state,move);
    const score=depthGuard<=-2
      ?terminalScore(next,aiSide,ply+1,context?.drawValue)??evaluateChampion(next,aiSide,context?.fullLeafEvaluation??next.pieces.length<=8)
      :quiescence(next,alpha,beta,aiSide,depthGuard-1,context,ply+1);
    if(context?.timedOut) return 0;
    if(maximizing){alpha=Math.max(alpha,score);if(alpha>=beta)break;}else{beta=Math.min(beta,score);if(beta<=alpha)break;}
  }
  return maximizing?alpha:beta;
}
export function moveKey(move:Move){return `${key(move.from)}-${key(move.to)}-${move.promotion??''}`;}
function moveOrderValue(state:GameState,move:Move,context?:SearchContext,ply=0):number {
  const moving=at(state,move.from);
  const captured=at(state,move.to)??(moving&&enPassantTarget(state,moving,move.to)?at(state,state.enPassant!.captureSquare):undefined);
  let score=0;
  if(captured&&moving){
    // MVV-LVA with extra weight on high-value targets and on captures inside our territory
    score=value[captured.power]*12 - value[moving.power];
    const ourTerritory=moving.side==='white'?captured.square.row>=4:captured.square.row<=3;
    if(ourTerritory) score+=value[captured.power]*4; // strongly prefer killing infiltrators
    if(captured.power==='queen'||captured.power==='rook') score+=800;
    if(!isAttacked(state,move.to,captured.side)) score+=250; // free/undefended capture: good regardless of guessed power
  }
  if(givesCheckAfter(state,move)) score+=6500;
  // Prefer moves that attack the enemy king more closely in endgames
  if(state.pieces.length<=8){
    const theirKing=royal(state,other(state.turn));
    if(theirKing&&moving){
      const before=chebyshev(moving.square,theirKing.square);
      const after=chebyshev(move.to,theirKing.square);
      if(after<before) score+=180*(before-after);
    }
  }
  if(context) {
    const id=moveKey(move);
    if(context.killers.get(ply)?.includes(id)) score+=4500;
    score+=context.history.get(id)??0;
  }
  return score;
}
function positionKey(state:GameState,extension:number,context:SearchContext){
  // Positions before the most recent irreversible move cannot recur.
  const reversible=state.halfMoveClock??0;
  const counts=reversible?Object.entries(state.positionCounts??{})
    .sort(([a],[b])=>a.localeCompare(b)).map(([hash,count])=>`${hash}:${count}`).join(';'):'';
  return `${positionHash(state)}|${extension}|${context.aiSide}|${context.drawValue??0}|${context.quietChecks!==false}|${context.fullLeafEvaluation}|${reversible}|${counts}`;
}

function createsTacticalThreat(before:GameState,after:GameState,move:Move):boolean {
  const piece=at(after,move.to);
  if(!piece||piece.power==='king'||piece.power==='pawn') return false;
  const targets=after.pieces.filter(target=>target.side!==piece.side&&value[target.power]>=value.knight);
  const attacked=targets.filter(target=>attacksFrom(after,piece,target.square));
  const former=at(before,move.from)!;
  if(attacked.length>=2&&attacked.some(target=>!attacksFrom(before,former,target.square))) return true;
  if(piece.power==='knight') return false;
  const board=boardIndex(after).occupants;
  return attacked.some(front=>{
    const dr=Math.sign(front.square.row-piece.square.row), dc=Math.sign(front.square.col-piece.square.col);
    for(let row=front.square.row+dr,col=front.square.col+dc;row>=0&&row<8&&col>=0&&col<8;row+=dr,col+=dc) {
      const target=board[row*8+col];
      if(target) return target.side!==piece.side&&value[target.power]>=value.knight;
    }
    return false;
  });
}

export function search(state:GameState,depth:number,alpha=-Infinity,beta=Infinity,context?:SearchContext,ply=0,extension=1):number {
  if(!context)context={deadline:performance.now()+DIRECT_SEARCH_TIME_BUDGET_MS,table:new Map(),timedOut:false,aiSide:'black',killers:new Map(),history:new Map(),telemetry:{nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0}};
  context.telemetry??={nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0};
  context.telemetry.nodes+=1;
  const aiSide=context.aiSide,terminal=terminalScore(state,aiSide,ply,context.drawValue);if(terminal!==undefined)return terminal;
  if(performance.now()>=context.deadline){context.timedOut=true;return 0;}
  if(depth<=0)return quiescence(state,alpha,beta,aiSide,QUIESCENCE_DEPTH,context,ply);
  alpha=Math.max(alpha,-MATE_SCORE+ply);
  beta=Math.min(beta,MATE_SCORE-ply);
  if(alpha>=beta) return alpha;
  const cacheKey=positionKey(state,extension,context), alphaStart=alpha, betaStart=beta;
  const cached=context.table.get(cacheKey);
  if(cached) {
    context.telemetry.ttHits++;
    const score=restoreTtScore(cached.score,ply);
    if(cached.depth>=depth&&(cached.bound==='exact'||cached.bound==='lower'&&score>=beta||cached.bound==='upper'&&score<=alpha)) return score;
  }
  const moves=allLegalMoves(state,state.turn)
    .map(move=>({move,order:cached?.move===moveKey(move)?1e7:moveOrderValue(state,move,context,ply)}))
    .sort((a,b)=>b.order-a.order);
  if(!moves.length)return inCheck(state,state.turn)?(state.turn===aiSide?-MATE_SCORE+ply:MATE_SCORE-ply):context.drawValue??DRAW_SCORE;
  const maximizing=state.turn===aiSide; let best=maximizing?-Infinity:Infinity,bestMove='',first=true;
  for(const {move} of moves){if(performance.now()>=context.deadline){context.timedOut=true;return 0;} const next=applySearchMove(state,move);
    const extend=depth===1&&extension>0&&!isCaptureMove(state,move)&&createsTacticalThreat(state,next,move)?1:0;
    const nextDepth=depth-1+extend;
    const scout=context.pvs!==false&&!first&&nextDepth>0&&beta-alpha>0.01&&(maximizing?Number.isFinite(alpha):Number.isFinite(beta));
    const probeAlpha=scout&&!maximizing?beta-0.01:alpha;
    const probeBeta=scout&&maximizing?alpha+0.01:beta;
    let score=search(next,nextDepth,probeAlpha,probeBeta,context,ply+1,extension-extend);
    if(scout&&!context.timedOut&&score>alpha&&score<beta) score=search(next,nextDepth,alpha,beta,context,ply+1,extension-extend);
    if(context.timedOut) return 0;
    first=false;
    if(maximizing?score>best:score<best) bestMove=moveKey(move);
    if(maximizing){best=Math.max(best,score);alpha=Math.max(alpha,best);}else{best=Math.min(best,score);beta=Math.min(beta,best);} if(beta<=alpha){if(context&&!isCaptureMove(state,move)){const id=moveKey(move),list=context.killers.get(ply)??[];if(!list.includes(id))context.killers.set(ply,[id,...list].slice(0,2));context.history.set(id,(context.history.get(id)??0)+depth*depth);}break;}
  }
  if(!context.timedOut&&(!cached||cached.depth<=depth)){
    if(!cached&&context.table.size>=MAX_SEARCH_ENTRIES) context.table.delete(context.table.keys().next().value!);
    context.table.set(cacheKey,{depth,score:storeTtScore(best,ply),move:bestMove,
      bound:best<=alphaStart?'upper':best>=betaStart?'lower':'exact'});
    context.telemetry.ttStores+=1;
  }
  return best;
}

function exchangeGain(captured:Piece|undefined,promotion:Power|undefined) {
  return (captured?value[captured.power]:0)+(promotion?value[promotion]-value.pawn:0);
}

/** Both sides can decline a losing exchange. Recompute lines after each capture. */
function recaptureGain(state:GameState,target:Square,depth:number,beta:number):number {
  const victim=at(state,target);
  if(!victim||victim.side===state.turn||depth===0) return 0;
  let best=0;
  const attackers=state.pieces.filter(piece=>piece.side===state.turn).sort((a,b)=>value[a.power]-value[b.power]);
  for(const attacker of attackers) {
    if(!attacksFrom(state,attacker,target)||!keepsKingSafe(state,attacker,target)) continue;
    for(const move of moveChoices(attacker,target)) {
      const next=simulate(state,attacker,target,move.promotion);
      if(victim.power==='king') return MATE_SCORE;
      const gain=exchangeGain(victim,move.promotion);
      if(gain<=best) continue;
      const reply={...next,turn:other(state.turn),enPassant:undefined};
      best=Math.max(best,gain-recaptureGain(reply,target,depth-1,gain-best));
      if(best>=beta) return best;
    }
  }
  return best;
}

/** Check every immediate reply before starting time-limited planning. */
function immediateReplyLoss(state:GameState,baseline=false,deadline=Infinity,progress?:{completed:boolean}):number {
  let worstLoss=0;
  const attackerSide=state.turn, defenderSide=other(attackerSide);
  for(const attacker of state.pieces){
    if(attacker.side!==attackerSide) continue;
    if(performance.now()>=deadline) {
      if(progress) progress.completed=false;
      return worstLoss;
    }
    for(const target of pseudo(state,attacker)){
      const captured=at(state,target)??(enPassantTarget(state,attacker,target)?at(state,state.enPassant!.captureSquare):undefined);
      for(const move of moveChoices(attacker,target)) {
        if(baseline&&move.promotion&&move.promotion!=='queen') continue;
        const checking=attackedAfter(state,attacker,target,defenderSide,move.promotion);
        if(!captured&&!move.promotion&&!checking||!keepsKingSafe(state,attacker,target)) continue;
        if(captured?.power==='king') return MATE_SCORE-2;
        const gain=exchangeGain(captured,move.promotion);
        if(!checking&&gain<=worstLoss) continue;
        const reply={...simulate(state,attacker,target,move.promotion),turn:defenderSide,enPassant:enPassantAfter(attacker,target)};
        if(checking&&!hasLegalMove(reply)) return MATE_SCORE-2;
        if(gain<=worstLoss) continue;
        if(baseline) {
          const canRecapture=reply.pieces.some(piece=>piece.side===defenderSide&&
            pseudo(reply,piece).some(to=>same(to,target))&&keepsKingSafe(reply,piece,target));
          worstLoss=Math.max(worstLoss,gain-(canRecapture?value[move.promotion??attacker.power]:0));
        } else {
          worstLoss=Math.max(worstLoss,gain-recaptureGain(reply,target,6,gain-worstLoss));
        }
      }
    }
  }
  return worstLoss;
}

function robustScore(scores:number[]):number {
  const average=scores.reduce((sum,score)=>sum+score,0)/scores.length;
  return average*0.72+Math.min(...scores)*0.28;
}

export type ExperimentalRootPolicy='expected'|'posterior'|'downside';
type RootOutcome={kind:'position';centipawns:number}|{kind:'win'|'loss'|'draw'};
type RootForecast={
  observations:number; wins:number; losses:number; draws:number; positionalMean:number|null;
  expectedPoints:number; uncertainty:number; priority:number;
};

function rootOutcome(score:number, immediate?:{over:boolean;winner?:Side},side?:Side):RootOutcome {
  if(immediate?.over) return {kind:immediate.winner?(immediate.winner===side?'win':'loss'):'draw'};
  if(score>=MATE_TT_THRESHOLD) return {kind:'win'};
  if(score<=-MATE_TT_THRESHOLD) return {kind:'loss'};
  return {kind:'position',centipawns:score};
}

// A monotonic open-position utility with queen material as its scale. It is a
// preference model for this experiment, not a calibrated probability of winning.
const positionalUtility=(centipawns:number)=>0.5+Math.atan(centipawns/value.queen)/Math.PI;

/** Compare observed outcomes in match-point units. Exact proofs are handled by the caller. */
export function forecastRoot(outcomes:readonly RootOutcome[],policy:ExperimentalRootPolicy,
  unresolved:boolean, fallbackCentipawns=0):RootForecast {
  let wins=0,losses=0,draws=0,positions=0,totalPosition=0,sum=0,squares=0;
  for(const outcome of outcomes) {
    let utility=0.5;
    if(outcome.kind==='win') {wins++;utility=1;}
    else if(outcome.kind==='loss') {losses++;utility=0;}
    else if(outcome.kind==='draw') draws++;
    else if(outcome.kind==='position') {positions++;totalPosition+=outcome.centipawns;utility=positionalUtility(outcome.centipawns);}
    sum+=utility;
    squares+=utility*utility;
  }
  const observations=outcomes.length;
  const positionalMean=positions?totalPosition/positions:null;
  const counterfactual=positionalUtility(positionalMean??fallbackCentipawns);
  // Treat a conditional terminal claim as evidence, with one counterfactual
  // continuation observation per side until the assignment is resolved.
  const prior=unresolved&&policy!=='expected'?2:0;
  const weight=observations+prior;
  const expectedPoints=weight?(sum+prior*counterfactual)/weight:counterfactual;
  const dispersion=weight?Math.max(0,(squares+prior*counterfactual*counterfactual)/weight-expectedPoints*expectedPoints):0;
  // This measures disagreement, not a coverage guarantee. Worlds can be correlated.
  const uncertainty=Math.sqrt(dispersion/Math.max(1,observations));
  const priority=expectedPoints-(unresolved&&policy==='downside'?uncertainty:0);
  return {observations,wins,losses,draws,positionalMean,expectedPoints,uncertainty,priority};
}

function forcedWin(state:GameState,side:Side,remaining:number,deadline:number,work:{nodes:number}):boolean {
  work.nodes++;
  if(state.status==='over') return state.winner===side;
  if(!remaining||performance.now()>=deadline) return false;
  const moves=allLegalMoves(state,state.turn).map(move=>({move,order:moveOrderValue(state,move)}))
    .sort((a,b)=>b.order-a.order);
  if(!moves.length) return state.turn!==side&&inCheck(state,state.turn);
  const wins=({move}:typeof moves[number])=>forcedWin(applySearchMove(state,move),side,remaining-1,deadline,work);
  return state.turn===side?moves.some(wins):moves.every(wins);
}

function observedReply(state:GameState):string {
  const move=state.lastMove!;
  return [moveKey(move),move.capturedPieceId??'',Number(move.isCastling),Number(move.isEnPassant),
    state.enPassant?.pawnId??'',Number(inCheck(state,state.turn)),state.reason??''].join('|');
}

function apparentValue(state:GameState,piece:Piece):number {
  // An opponent can recognize public specials and motion shapes, but they cannot
  // price an unknown capture using our private assignment.
  let mask=63;
  for(const move of state.history) {
    if(move.pieceId!==piece.id) continue;
    if(move.promotion) {mask=1<<powerIndex[move.promotion];continue;}
    if(move.isCastling) {mask=1<<powerIndex.king;continue;}
    if(move.isEnPassant) {mask=1<<powerIndex.pawn;continue;}
    const dr=move.to.row-move.from.row,dc=move.to.col-move.from.col;
    const distance=Math.max(Math.abs(dr),Math.abs(dc));
    let possible=0;
    if(distance===1) possible|=1<<powerIndex.king;
    if(Math.abs(dr*dc)===2) possible|=1<<powerIndex.knight;
    if(Math.abs(dr)===Math.abs(dc)) possible|=(1<<powerIndex.bishop)|(1<<powerIndex.queen);
    if(dr===0||dc===0) possible|=(1<<powerIndex.rook)|(1<<powerIndex.queen);
    const pawnForward=dr*direction(piece.side);
    if(pawnForward===1&&Math.abs(dc)<2||pawnForward===2&&!dc) possible|=1<<powerIndex.pawn;
    mask&=possible;
  }
  let total=0, count=0;
  for(const power of allPowers) if(mask&(1<<powerIndex[power])) {
    const prior=standardCapacity[power];
    total+=(power==='king'?value.queen:value[power])*prior;
    count+=prior;
  }
  return count?total/count:value.knight;
}

/** The reply is public. Our continuation must be the same in worlds with that reply. */
function planSharedReply(positions:GameState[],side:Side,deadline:number,aggregate=robustScore):number|undefined {
  const branches=new Map<string,Array<{world:number;state:GameState;order:number}>>();
  const considered=new Set<string>();
  const apparent=new Map(positions[0].pieces.filter(piece=>piece.side===side).map(piece=>[piece.id,apparentValue(positions[0],piece)]));
  for(const [world,state] of positions.entries()) {
    if(performance.now()>=deadline) return;
    if(state.status==='over') continue;
    const replies=allLegalMoves(state,state.turn).map(move=>{
      const next=applyGeneratedMove(state,move)!;
      const score=terminalScore(next,side,2,rootDrawValue(state,side));
      const victim=next.lastMove?.capturedPieceId;
      const check=inCheck(next,side);
      const order=score??(-(victim?apparent.get(victim)??0:0)-exchangeGain(undefined,move.promotion)-(check?80:0));
      return {id:observedReply(next),world,state:next,order};
    }).sort((a,b)=>a.order-b.order);
    for(const reply of replies) {
      const branch=branches.get(reply.id)??[];
      branch.push(reply);
      branches.set(reply.id,branch);
    }
    for(const reply of replies.slice(0,2)) considered.add(reply.id);
  }
  const worst=positions.map(state=>terminalScore(state,side,1,rootDrawValue(state,side))??Infinity);
  for(const id of considered) {
    if(performance.now()>=deadline) return;
    const branch=branches.get(id)!;
    const first=branch[0].state;
    const visibleTargets=new Map(first.pieces.filter(piece=>piece.side!==side).map(piece=>[piece.id,apparentValue(first,piece)]));
    const responses=allLegalMoves(first,side).map(move=>{
      const mover=at(first,move.from)!;
      const victim=at(first,move.to)??(enPassantTarget(first,mover,move.to)?at(first,first.enPassant!.captureSquare):undefined);
      const apparentGain=victim?(visibleTargets.get(victim.id)??0):0;
      return {move,order:apparentGain*12-(victim?value[mover.power]:0)+exchangeGain(undefined,move.promotion)};
    })
      .sort((a,b)=>b.order-a.order);
    let best=-Infinity, bestScores:number[]=[];
    let tried=0;
    for(const {move} of responses) {
      if(performance.now()>=deadline) return;
      const next=branch.map(({state})=>applyMove(state,move));
      if(next.some(state=>!state)) continue;
      const scores:number[]=[];
      for(const position of next) {
        if(!position||performance.now()>=deadline) return;
        const terminal=terminalScore(position,side,3,rootDrawValue(first,side));
        if(terminal!==undefined) {scores.push(terminal);continue;}
        const progress={completed:true};
        const loss=immediateReplyLoss(position,false,deadline,progress);
        if(!progress.completed) return;
        scores.push(loss===MATE_SCORE-2?-MATE_SCORE+4:evaluateChampion(position,side)-loss);
      }
      const score=aggregate(scores);
      if(score>best) { best=score; bestScores=scores; }
      if(++tried>=5) break;
    }
    branch.forEach(({world,state},index)=>{
      const score=terminalScore(state,side,2,rootDrawValue(positions[world],side))??bestScores[index]??-MATE_SCORE;
      worst[world]=Math.min(worst[world],score);
    });
  }
  if(worst.every(Number.isFinite)) return aggregate(worst);
}

type RootEvidence = {
  coverage:number; immediateMates:number; worstReplyLoss:number; draws:number;
  searchedDepth?:number; tacticalExtensions?:number; forcedMatePlies?:number; sharedReplyScore?:number; screenedWorlds?:number;
  forecast?:RootForecast; policyRank?:number; directedRisk?:{probes:number;worstLoss:number;adjustment:number};
  validation?:{originalWins:number;representatives:TerminalProbe[];stress:StressProbe[];adjustment:number};
  beliefRisk?: BeliefRisk;
};
type BeliefRisk = {geometricProbability?:number; attackers:ThreatHypothesis[]; legalProbes:number;
  illegalRootProbes:number; worstVerifiedLoss:number; estimatedExtraLoss:number; adjustment?:number};
export type WorldEvidence = {status:'evaluated';score:number}|{status:'illegal'|'not-generated'|'not-screened'};
export type AiCandidate = {move:Move;perWorld:number[];average:number|null;worldEvidence?:WorldEvidence[];evidence?:RootEvidence};

function contestedWin(candidate:AiCandidate|undefined):boolean {
  const evidence=candidate?.evidence, forecast=evidence?.forecast;
  // The extra probe is reserved for a move strongly promoted by terminal worlds
  // that still exposes material when play continues in another assignment.
  return !!forecast&&forecast.wins>=2&&forecast.positionalMean!==null&&evidence!.worstReplyLoss>=value.knight;
}

export type TerminalValidationMode='representative'|'challenge';
type TerminalProbe={outcome:'illegal'|'win'|'draw'|'loss'|'playing';reason?:GameState['reason'];replyLoss?:number;replyMate?:true;mateNodes?:number};
type StressProbe=TerminalProbe&{piece:string;power:Power;purpose:'royal'|'attacker'|'defender'};
type TerminalValidationReport={status:'complete'|'interrupted'|'insufficient-coverage'|'no-claim';ms:number;incumbent?:string;selected?:string;roots:number};

function validateTerminalClaims(view:PublicState,beliefs:BeliefState,ranked:AiCandidate[],rootWorlds:GameState[],
  eligible:number,mode:TerminalValidationMode,softDeadline:number,sliceMs:number):{ranked:AiCandidate[];report:TerminalValidationReport} {
  const start=performance.now(), leader=ranked[0];
  const deadline=Math.min(softDeadline,start+sliceMs);
  const incumbent=leader&&moveKey(leader.move);
  const finish=(status:TerminalValidationReport['status'],result=ranked,roots=0)=>({ranked:result,
    report:{status,ms:performance.now()-start,incumbent,selected:result[0]&&moveKey(result[0].move),roots}});
  const signature=(world:GameState)=>world.pieces.map(piece=>piece.power).join('/');
  const seen=new Set(rootWorlds.map(signature));
  const side=beliefs.observer, board=worldFromPublic(view);
  const peers=ranked.slice(0,Math.min(4,eligible));
  const excluded=peers.findIndex(candidate=>!candidate.evidence?.forecast||
    candidate.evidence.searchedDepth!==leader.evidence?.searchedDepth||candidate.evidence.coverage!==leader.evidence?.coverage);
  if(excluded>=0) peers.length=excluded;
  const work=peers.flatMap(candidate=>{
    const evidence=candidate.evidence!, mover=at(board,candidate.move.from);
    const target=view.pieces.find(piece=>same(piece.square,candidate.move.to));
    const targetPowers=target&&(target.power?[target.power]:beliefs[target.id]);
    const exchange=evidence.worstReplyLoss>=value.rook||!!(target&&Array.isArray(targetPowers)&&
      targetPowers.some(power=>value[power]>=value.rook)&&mover&&mover.power!=='king');
    const matePlies=candidate.perWorld.includes(MATE_SCORE-1)?1:candidate.perWorld.includes(MATE_SCORE-3)?3:0;
    const wins=new Set(rootWorlds.flatMap((world,index)=>{
      const item=candidate.worldEvidence?.[index];
      return matePlies&&item?.status==='evaluated'&&item.score===MATE_SCORE-matePlies?[signature(world)]:[];
    })).size;
    return wins||exchange?[{candidate,wins,matePlies,exchange,representatives:[] as TerminalProbe[],stress:[] as StressProbe[]}]:[];
  });
  if(!work.length||peers.length<2) return finish('no-claim');
  if(performance.now()>=deadline) return finish('interrupted',ranked,work.length);
  let seed=view.moveNumber;
  for(const assignment of seen) for(let index=0;index<assignment.length;index++)
    seed=Math.imul(seed^assignment.charCodeAt(index),16777619);
  const stream=(state:number)=>()=>((state=(Math.imul(state,1664525)+1013904223)>>>0)/2**32);
  const representativeRandom=stream(seed), stressRandom=stream(seed^0x9e3779b9);
  const probe=(world:GameState,entry:typeof work[number]):TerminalProbe=>{
    const after=applyMove(world,entry.candidate.move);
    if(!after) return {outcome:'illegal'};
    if(after.status==='over') return {outcome:after.winner===side?'win':after.winner?'loss':'draw',reason:after.reason};
    const mateWork={nodes:0};
    if(entry.matePlies===3&&forcedWin(after,side,2,deadline,mateWork)) return {outcome:'win',mateNodes:mateWork.nodes};
    const mateNodes=mateWork.nodes||undefined;
    if(!entry.exchange) return {outcome:'playing',mateNodes};
    const progress={completed:true};
    const loss=immediateReplyLoss(after,false,deadline,progress);
    if(progress.completed&&loss===MATE_SCORE-2) return {outcome:'playing',mateNodes,replyMate:true};
    return {outcome:'playing',mateNodes,replyLoss:progress.completed?loss:undefined};
  };
  const collect=(count:number)=>{
    const samples=sampledWorlds(view,beliefs,count,representativeRandom,deadline,undefined,true);
    for(const world of samples) {
      const id=signature(world);
      if(seen.has(id)) continue;
      seen.add(id);
      for(const entry of work) {
        if(performance.now()>=deadline) return;
        entry.representatives.push(probe(world,entry));
      }
    }
  };
  collect(3);
  if(mode==='challenge'&&performance.now()<deadline) {
    // Forced assignments are conditional challenges. Disagreement buys another
    // independent sample batch; it never votes in the probability estimate.
    let disputed=false;
    const constrained=new Map<string,GameState|undefined>();
    for(const entry of work) {
      const move=entry.candidate.move, mover=at(board,move.from)!;
      const after=simulate(board,mover,move.to,move.promotion);
      const possible=view.pieces.filter(piece=>piece.side!==side&&piece.power===undefined).flatMap(piece=>{
        const allowed=beliefs[piece.id];
        return (Array.isArray(allowed)?allowed:allPowers).filter(power=>(!Array.isArray(allowed)||allowed.length!==1)&&
          rootWorlds.some(world=>world.pieces.find(unit=>unit.id===piece.id)?.power!==power))
          .map(power=>({piece:piece.id,power}));
      });
      const alternateRoyal=entry.wins?possible.find(h=>h.power==='king'&&
        rootWorlds.every((world,index)=>{
          const item=entry.candidate.worldEvidence?.[index];
          return item?.status!=='evaluated'||item.score!==MATE_SCORE-entry.matePlies||royal(world,other(side))?.id!==h.piece;
        })):undefined;
      const attacks=possible.filter(h=>{
        const unit=after.pieces.find(piece=>piece.id===h.piece);
        return unit&&attacksFrom(after,{...unit,power:h.power},move.to);
      }).sort((a,b)=>value[a.power]-value[b.power]);
      const attacker=attacks.find(h=>rootWorlds.every(world=>world.pieces.find(piece=>piece.id===h.piece)?.power!==h.power))??attacks[0];
      const tests=[...(alternateRoyal?[{...alternateRoyal,purpose:'royal' as const}]:[]),
        ...(attacker?[{...attacker,purpose:entry.wins?'defender' as const:'attacker' as const}]:[])];
      for(const hypothesis of tests) {
        if(performance.now()>=deadline) break;
        const {piece,power}=hypothesis, id=`${piece}/${power}`;
        if(!constrained.has(id)) {
          const [world]=sampledWorlds(view,{...beliefs,[piece]:[power]},1,stressRandom,deadline,undefined,true);
          constrained.set(id,world?.pieces.find(unit=>unit.id===piece)?.power===power?world:undefined);
        }
        const world=constrained.get(id);
        if(!world) continue;
        const outcome=probe(world,entry);
        entry.stress.push({...hypothesis,...outcome});
        disputed||=!!entry.wins&&outcome.outcome!=='win'||!!outcome.replyMate||
          (outcome.replyLoss??0)>entry.candidate.evidence!.worstReplyLoss;
      }
    }
    if(disputed&&performance.now()<deadline) collect(2);
  }
  if(performance.now()>=deadline) return finish('interrupted',ranked,work.length);
  if(work.some(entry=>entry.representatives.length<2)) return finish('insufficient-coverage',ranked,work.length);
  const changed=new Map<AiCandidate,AiCandidate>();
  for(const {candidate,wins,representatives,stress} of work) {
    const evidence=candidate.evidence!, forecast=evidence.forecast!;
    const base=forecast.positionalMean??0, known=evidence.worstReplyLoss;
    const legal=representatives.filter(item=>item.outcome!=='illegal');
    const observations=forecast.observations;
    const winRate=wins/observations;
    const corroborated=(wins+legal.filter(item=>item.outcome==='win').length)/(observations+legal.length);
    const ordinary=positionalUtility(base-known);
    const replyRisk=representatives.reduce((sum,item)=>sum+(item.replyMate?ordinary:item.replyLoss===undefined?0:
      ordinary-positionalUtility(base-Math.max(known,item.replyLoss))),0)/(observations+representatives.length);
    const adjustment=((wins?(corroborated-winRate)*(1-positionalUtility(base)):0)-replyRisk)*1000;
    changed.set(candidate,{...candidate,evidence:{...evidence,validation:{originalWins:wins,representatives,stress,adjustment}}});
  }
  const adjusted=peers.map((candidate,index)=>{
    const updated=changed.get(candidate)??candidate, evidence=updated.evidence!;
    return {updated,index,score:evidence.policyRank!-((evidence.directedRisk?.adjustment??0)
      +(evidence.beliefRisk?.adjustment??0))*1000+(evidence.validation?.adjustment??0)};
  }).sort((a,b)=>b.score-a.score||a.index-b.index);
  return finish('complete',[...adjusted.map(item=>item.updated),...ranked.slice(peers.length)],work.length);
}

function applyDirectedRisk(view:PublicState,beliefs:BeliefState,leaders:AiCandidate[],ranked:AiCandidate[],
  deadline:number,random?:RandomSource):AiCandidate[] {
  if(!leaders.length) return ranked;
  const board=worldFromPublic(view);
  const work=leaders.map(candidate=>{
    const mover=at(board,candidate.move.from)!;
    const after=simulate(board,mover,candidate.move.to,candidate.move.promotion);
    const attackers=after.pieces.filter(piece=>piece.side!==beliefs.observer).flatMap(piece=>{
      const available=beliefs[piece.id];
      return (Array.isArray(available)?available:allPowers).filter(power=>attacksFrom(after,{...piece,power},candidate.move.to))
        .map(power=>({id:piece.id,power}));
    }).sort((a,b)=>value[a.power]-value[b.power]);
    return {candidate,attackers,probes:0,worstLoss:0};
  });
  // Directed boards are stress cases only. Their frequencies are not posterior probabilities.
  for(let index=0;index<2;index++) for(const entry of work) {
    if(performance.now()>=deadline) break;
    const attack=entry.attackers[index];
    if(!attack) continue;
    const [world]=sampledWorlds(view,{...beliefs,[attack.id]:[attack.power]},1,random,deadline);
    const positioned=world&&applyMove(world,entry.candidate.move);
    if(!positioned) continue;
    const progress={completed:true};
    const loss=positioned.status==='over'?0:immediateReplyLoss(positioned,false,deadline,progress);
    if(!progress.completed) continue;
    entry.probes++;
    entry.worstLoss=Math.max(entry.worstLoss,loss);
  }
  if(!work.some(entry=>entry.probes)) return ranked;
  const reconsidered=work.map(({candidate,probes,worstLoss},index)=>{
    const evidence=candidate.evidence!, forecast=evidence.forecast!;
    const base=forecast.positionalMean??0, known=evidence.worstReplyLoss;
    // Contaminate at most one observation with the additional feasible downside.
    // A previously screened loss is already represented by the ordinary forecast.
    const adjustment=(positionalUtility(base-known)-positionalUtility(base-Math.max(known,worstLoss)))/(forecast.observations+1);
    const score=evidence.policyRank??forecast.priority*1000;
    return {candidate:{...candidate,evidence:{...evidence,directedRisk:{probes,worstLoss,adjustment}}},
      priority:score-adjustment*1000,index};
  });
  reconsidered.sort((a,b)=>b.priority-a.priority||a.index-b.index);
  return [...reconsidered.map(item=>item.candidate),...ranked.slice(leaders.length)];
}

/** Inspect geometry on public occupancy before testing legal exchanges in targeted worlds. */
function threatsAfterIntent(board:GameState, beliefs:BeliefState, move:Move, minimumMoverValue=value.rook) {
  const mover=at(board,move.from);
  if(!mover) return [];
  const after=simulate(board,mover,move.to,move.promotion);
  const targets=after.pieces.filter(piece=>piece.side===beliefs.observer&&
    (piece.power==='king'||piece.power==='queen'||piece.id===mover.id&&value[piece.power]>=minimumMoverValue));
  const attacks=after.pieces.filter(piece=>piece.side!==beliefs.observer).flatMap(piece=>{
    const available=beliefs[piece.id];
    if (!Array.isArray(available)) return [];
    return available.flatMap(power=>targets.filter(target=>attacksFrom(after,{...piece,power},target.square))
      .map(target=>({id:piece.id,target:target.id,power,royal:target.power==='king'})));
  });
  return threatHypotheses(attacks,beliefs.probabilities);
}

export function inspectPublicThreats(view:PublicState, beliefs:BeliefState, move:Move, minimumMoverValue=value.rook) {
  return threatsAfterIntent(worldFromPublic(view),beliefs,move,minimumMoverValue);
}

export function inspectImmediateReplyLoss(state:GameState,deadline:number) {
  const progress={completed:true};
  const loss=immediateReplyLoss(state,true,deadline,progress);
  return {loss:Math.min(value.queen,loss),terminal:loss>=MATE_TT_THRESHOLD,complete:progress.completed};
}

function screenBeliefRisk(view:PublicState, beliefs:BeliefState, leaders:AiCandidate[], ranked:AiCandidate[],
  threats:Map<string, ThreatHypothesis[]>, worlds:GameState[], deadline:number, random?:RandomSource) {
  const reconsidered: {candidate:AiCandidate; rank:number}[]=[];
  for(const candidate of leaders) {
    const evidence=candidate.evidence!;
    const attackers=threats.get(moveKey(candidate.move))??[];
    const risk:BeliefRisk={attackers,legalProbes:0,illegalRootProbes:0,worstVerifiedLoss:0,estimatedExtraLoss:0};
    const verified:{attack:ThreatHypothesis;loss:number}[]=[];
    if(attackers.length&&performance.now()<deadline) {
      risk.geometricProbability=geometricThreatProbability(beliefs.memory!,attackers,deadline);
      const targeted=[...attackers].sort((a,b)=>Number(worlds.some(world=>world.pieces.some(piece=>piece.id===a.id&&piece.power===a.power)))
        -Number(worlds.some(world=>world.pieces.some(piece=>piece.id===b.id&&piece.power===b.power))));
      for(const attack of targeted.slice(0,2)) {
        if(performance.now()>=deadline) break;
        const [world]=sampledWorlds(view,{...beliefs,[attack.id]:[attack.power]},1,random,deadline,undefined,true);
        if(!world) continue;
        const position=applyMove(world,candidate.move);
        if(!position) { risk.illegalRootProbes++; continue; }
        if(position.status==='over') continue;
        const attacker=position.pieces.find(unit=>unit.id===attack.id);
        const victim=position.pieces.find(unit=>unit.id===attack.target);
        if(!attacker||!victim||!legalMoves(position,attacker).some(target=>same(target,victim.square))) continue;
        risk.legalProbes++;
        let worst=0;
        for(const reply of moveChoices(attacker,victim.square)) {
          const gain=exchangeGain(victim,reply.promotion);
          const after={...simulate(position,attacker,reply.to,reply.promotion),turn:other(position.turn)};
          const loss=victim.power==='king'?MATE_SCORE-2:gain-recaptureGain(after,reply.to,6,gain);
          worst=Math.max(worst,loss);
        }
        risk.worstVerifiedLoss=Math.max(risk.worstVerifiedLoss,worst);
        if(worst>evidence.worstReplyLoss) verified.push({attack,loss:worst-evidence.worstReplyLoss});
      }
    }
    if(verified.length) {
      verified.sort((a,b)=>b.loss-a.loss);
      const [first,second]=verified;
      const union=second&&performance.now()<deadline
        ?geometricThreatProbability(beliefs.memory!,[first.attack,second.attack],deadline):undefined;
      const marginalLowerBound=Math.max(...verified.map(({attack,loss})=>attack.marginal*loss));
      // A probe demonstrates a feasible legal exchange. Discount the extrapolation
      // to other worlds with that attacker even when the power event is exact.
      risk.estimatedExtraLoss=0.5*(second&&union!==undefined
        ?first.attack.marginal*(first.loss-second.loss)+union*second.loss:marginalLowerBound);
    }
    const base=evidence.forecast?.positionalMean??0;
    risk.adjustment=positionalUtility(base)-positionalUtility(base-risk.estimatedExtraLoss);
    reconsidered.push({candidate:{...candidate,evidence:{...evidence,beliefRisk:risk}},
      rank:(evidence.policyRank??0)-risk.adjustment*1000});
  }
  reconsidered.sort((a,b)=>b.rank-a.rank);
  return [...reconsidered.map(item=>item.candidate),...ranked.slice(leaders.length)];
}

export type DecisionSource='PROVEN_MATE'|'FORCED_LEGAL_MOVE'|'COMPLETED_SEARCH'|'PARTIAL_SEARCH'|'TACTICAL_SHORTCUT'|'BUDGET_FALLBACK'|'WORKER_FALLBACK'|'ERROR_FALLBACK';
export type AiSearchReport = {
  elapsedMs:number; completedDepth:number; nodes:number; ttHits:number; ttStores:number; quiescenceNodes:number;
  sampledWorlds:number; perWorldRootScores:number[]; finalCandidateScores:AiCandidate[]; selectedMove:Move|null;
  timedOut:boolean; rootCandidates:number; source?:DecisionSource; termination?:string; attemptedDepth?:number; mateNodes?:number;
  screenedCandidates?:number; deeplySearchedWorlds?:number; distinctWorlds?:number; matePlies?:number;
  proofScope?:'resolved powers and public draw history';
  stages?:{belief:number; generation:number; screening:number; mate:number; search:number; planning:number};
  interruptedStages?:Array<'belief'|'generation'|'screening'|'mate'|'search'|'planning'>;
  softOverrunMs?:number; hardFailure?:boolean; graceUsedMs?:number; graceCompletedLayer?:boolean; graceChangedMove?:boolean;
  transport?:{startup?:number; postMessage:number; requestTransit?:number; resultTransit?:number; apply:number; preparation:number};
  workerClocks?:{ready?:number; received:number; finished:number};
  diagnostics?:AiDecisionDiagnostics;
  terminalValidation?:TerminalValidationReport;
};
export type AiDecisionDiagnostics = {
  fairy?:FairyRun;
  requestedBackend?:BackendName;
  appliedBackend?:BackendName|'fairy-safety-alternative'|'tactical-fallback'|'legal-fallback';
  configuredBudgetMs?:number; effectiveBudgetMs?:number; graceAllowanceMs?:number;
  refereeRejections?:{move:Move;reason:string}[];
  watchdogMs?:number; workerBuild?:{commit:string;engine:string;worker:string};
  ambiguousPieces?:number; eligibleRoots?:number;
  excludedRoots?:{incomplete:number;legalityCoverage:number;mateRisk:number};
  layers?:Array<{depth:number;allocated:number;completed:number}>;
  usablePartialDepth?:number;
  workerExecution?:{stage:WorkerStage; failure?:WorkerFailure; ready:boolean; runtime:string; recovered:boolean; checkpoint:boolean};
  fairyReady?:import('../ai/workerProtocol.ts').FairyReady;
  decisionPath?:'search'|'degraded-search'|'safety-alternative'|'tactical-fallback'|'legal-fallback';
  diagnosticsError?:string;
  belief?: {snapshot:BeliefInspection; sampling:string; worlds:Power[][]; threatMs:number; selectedRisk?:BeliefRisk} & BeliefWork;
};
export type AiSearchOptions = { random?:RandomSource; timeBudgetMs?:number; graceMs?:number; planning?:boolean; safety?:'one-recapture'|'exchange'; diagnostics?:boolean; posterior?:BeliefPosterior; rootSelection?:'adaptive'|'full'; quietChecks?:boolean; fullLeafEvaluation?:boolean; cancelled?:()=>boolean; concealment?:boolean; fairyPreset?:import('../ai/fairy/config.ts').FairyPreset; tacticalVerification?:boolean;
  experimentalRootPolicy?:ExperimentalRootPolicy; threatDirected?:boolean; experimentalTerminalValidation?:TerminalValidationMode;
  progress?:(stage:WorkerStage,checkpoint?:AiSearchReport)=>void };

function basePositionScore(state:GameState,side:Side):number {
  const summary=positionSummary(state), phase=gamePhase(state);
  return (summary.material+summary.mid*phase+summary.end*(1-phase))*(side==='black'?1:-1);
}

export function workerFallbackReport(source:'WORKER_FALLBACK'|'ERROR_FALLBACK',elapsedMs:number):AiSearchReport {
  return {source,termination:source==='WORKER_FALLBACK'?'worker deadline':'worker error or unavailable',elapsedMs,
    completedDepth:0,nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0,sampledWorlds:0,perWorldRootScores:[],
    finalCandidateScores:[],selectedMove:null,timedOut:source==='WORKER_FALLBACK',hardFailure:true,rootCandidates:0};
}

export async function chooseAiMoveReport(publicState:PublicState,beliefs:BeliefState,options:AiSearchOptions={}):Promise<AiSearchReport> {
  const aiSide=beliefs.observer;
  const givenBudget=options.timeBudgetMs;
  const budget=givenBudget!==undefined&&Number.isFinite(givenBudget)?Math.max(0,givenBudget):AI_SEARCH_TIME_BUDGET_MS;
  const startTime=performance.now(), deadline=startTime+budget;
  const deadlineEnabled=budget>0;
  const grace=Math.min(100,Math.max(0,options.graceMs??AI_SEARCH_GRACE_MS),budget*0.1);
  const interrupted=new Set<NonNullable<AiSearchReport['interruptedStages']>[number]>();
  options.progress?.('belief');
  if (beliefs.memory && beliefs.memory.ply!==publicState.history.length && publicState.roster) {
    const roster=publicState.roster.filter(piece=>piece.side!==aiSide);
    const restored=replayBeliefMemory(publicState,aiSide,roster,beliefs.memory);
    beliefs=beliefFromMemory({...restored,recovery:'Caught up from public history'},aiSide,publicState.promotionsCount[other(aiSide)]);
  }
  const beliefWork:BeliefWork={inferenceMs:0,samplingMs:0};
  const worlds=sampledWorlds(publicState,beliefs,3,options.random,deadlineEnabled?deadline:Infinity,options.posterior,false,beliefWork);
  const afterBelief=performance.now();
  options.progress?.('generation');
  if(deadlineEnabled&&afterBelief>=deadline) interrupted.add('belief');
  const assignments=worlds.map(world=>world.pieces.map(piece=>piece.power).join('/'));
  const distinct=new Set(assignments);
  const resolved=publicState.pieces.filter(piece=>piece.side!==aiSide)
    .every(piece=>{
      const candidates=beliefs[piece.id];
      return piece.power||Array.isArray(candidates)&&candidates.length===1;
    })
    ||publicState.pieces.filter(piece=>piece.side!==aiSide).length===1;
  // Use bounded outcomes for unresolved assignments and exact mate distances on resolved boards.
  const integrated=options.experimentalRootPolicy===undefined&&!resolved;
  const policy=options.experimentalRootPolicy??(integrated?'expected':undefined);
  const aggregate=policy?(scores:number[])=>forecastRoot(scores.map(score=>rootOutcome(score)),policy,!resolved).priority*1000:robustScore;
  const forecast=(evidence:WorldEvidence[],positions:Array<GameState|null|undefined>)=>{
    if(!policy) return;
    const outcomes=evidence.flatMap((item,index)=>{
      const position=positions[index];
      return item.status==='evaluated'&&position&&(beliefs.memory||assignments.indexOf(assignments[index])===index)?
        [rootOutcome(item.score,{over:position.status==='over',winner:position.winner},aiSide)]:[];
    });
    return outcomes.length?forecastRoot(outcomes,policy,!resolved):undefined;
  };
  const candidates=new Map<string,{move:Move; positions:Array<GameState|null|undefined>}>();
  const worldGenerated=worlds.map(()=>false);
  let generatedComplete=true;
  const lastOwnMove=publicState.history.length>=2?publicState.history[publicState.history.length-2]:undefined;
  for(const [index,world] of worlds.entries()){
    if(deadlineEnabled&&index>0&&performance.now()>=deadline) {generatedComplete=false;break;}
    const duplicate=assignments.indexOf(assignments[index]);
    if(duplicate!==index) {
      for(const candidate of candidates.values()) candidate.positions[index]=candidate.positions[duplicate];
      worldGenerated[index]=worldGenerated[duplicate];
      continue;
    }
    let complete=true;
    for(const move of allLegalMoves(world,aiSide)){
      if(deadlineEnabled&&candidates.size&&performance.now()>=deadline) {generatedComplete=false;complete=false;break;}
      const id=moveKey(move);
      const candidate=candidates.get(id)??{move,positions:worlds.map((_,worldIndex)=>worldGenerated[worldIndex]?null:undefined)};
      candidate.positions[index]=applyGeneratedMove(world,move);
      candidates.set(id,candidate);
    }
    worldGenerated[index]=complete;
    if(complete) for(const candidate of candidates.values()) candidate.positions[index]??=null;
  }
  const afterGeneration=performance.now();
  options.progress?.('screening');
  if(!generatedComplete) interrupted.add('generation');
  const beliefThreats=new Map<string,ThreatHypothesis[]>();
  const threatStarted=performance.now();
  if(beliefs.memory&&!resolved&&options.threatDirected!==false) {
    const board=worldFromPublic(publicState);
    const until=deadlineEnabled?Math.min(deadline,threatStarted+Math.min(12,budget*0.04)):Infinity;
    for(const [id,{move}] of candidates) {
      if(performance.now()>=until) break;
      beliefThreats.set(id,threatsAfterIntent(board,beliefs,move));
    }
  }
  let threatMs=performance.now()-threatStarted;
  // Screen the most promising legal intents first. This ordering is a work queue,
  // separate from the reported tactical score for each sampled position.
  const screeningQueue=[...candidates.values()].map(candidate=>{
    if(policy) {
      const outcomes=candidate.positions.flatMap((position,index)=>{
        if(!position||!beliefs.memory&&assignments.indexOf(assignments[index])!==index) return [];
        const score=basePositionScore(position,aiSide)-basePositionScore(worlds[index],aiSide);
        return [rootOutcome(score,{over:position.status==='over',winner:position.winner},aiSide)];
      });
      const plausibility=Math.max(0,...(beliefThreats.get(moveKey(candidate.move))??[]).map(attack=>attack.marginal));
      return {candidate,priority:outcomes.length?forecastRoot(outcomes,policy,!resolved).priority*1000-plausibility*28:-Infinity};
    }
    const estimates=candidate.positions.flatMap((position,index)=>{
      if(!position) return [];
      return [terminalScore(position,aiSide,1,rootDrawValue(worlds[index],aiSide))
        ??basePositionScore(position,aiSide)-basePositionScore(worlds[index],aiSide)];
    });
    return {candidate,priority:estimates.length?robustScore(estimates):-Infinity};
  }).sort((a,b)=>b.priority-a.priority);
  const ordered=screeningQueue.map(({candidate:{move,positions}})=>{
    const evidence:RootEvidence={coverage:positions.filter(Boolean).length,immediateMates:0,worstReplyLoss:0,draws:0,screenedWorlds:0};
    const worldEvidence:WorldEvidence[]=[];
    for(const [index,position] of positions.entries()) {
      const duplicate=assignments.indexOf(assignments[index]);
      if(duplicate!==index&&position===positions[duplicate]) {
        const previous=worldEvidence[duplicate];
        worldEvidence.push(previous);
        if(previous.status==='evaluated') evidence.screenedWorlds!++;
        if(position?.status==='over'&&!position.winner) evidence.draws++;
        if(previous.status==='evaluated'&&previous.score===-MATE_SCORE+2) evidence.immediateMates++;
        continue;
      }
      const assess=():WorldEvidence=>{
        if(!position) return {status:position===null?'illegal':'not-generated'};
        const terminal=terminalScore(position,aiSide,1,rootDrawValue(worlds[index],aiSide));
        if(position.status==='over'&&!position.winner) evidence.draws++;
        if(terminal!==undefined) { evidence.screenedWorlds!++; return {status:'evaluated',score:terminal}; }
        if(deadlineEnabled&&performance.now()>=deadline) return {status:'not-screened'};
        const progress={completed:true};
        const loss=immediateReplyLoss(position,options.safety==='one-recapture',deadlineEnabled?deadline:Infinity,progress);
        if(!progress.completed) return {status:'not-screened'};
        evidence.screenedWorlds!++;
        if(loss>=MATE_SCORE-2) { evidence.immediateMates++; return {status:'evaluated',score:-loss}; }
        evidence.worstReplyLoss=Math.max(evidence.worstReplyLoss,loss);
        const gain=materialEdge(position,aiSide)-materialEdge(worlds[index],aiSide);
        const placement=basePositionScore(position,aiSide)-basePositionScore(worlds[index],aiSide)-gain;
        const endgame=position.pieces.length<=6?evaluateChampion(position,aiSide)*0.22:0;
        return {status:'evaluated',score:gain-loss*1.25+endgame+Math.max(-60,Math.min(60,placement))*0.5
          +moveOrderValue(worlds[index],move)/1000};
      };
      worldEvidence.push(assess());
    }
    const perWorld=worldEvidence.flatMap(item=>item.status==='evaluated'?[item.score]:[]);
    evidence.forecast=forecast(worldEvidence,positions);
    const average=policy?evidence.forecast?.positionalMean??null:
      perWorld.length?perWorld.reduce((sum,score)=>sum+score,0)/perWorld.length:null;
    const priority=evidence.forecast?evidence.forecast.priority*1000:perWorld.length?robustScore(perWorld):0;
    if(evidence.forecast) evidence.policyRank=priority;
    const complete=worldEvidence.every(item=>item.status==='evaluated'||item.status==='illegal');
    return {move,positions,worldEvidence,perWorld,average,priority,evidence,complete,coverage:evidence.coverage,immediateMates:evidence.immediateMates};
  }).sort((a,b)=>Number(b.complete)-Number(a.complete)||(policy?0:a.immediateMates-b.immediateMates)||b.coverage-a.coverage
    ||b.evidence.screenedWorlds!-a.evidence.screenedWorlds!||b.priority-a.priority);
  const afterScreening=performance.now(), mateWork={nodes:0};
  if(ordered.some(candidate=>candidate.worldEvidence.some(item=>item.status==='not-screened'))) interrupted.add('screening');
  const first=ordered[0];
  const isSearchable=(candidate:typeof first)=>candidate.complete===first?.complete&&candidate.coverage===first?.coverage&&
    (policy!==undefined||candidate.immediateMates===first?.immediateMates);
  const searchable=ordered.filter(isSearchable);
  const mateDeadline=Math.min(deadline,performance.now()+budget*0.14);
  if(resolved&&distinct.size===1&&worlds[0].pieces.length<=5&&materialEdge(worlds[0],aiSide)>=300) {
    for(const plies of [1,3,5]) {
      for(const candidate of searchable) {
        if(plies>1&&performance.now()>=mateDeadline) {interrupted.add('mate');break;}
        const next=candidate.positions[0];
        if(next&&forcedWin(next,aiSide,plies-1,mateDeadline,mateWork)) {
          candidate.evidence.forcedMatePlies=plies;
          candidate.evidence.forecast=undefined;
          candidate.evidence.policyRank=undefined;
          candidate.average=policy?null:MATE_SCORE-plies;
          candidate.priority=MATE_SCORE-plies;
          candidate.perWorld=candidate.perWorld.map(()=>MATE_SCORE-plies);
          candidate.worldEvidence=candidate.worldEvidence.map(item=>item.status==='evaluated'?{status:'evaluated',score:MATE_SCORE-plies}:item);
        }
      }
      if(plies>1&&!searchable.some(candidate=>candidate.evidence.forcedMatePlies)&&performance.now()>=mateDeadline) interrupted.add('mate');
      if(searchable.some(candidate=>candidate.evidence.forcedMatePlies)||performance.now()>=mateDeadline) break;
    }
    searchable.sort((a,b)=>b.priority-a.priority);
  }
  const afterMate=performance.now();
  const table=new Map<string,SearchEntry>();
  const telemetry:SearchTelemetry={nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0};
  let completedDepth=0, attemptedDepth=0, timedOut=performance.now()>=deadline;
  const searchedWorlds=new Set<number>();
  const asReport=({move,perWorld,average,worldEvidence,evidence}:AiCandidate):AiCandidate=>({move,perWorld,average,worldEvidence,evidence});
  const excluded=ordered.filter(candidate=>!isSearchable(candidate)).map(asReport);
  const diagnostics:AiDecisionDiagnostics|undefined=options.diagnostics?{
    effectiveBudgetMs:budget,graceAllowanceMs:grace,eligibleRoots:searchable.length,
    ambiguousPieces:publicState.pieces.filter(piece=>piece.side!==aiSide&&piece.power===undefined&&
      (!Array.isArray(beliefs[piece.id])||(beliefs[piece.id] as Power[]).length!==1)).length,
    excludedRoots:{incomplete:0,legalityCoverage:0,mateRisk:0},layers:[],
  }:undefined;
  if(diagnostics&&first) for(const candidate of ordered) {
    if(isSearchable(candidate)) continue;
    const reason=candidate.complete!==first.complete?'incomplete':!policy&&candidate.immediateMates!==first.immediateMates?'mateRisk':'legalityCoverage';
    diagnostics.excludedRoots![reason]++;
  }
  let finalCandidateScores=[...searchable.map(asReport),...excluded];
  const publish=(stage:WorkerStage)=>{
    if(!options.progress) return;
    const top=finalCandidateScores[0];
    const proof=top?.evidence?.forcedMatePlies;
    const intents=finalCandidateScores.slice(0,24).map((candidate,index)=>index===0?candidate:
      {move:candidate.move,average:null,perWorld:[]});
    options.progress(stage,top&&{...telemetry,elapsedMs:performance.now()-startTime,completedDepth,attemptedDepth,
      selectedMove:top.move,finalCandidateScores:intents,perWorldRootScores:top.perWorld,
      rootCandidates:ordered.length,sampledWorlds:worlds.length,distinctWorlds:distinct.size, matePlies:proof,
      proofScope:proof?'resolved powers and public draw history':undefined,timedOut:false,
      source:proof?'PROVEN_MATE':completedDepth?'PARTIAL_SEARCH':'TACTICAL_SHORTCUT',termination:'published search checkpoint'});
  };
  publish('search');
  const planning=options.planning!==false&&distinct.size>1&&searchable.length>1;
  const directed=!!policy&&!resolved&&searchable.length>1&&(options.threatDirected??(integrated&&
    (beliefs.memory&&[...beliefThreats.values()].some(attackers=>attackers.length)||
    searchable.slice(0,3).some(candidate=>candidate.evidence.worstReplyLoss>=value.rook||!!candidate.evidence.forecast?.wins))));
  const requestedValidation=options.experimentalTerminalValidation;
  const verifyContestedWin=integrated&&!requestedValidation&&searchable.slice(0,2).some(contestedWin);
  const validation=policy==='expected'&&!resolved&&deadlineEnabled&&searchable.length>1?
    requestedValidation??(verifyContestedWin?'representative':undefined):undefined;
  const validationSlice=Math.min(24,budget*0.16);
  const reserve=validation&&searchable.slice(0,8).some(candidate=>candidate.evidence.worstReplyLoss>=value.rook||
    candidate.positions.some(position=>position?.winner===aiSide)||!!at(worlds[0],candidate.move.to))?validationSlice:0;
  const directedDeadline=deadline-reserve;
  const planningDeadline=directedDeadline-(directed?Math.min(18,budget*0.12):0);
  const screenAgreement=searchable[0]?.perWorld.length?Math.max(...searchable[0].perWorld)-Math.min(...searchable[0].perWorld):0;
  const searchDeadline=planning?Math.min(planningDeadline,deadline-budget*(screenAgreement>300?0.22:0.12)):planningDeadline;
  const context:SearchContext={deadline:searchDeadline,table,timedOut:false,aiSide,killers:new Map(),history:new Map(),telemetry,
    quietChecks:options.quietChecks,fullLeafEvaluation:options.fullLeafEvaluation};
  const forcedLegal=generatedComplete&&resolved&&distinct.size===1&&ordered.length===1;
  let previousLayer=new Map<string,AiCandidate>();
  let stable=0, lastCost=0, graceCompletedLayer=false, graceChangedMove=false, graceUsedMs=0;
  const exploredAt=new Map<string,number>();
  for(let depth=1;searchable.length&&!timedOut&&depth<=9&&!forcedLegal&&!searchable[0].evidence.forcedMatePlies;depth+=1){
    const layerStart=performance.now();
    attemptedDepth=depth;
    const depthScores:Array<AiCandidate & {priority:number;tacticalPriority:number}>=[];
    const dense=options.rootSelection!=='full'&&worlds[0].pieces.length>12&&searchable.length>12;
    let shortlisted=searchable;
    if(dense&&!worlds.some(world=>inCheck(world,aiSide))) {
      const remaining=Math.max(0,searchDeadline-layerStart);
      const capacity=lastCost?Math.max(6,Math.min(20,Math.floor(remaining/(lastCost*2)))):remaining<100?8:12;
      const forcing=searchable.filter(candidate=>candidate.move.promotion||candidate.positions.some(position=>
        position&&(position.winner===aiSide||inCheck(position,position.turn))));
      const tried=searchable.filter(candidate=>!forcing.includes(candidate));
      const indexed=new Map(searchable.map((candidate,index)=>[candidate,index]));
      const explorationSlots=Math.max(2,Math.floor(capacity/4));
      const core=tried.slice(0,Math.max(2,capacity-forcing.length-explorationSlots));
      const quiet=tried.filter(candidate=>!core.includes(candidate)&&!isCaptureMove(worlds[0],candidate.move));
      quiet.sort((a,b)=>(exploredAt.get(moveKey(a.move))??0)-(exploredAt.get(moveKey(b.move))??0)
        ||indexed.get(a)!-indexed.get(b)!);
      const discovery:typeof searchable=[];
      const origins=new Set<number>();
      for(const candidate of quiet) {
        const origin=squareIndex(candidate.move.from);
        if(origins.has(origin)) continue;
        origins.add(origin);
        discovery.push(candidate);
        if(discovery.length>=explorationSlots) break;
      }
      shortlisted=[...new Set([...searchable.slice(0,2),...core,...discovery,...forcing])];
    }
    for(const [candidateIndex,{move,positions,priority,evidence}] of shortlisted.entries()){
      const beforeCandidate=performance.now();
      if(beforeCandidate>=searchDeadline){context.timedOut=true;break;}
      const canFinishLayer=completedDepth>0&&candidateIndex===shortlisted.length-1&&depthScores.length>0;
      const grantGrace=grace>0&&canFinishLayer&&deadline-beforeCandidate<=Math.max(grace,lastCost*2)
        &&deadline-searchDeadline<=grace;
      context.deadline=grantGrace?deadline+grace:searchDeadline;
      const worldEvidence:WorldEvidence[]=[];
      const extended:boolean[]=[];
      for(const [index,next] of positions.entries()){
        const duplicate=assignments.indexOf(assignments[index]);
        if(duplicate!==index) {
          worldEvidence.push(worldEvidence[duplicate]);
          extended.push(extended[duplicate]);
          continue;
        }
        context.drawValue=rootDrawValue(worlds[index],aiSide);
        const tactical=depth>=2&&!!next&&!isCaptureMove(worlds[index],move)&&createsTacticalThreat(worlds[index],next,move);
        extended.push(tactical);
        if(next) searchedWorlds.add(index);
        const last=previousLayer.get(moveKey(move))?.worldEvidence?.[index];
        const previous=last?.status==='evaluated'?last.score:undefined;
        const window=depth>=2&&previous!==undefined&&Math.abs(previous)<MATE_TT_THRESHOLD?80:Infinity;
        const low=window===Infinity?-Infinity:previous!-window, high=window===Infinity?Infinity:previous!+window;
        const effectiveDepth=depth-1+(tactical?1:0);
        if(!next) {worldEvidence.push({status:next===null?'illegal':'not-generated'});continue;}
        let score=search(next,effectiveDepth,low,high,context,1,tactical?0:1);
        if(next&&!context.timedOut&&(score<=low||score>=high)) score=search(next,effectiveDepth,-Infinity,Infinity,context,1,tactical?0:1);
        if(context.timedOut) break;
        worldEvidence.push({status:'evaluated',score});
      }
      if(grantGrace) graceUsedMs=Math.max(0,Math.min(grace,performance.now()-deadline));
      if(context.timedOut) break;
      const perWorld=worldEvidence.flatMap(item=>item.status==='evaluated'?[item.score]:[]);
      if(!perWorld.length) continue;
      const compiled=forecast(worldEvidence,positions);
      const average=policy?compiled?.positionalMean??null:perWorld.reduce((sum,score)=>sum+score,0)/perWorld.length;
      const reverse=lastOwnMove&&same(move.from,lastOwnMove.to)&&same(move.to,lastOwnMove.from)&&!isCaptureMove(worlds[0],move);
      const kingHunt=worlds[0].pieces.length<=6&&materialEdge(worlds[0],aiSide)>=400;
      const reversal=reverse&&(kingHunt||(average!==null&&Math.abs(average)<MATE_TT_THRESHOLD));
      const rankScore=(compiled?compiled.priority*1000:robustScore(perWorld))-
        (reversal?(policy?(positionalUtility(75)-0.5)*1000:75):0);
      depthScores.push({move,perWorld,average,worldEvidence,evidence:{...evidence,forecast:compiled,policyRank:compiled?rankScore:undefined,searchedDepth:depth,
        tacticalExtensions:extended.filter(Boolean).length},priority:rankScore,tacticalPriority:priority});
    }
    diagnostics?.layers?.push({depth,allocated:shortlisted.length,completed:depthScores.length});
    if(context.timedOut) {
      timedOut=true;
      interrupted.add('search');
      const incumbentKey=moveKey(finalCandidateScores[0].move);
      // Replace an incumbent only after it and at least one challenger finish
      // this depth across all their legal worlds.
      if(depthScores.length>=2&&depthScores.some(candidate=>moveKey(candidate.move)===incumbentKey)) {
        depthScores.sort((a,b)=>b.priority-a.priority||b.tacticalPriority-a.tacticalPriority);
        const compared=new Set(depthScores.map(candidate=>moveKey(candidate.move)));
        finalCandidateScores=[...depthScores.map(asReport),...finalCandidateScores.filter(candidate=>!compared.has(moveKey(candidate.move)))];
        if(diagnostics) diagnostics.usablePartialDepth=depth;
      }
      break;
    }
    if(!depthScores.length) break;
    for(const candidate of depthScores) exploredAt.set(moveKey(candidate.move),depth);
    lastCost=(performance.now()-layerStart)/depthScores.length;
    depthScores.sort((a,b)=>b.priority-a.priority||b.tacticalPriority-a.tacticalPriority);
    if(graceUsedMs>0) {
      graceCompletedLayer=true;
      graceChangedMove=moveKey(finalCandidateScores[0].move)!==moveKey(depthScores[0].move);
    }
    stable=moveKey(finalCandidateScores[0].move)===moveKey(depthScores[0].move)?stable+1:0;
    const order=new Map(depthScores.map(({move},index)=>[moveKey(move),index]));
    searchable.sort((a,b)=>(order.get(moveKey(a.move))??Infinity)-(order.get(moveKey(b.move))??Infinity));
    finalCandidateScores=[...depthScores.map(({move,perWorld,average,worldEvidence,evidence})=>({move,perWorld,average,worldEvidence,evidence})),
      ...searchable.filter(candidate=>!order.has(moveKey(candidate.move))).map(candidate=>previousLayer.get(moveKey(candidate.move))??asReport(candidate)),
      ...excluded];
    completedDepth=depth;
    publish('search');
    previousLayer=new Map(finalCandidateScores.filter(candidate=>candidate.evidence?.searchedDepth).map(candidate=>[moveKey(candidate.move),candidate]));
    if(performance.now()>=searchDeadline) break;
    if(depth>=3&&stable>=2&&depthScores.length>1&&depthScores[0].priority-depthScores[1].priority>=300
      &&Math.max(...depthScores[0].perWorld)-Math.min(...depthScores[0].perWorld)<120
      &&depthScores[0].evidence!.worstReplyLoss===0) break;
  }
  const afterSearch=performance.now();
  if(planning&&performance.now()<planningDeadline&&!finalCandidateScores[0]?.evidence?.forcedMatePlies&&
    Math.abs(finalCandidateScores[0]?.average??0)<MATE_TT_THRESHOLD) {
    const best=finalCandidateScores.slice(0,Math.min(3,searchable.length));
    const leaderDepth=best[0]?.evidence?.searchedDepth;
    const incomparable=best.findIndex(candidate=>candidate.evidence?.searchedDepth!==leaderDepth);
    if(incomparable>=0) best.length=incomparable;
    const planned=best.map(candidate=>{
      const positions=new Map<string,GameState>();
      candidates.get(moveKey(candidate.move))!.positions.forEach((position,index)=>{
        if(position) positions.set(assignments[index],position);
      });
      return positions.size===distinct.size?planSharedReply([...positions.values()],aiSide,planningDeadline,aggregate):undefined;
    });
    if(planned.length>1&&planned.every(score=>score!==undefined)) {
      const top=finalCandidateScores.slice(0,best.length).map((candidate,index)=>({
        ...candidate,evidence:{...candidate.evidence!,sharedReplyScore:planned[index]},
      }));
      const rank=(item:AiCandidate)=>{
        const score=item.evidence?.policyRank??robustScore(item.perWorld);
        const adjustment=item.evidence!.sharedReplyScore!-score;
        // A credible shared follow-up can break ties but cannot erase a verified mate.
        return score+Math.max(-300,Math.min(300,adjustment*0.35));
      };
      top.sort((a,b)=>rank(b)-rank(a));
      if(policy) for(const item of top) item.evidence.policyRank=rank(item);
      finalCandidateScores=[...top,...finalCandidateScores.slice(best.length)];
    } else if(performance.now()>=planningDeadline) interrupted.add('planning');
  }
  if(directed&&performance.now()<directedDeadline&&!finalCandidateScores[0]?.evidence?.forcedMatePlies) {
    const leaders=finalCandidateScores.slice(0,Math.min(5,searchable.length));
    const firstExcluded=leaders.findIndex(candidate=>
      !candidate.evidence?.forecast||candidate.evidence.searchedDepth!==finalCandidateScores[0].evidence?.searchedDepth);
    if(firstExcluded>=0) leaders.length=firstExcluded;
    const probing=performance.now();
    finalCandidateScores=beliefs.memory
      ?screenBeliefRisk(publicState,beliefs,leaders,finalCandidateScores,beliefThreats,worlds,directedDeadline,options.random)
      :applyDirectedRisk(publicState,beliefs,leaders,finalCandidateScores,directedDeadline,options.random);
    threatMs+=performance.now()-probing;
  }
  let terminalValidation:TerminalValidationReport|undefined;
  if(validation&&!finalCandidateScores[0]?.evidence?.forcedMatePlies&&(!verifyContestedWin||contestedWin(finalCandidateScores[0]))) {
    const result=validateTerminalClaims(publicState,beliefs,finalCandidateScores,worlds,searchable.length,validation,deadline,validationSlice);
    finalCandidateScores=result.ranked;
    terminalValidation=result.report;
  }
  timedOut=interrupted.size>0;
  const selected=finalCandidateScores[0];
  publish('finalizing');
  if(diagnostics&&beliefs.memory&&(!deadlineEnabled||performance.now()<deadline+grace)) {
    try {
      const snapshot=inspectMemory(beliefs.memory);
      diagnostics.belief={snapshot, ...beliefWork, threatMs,
      sampling:beliefWork.method==='exact'?'conditional completion, independent equal-weight draws with replacement':
        'factorized proposal with rejection on public check clauses, independent retained draws',
      worlds:worlds.map(world=>Object.keys(snapshot.pieces).map(id=>world.pieces.find(piece=>piece.id===id)?.power)
        .filter((power):power is Power=>power!==undefined)),
      selectedRisk:selected?.evidence?.beliefRisk ?? (selected && beliefThreats.has(moveKey(selected.move)) ?
        {attackers:beliefThreats.get(moveKey(selected.move))!,legalProbes:0,illegalRootProbes:0,worstVerifiedLoss:0,estimatedExtraLoss:0} : undefined)};
    } catch(error) {
      diagnostics.diagnosticsError=error instanceof Error?error.message:String(error);
    }
  } else if(diagnostics&&beliefs.memory) {
    diagnostics.diagnosticsError='Optional belief snapshot omitted at the search deadline';
  }
  const source:DecisionSource=selected?.evidence?.forcedMatePlies?'PROVEN_MATE':forcedLegal?'FORCED_LEGAL_MOVE':
    completedDepth?(attemptedDepth>completedDepth?'PARTIAL_SEARCH':'COMPLETED_SEARCH'):
    attemptedDepth?'PARTIAL_SEARCH':selected&&(!timedOut||selected.evidence?.screenedWorlds)?'TACTICAL_SHORTCUT':'BUDGET_FALLBACK';
  const end=performance.now();
  return {elapsedMs:end-startTime,completedDepth,...telemetry,sampledWorlds:worlds.length,perWorldRootScores:selected?.perWorld??[],
    finalCandidateScores,selectedMove:selected?.move??null,timedOut,rootCandidates:ordered.length,source,attemptedDepth,mateNodes:mateWork.nodes,
    termination:source==='PROVEN_MATE'?'exhaustive mate proof':forcedLegal?'only legal move in resolved position':
      context.timedOut?'main search allotment':!worlds.length&&beliefs.memory?'no sampled world satisfied public evidence within limits':!selected?'no ranked intent':
      interrupted.size?`${[...interrupted].join(', ')} interrupted`:
      stable>=2?'stable leading move':'search or tactical screening complete',
    screenedCandidates:ordered.filter(candidate=>candidate.evidence.screenedWorlds).length,deeplySearchedWorlds:searchedWorlds.size,
    distinctWorlds:distinct.size,matePlies:selected?.evidence?.forcedMatePlies,
    proofScope:selected?.evidence?.forcedMatePlies?'resolved powers and public draw history':undefined,
    diagnostics,terminalValidation,interruptedStages:[...interrupted],softOverrunMs:deadlineEnabled?Math.max(0,end-deadline):0,
    hardFailure:false,graceUsedMs,graceCompletedLayer,graceChangedMove,
    stages:options.diagnostics?{belief:afterBelief-startTime,generation:afterGeneration-afterBelief,screening:afterScreening-afterGeneration,
      mate:afterMate-afterScreening,search:afterSearch-afterMate,planning:end-afterSearch}:undefined};
}

export async function chooseAiMove(publicState:PublicState,beliefs:BeliefState):Promise<Move|null> {
  return (await chooseAiMoveReport(publicState,beliefs)).selectedMove;
}
