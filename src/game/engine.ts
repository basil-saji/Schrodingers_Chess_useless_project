export type Side = 'white' | 'black';
export type Power = 'pawn' | 'knight' | 'bishop' | 'rook' | 'queen' | 'king';
export type Visual = Power;
export type Square = { row: number; col: number };
export type Piece = { id: string; side: Side; visual: Visual; power: Power; square: Square; hasMoved: boolean; initialSquare: Square };
export type Move = { from: Square; to: Square; promotion?: Power; pieceId?: string; capturedPieceId?: string; isCastling?: boolean; isEnPassant?: boolean };
export type CastlingRights = { white: { kingSide: boolean; queenSide: boolean }; black: { kingSide: boolean; queenSide: boolean } };
export type EnPassantState = { target: Square; captureSquare: Square; pawnId: string };
export type GameState = { pieces: Piece[]; initialPieces?: Piece[]; turn: Side; lastMove?: Move; history: Move[]; castling: CastlingRights; enPassant?: EnPassantState; status: 'playing' | 'over'; winner?: Side; reason?: string; moveNumber: number; promotionsCount?: Record<Side, number>; halfMoveClock?: number; positionCounts?: Record<string, number> };
export type PublicPiece = Omit<Piece, 'power'> & { power?: Power };
export type PublicState = { pieces: PublicPiece[]; turn: Side; lastMove?: Move; history: Move[]; castling: Partial<CastlingRights>; enPassant?: EnPassantState; moveNumber: number; promotionsCount: Record<Side, number>; ownKingInCheck?: boolean };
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
  return {...initial,initialPieces:pieces.map(piece=>({...piece,square:{...piece.square},initialSquare:{...piece.initialSquare}})),positionCounts:{[positionHash(initial)]:1}};
}
function at(state:GameState,square:Square){return state.pieces.find(piece=>same(piece.square,square));}
export function positionHash(state:GameState):string{return `${state.turn}|${JSON.stringify(state.castling)}|${state.enPassant?`${key(state.enPassant.target)}:${state.enPassant.pawnId}`:'-'}|${state.pieces.map(piece=>`${piece.side}:${piece.power}:${key(piece.square)}`).sort().join(';')}`;}
function ray(state:GameState,piece:Piece,directions:Square[]){const result:Square[]=[];directions.forEach(delta=>{let square={row:piece.square.row+delta.row,col:piece.square.col+delta.col};while(inside(square)){const target=at(state,square);if(!target)result.push({...square});else{if(target.side!==piece.side)result.push({...square});break;}square={row:square.row+delta.row,col:square.col+delta.col};}});return result;}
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
  const transitState=simulate(state,piece,transit);
  const destinationState=simulate(state,piece,target);
  return !isAttacked(transitState,transit,other(piece.side))&&!isAttacked(destinationState,target,other(piece.side));
}
function enPassantTarget(state:GameState,piece:Piece,target:Square){
  const ep=state.enPassant;
  return piece.power==='pawn'&&!!ep&&same(ep.target,target)&&Math.abs(target.col-piece.square.col)===1&&target.row===piece.square.row+direction(piece.side)&&!!at(state,ep.captureSquare)&&at(state,ep.captureSquare)!.id===ep.pawnId&&at(state,ep.captureSquare)!.side!==piece.side&&at(state,ep.captureSquare)!.power==='pawn';
}
function pseudo(state:GameState,piece:Piece){
  const {row,col}=piece.square;
  if(piece.power==='bishop')return ray(state,piece,diagonals);
  if(piece.power==='rook')return ray(state,piece,orthogonals);
  if(piece.power==='queen')return ray(state,piece,[...diagonals,...orthogonals]);
  if(piece.power==='king'){
    const result=[...diagonals,...orthogonals].map(delta=>({row:row+delta.row,col:col+delta.col})).filter(inside).filter(square=>{const target=at(state,square);return !target||target.side!==piece.side;});
    [2,-2].forEach(offset=>{const target={row,col:col+offset};if(canCastle(state,piece,target))result.push(target);});
    return result;
  }
  if(piece.power==='knight')return [{row:-2,col:-1},{row:-2,col:1},{row:-1,col:-2},{row:-1,col:2},{row:1,col:-2},{row:1,col:2},{row:2,col:-1},{row:2,col:1}].map(delta=>({row:row+delta.row,col:col+delta.col})).filter(inside).filter(square=>{const target=at(state,square);return !target||target.side!==piece.side;});
  const result:Square[]=[];const dir=direction(piece.side);
  [-1,1].forEach(delta=>{const square={row:row+dir,col:col+delta};const target=inside(square)?at(state,square):undefined;if(inside(square)&&((target&&target.side!==piece.side)||enPassantTarget(state,piece,square)))result.push(square);});
  const one={row:row+dir,col};if(inside(one)&&!at(state,one)){result.push(one);const two={row:row+2*dir,col};const start=piece.side==='white'?6:1;if(!piece.hasMoved&&row===start&&inside(two)&&!at(state,two))result.push(two);}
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
    for(let step=1;step<distance;step++){
      if(at(state,{row:piece.square.row+step*Math.sign(dr),col:piece.square.col+step*Math.sign(dc)})) return false;
    }
    return true;
}
export function isAttacked(state:GameState,square:Square,by:Side){
  return inside(square)&&state.pieces.some(piece=>piece.side===by&&attacksFrom(state,piece,square));
}
export function royal(state:GameState,side:Side){return state.pieces.find(piece=>piece.side===side&&piece.power==='king');}
export function inCheck(state:GameState,side:Side){const king=royal(state,side);return !!king&&isAttacked(state,king.square,other(side));}
function doublePawn(piece:Piece,to:Square){return piece.power==='pawn'&&piece.square.col===to.col&&Math.abs(piece.square.row-to.row)===2;}
function enPassantAfter(piece:Piece,to:Square):EnPassantState|undefined {
  return doublePawn(piece,to)?{target:{row:(piece.square.row+to.row)/2,col:to.col},captureSquare:{...to},pawnId:piece.id}:undefined;
}
function simulate(state:GameState,piece:Piece,to:Square,promotion?:Power){
  const castle=castleTarget(piece,to), ep=enPassantTarget(state,piece,to), capturedId=ep?state.enPassant?.pawnId:at(state,to)?.side!==piece.side?at(state,to)?.id:undefined;
  let pieces=state.pieces.filter(candidate=>candidate.id!==capturedId).map(candidate=>candidate.id===piece.id?{...candidate,square:{...to},hasMoved:true,power:promotion??candidate.power}:candidate);
  if(castle){const rook=at(state,{row:piece.square.row,col:rookColumn(to)}),rookTarget={row:piece.square.row,col:to.col===6?5:3};if(rook)pieces=pieces.map(candidate=>candidate.id===rook.id?{...candidate,square:rookTarget,hasMoved:true}:candidate);}
  return {...state,pieces};
}
function keepsKingSafe(state: GameState, piece: Piece, to: Square) {
  return !inCheck(simulate(state, piece, to), piece.side);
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
  return state.pieces.filter(piece=>piece.side===side).flatMap(piece=>legalMoves(state,piece).flatMap(to=>moveChoices(piece,to)));
}
function updateCastling(rights:CastlingRights,piece:Piece,captured?:Piece){const next:CastlingRights={white:{...rights.white},black:{...rights.black}};if(piece.power==='king'){next[piece.side].kingSide=false;next[piece.side].queenSide=false;}if(piece.power==='rook'&&piece.square.row===rank(piece.side)){if(piece.square.col===7)next[piece.side].kingSide=false;if(piece.square.col===0)next[piece.side].queenSide=false;}if(captured?.power==='rook'&&captured.square.row===rank(captured.side)){if(captured.square.col===7)next[captured.side].kingSide=false;if(captured.square.col===0)next[captured.side].queenSide=false;}return next;}
export function isInsufficientMaterial(state:GameState):boolean{const active=state.pieces; if(active.length===2)return active.every(piece=>piece.power==='king'); if(active.length!==3)return false; const nonKings=active.filter(piece=>piece.power!=='king'); return active.filter(piece=>piece.power==='king').length===2&&nonKings.length===1&&(nonKings[0].power==='bishop'||nonKings[0].power==='knight');}
export function applyMove(state:GameState,move:Move):GameState|null{
  const piece=at(state,move.from);if(!piece||piece.side!==state.turn||!pseudo(state,piece).some(square=>same(square,move.to))||!keepsKingSafe(state,piece,move.to))return null;
  const ep=enPassantTarget(state,piece,move.to), captured=ep?at(state,state.enPassant!.captureSquare):at(state,move.to);const promotionRank=piece.power==='pawn'&&(move.to.row===0||move.to.row===7);const promotion=promotionRank?(move.promotion??'queen'):undefined;
  if(promotion&&!promotionPowers.some(power=>power===promotion))return null;
  const next=simulate(state,piece,move.to,promotion), nextTurn=other(state.turn), nextCastling=updateCastling(state.castling,piece,captured), nextEnPassant=enPassantAfter(piece,move.to);
  const recorded={...move,promotion,pieceId:piece.id,capturedPieceId:captured?.id,isCastling:castleTarget(piece,move.to),isEnPassant:!!ep}, halfMoveClock=piece.power==='pawn'||!!captured?0:(state.halfMoveClock??0)+1;
  const future={...next,turn:nextTurn,castling:nextCastling,enPassant:nextEnPassant,halfMoveClock};
  const previousCounts=halfMoveClock===0?{}:state.positionCounts??{[positionHash(state)]:1};
  const nextHash=positionHash(future); const positionCounts={...previousCounts,[nextHash]:(previousCounts[nextHash]??0)+1};
  const promotionsCount = state.promotionsCount ?? {white:0,black:0};
  if(captured?.power==='king') return {...future,lastMove:recorded,history:[...state.history,recorded],positionCounts,moveNumber:state.moveNumber+(state.turn==='black'?1:0),promotionsCount:{...promotionsCount,[state.turn]:promotionsCount[state.turn]+(promotion?1:0)},status:'over',winner:state.turn,reason:'King captured'};
  const canMove=hasLegalMove(future);
  const checkmate=!canMove&&inCheck(future,nextTurn); const insufficient=isInsufficientMaterial(future); const automaticDraw=!checkmate&&!insufficient&&(halfMoveClock>=100||positionCounts[nextHash]>=3); const status=canMove&&!automaticDraw&&!insufficient?'playing':'over';
  const reason=checkmate?'Checkmate':insufficient?'Draw by Insufficient Material':automaticDraw?(halfMoveClock>=100?'Draw by 50-Move Rule':'Draw by Threefold Repetition'):status==='over'?'Stalemate':undefined;
  return {...future,lastMove:recorded,history:[...state.history,recorded],positionCounts,moveNumber:state.moveNumber+(state.turn==='black'?1:0),promotionsCount:{...promotionsCount,[state.turn]:promotionsCount[state.turn]+(promotion?1:0)},status,winner:checkmate?state.turn:undefined,reason};
}

/** Ends the authoritative game when the human forfeits. */
export function forfeitGame(state:GameState,winner:Side):GameState {
  if(state.status==='over') return state;
  return {...state,status:'over',winner,reason:'Forfeit'};
}

export type BeliefDistribution = Partial<Record<Power, number>>;
export type BeliefState = Record<string, Power[] | number | Side | BeliefDistribution | Record<Power, number>> & {
  promotionsCount: number;
  observer: Side;
  /** Optional confidence data. The candidate arrays remain supported for save compatibility. */
  probabilities?: Record<string, BeliefDistribution>;
  observations?: Record<string, number>;
};
const allPowers: Power[] = ['pawn','knight','bishop','rook','queen','king'];
const standardCapacity: Record<Power, number> = {pawn:8,knight:2,bishop:2,rook:2,queen:1,king:1};
const value: Record<Power, number> = {pawn:100,knight:320,bishop:330,rook:500,queen:900,king:20000};

function publicMove({from,to,promotion,pieceId,capturedPieceId,isCastling,isEnPassant}:Move):Move {
  return {from:{...from},to:{...to},promotion,pieceId,capturedPieceId,isCastling,isEnPassant};
}

export function toPublicState(state:GameState,observer:Side):PublicState {
  const enPassant=state.enPassant;
  return {
    pieces:state.pieces.map(({id,side,visual,power,square,initialSquare,hasMoved})=>({
      id,side,visual,square:{...square},initialSquare:{...initialSquare},hasMoved,
      ...(side===observer?{power}:{})
    })),
    turn:state.turn,lastMove:state.lastMove&&publicMove(state.lastMove),history:state.history.map(publicMove),
    castling:{[observer]:{...state.castling[observer]}},
    enPassant:enPassant&&{target:{...enPassant.target},captureSquare:{...enPassant.captureSquare},pawnId:enPassant.pawnId},
    moveNumber:state.moveNumber,promotionsCount:{...(state.promotionsCount??{white:0,black:0})},
    ownKingInCheck:state.turn===observer?inCheck(state,observer):undefined
  };
}

/** Deterministic public fallback order. Only the rules engine tests these intents. */
export function applyAiIntent(state:GameState,view:PublicState,ranked:readonly Move[]) {
  for(const move of ranked) {
    const next=applyMove(state,move);
    if(next) return {next,fallback:false};
  }
  // Try every destination in a fixed order when the sampled worlds provide no legal intent.
  for(const piece of view.pieces) {
    if(piece.side!==view.turn) continue;
    for(let row=0;row<8;row++) for(let col=0;col<8;col++) {
      const to={row,col};
      const next=applyMove(state,{from:piece.square,to});
      if(next) return {next,fallback:true};
    }
  }
  return null;
}

export function createBeliefs(state:{pieces:ReadonlyArray<Pick<PublicPiece,'id'|'side'>>;promotionsCount?:Record<Side,number>},observer:Side):BeliefState{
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

/** Incorporates only public evidence; it never turns a belief into engine ground truth. */
export function updateBeliefs(previousBeliefs:BeliefState, previous:PublicState, current:PublicState):BeliefState {
  const next:Record<string,Power[]> = Object.fromEntries(Object.entries(previousBeliefs).filter(([id,candidates])=>Array.isArray(candidates)).map(([id,candidates])=>[id,[...(candidates as Power[])]]));
  const probabilities:Record<string,BeliefDistribution>=Object.fromEntries(Object.entries(previousBeliefs.probabilities??{}).map(([id,distribution])=>[id,{...distribution}]));
  const observations={...(previousBeliefs.observations??{})};
  let promotionsCount=previousBeliefs.promotionsCount;
  const move=current.lastMove; if(!move) return Object.assign(next,{promotionsCount:previousBeliefs.promotionsCount,observer:previousBeliefs.observer,probabilities,observations}) as BeliefState;
  const moved=previous.pieces.find(piece=>same(piece.square,move.from));
  if(moved?.side===other(previousBeliefs.observer)){
    const candidates=next[moved.id] ?? allPowers;
    const compatible=allPowers.filter(power=>movementShape(power,move.from,move.to,previous,moved.side));
    const observed=candidates.filter(power=>compatible.includes(power));
    next[moved.id]=observed.length?observed:compatible;
    const oldDistribution=probabilities[moved.id];
    const updated:BeliefDistribution={};
    const observedCapture=!!previous.pieces.find(piece=>same(piece.square,move.to)&&piece.side===previousBeliefs.observer);
    for(const power of next[moved.id]) {
      const likelihood=!observedCapture&&!current.ownKingInCheck&&hasTacticalAlternative(power,moved,previous)?0.8:1;
      updated[power]=(oldDistribution?.[power]??standardCapacity[power]/16)*likelihood;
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
  const promoted=new Set(current.history.flatMap(item=>item.promotion&&item.pieceId?[item.pieceId]:[]));
  const roster=Object.entries(next).map(([id,powers])=>({id,powers:promoted.has(id)?['pawn' as const]:powers}));
  if(roster.length===16&&fitsDistribution(roster)) {
    for(const unit of roster) {
      if(promoted.has(unit.id)||unit.powers.length===1) continue;
      next[unit.id]=unit.powers.filter(power=>fitsDistribution(roster,unit.id,power));
      probabilities[unit.id]=normaliseDistribution(Object.fromEntries(next[unit.id].map(power=>
        [power,probabilities[unit.id]?.[power]??standardCapacity[power]])));
    }
  }
  promotionsCount=current.promotionsCount[other(previousBeliefs.observer)];
  return Object.assign(next,{promotionsCount,observer:previousBeliefs.observer,probabilities,observations}) as unknown as BeliefState;
}

/** Bipartite matching preserves every power supported by some full initial distribution. */
function fitsDistribution(roster:Array<{id:string;powers:Power[]}>,fixedId?:string,fixedPower?:Power):boolean {
  const slots: Array<string|undefined>=Array(powers.length);
  const byId=new Map(roster.map(unit=>[unit.id,unit.powers]));
  const place=(id:string,seen:Set<number>):boolean=>{
    const candidates=id===fixedId?[fixedPower!]:byId.get(id)!;
    for(let index=0;index<powers.length;index++) {
      if(seen.has(index)||!candidates.includes(powers[index])) continue;
      seen.add(index);
      if(!slots[index]||place(slots[index]!,seen)) {
        slots[index]=id;
        return true;
      }
    }
    return false;
  };
  return roster.every(unit=>place(unit.id,new Set()));
}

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
    if(move.isCastling||firstMove.get(moved.id)===ply-1&&move.from.row===rank(moved.side)&&
      (moved.power==='king'&&move.from.col===4||moved.power==='rook'&&(move.from.col===0||move.from.col===7))) recordPositions=false;
    const pieces=previous.pieces.map(piece=>piece.id===moved.id?{...piece,square:move.from}:piece);
    const prior=world.history[ply-2];
    const priorMover=prior?.pieceId?pieces.find(piece=>piece.id===prior.pieceId):undefined;
    previous={...previous,pieces,castling:rightsAt(pieces,ply-1),turn:other(previous.turn),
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

/** Completes hidden powers subject to candidate sets and per-side global capacities. */
export function sampledWorlds(publicState:PublicState, beliefs:BeliefState, count=2, random:RandomSource=secureRandom):GameState[] {
  const hidden=publicState.pieces.filter(piece=>piece.power===undefined);
  const base=worldFromPublic(publicState);
  if(!hidden.length) return [reconstructHistory(base,beliefs.observer)];
  const hiddenSide=other(beliefs.observer), limits={...standardCapacity};
  for(const move of publicState.history) {
    if(move.promotion&&move.pieceId&&Array.isArray(beliefs[move.pieceId])) {
      limits.pawn-=1;
      limits[move.promotion]+=1;
    }
    const captured=move.capturedPieceId?beliefs[move.capturedPieceId]:undefined;
    if(Array.isArray(captured)&&captured.length===1) limits[captured[0]]-=1;
  }
  const known={pawn:0,knight:0,bishop:0,rook:0,queen:0,king:0};
  for(const piece of publicState.pieces) if(piece.side===hiddenSide&&piece.power) known[piece.power]+=1;
  const worlds:GameState[]=[];
  for(let attempt=0;attempt<count*20&&worlds.length<count;attempt++){
    const used={...known}, assignment:Record<string,Power>={};
    const candidates=shuffle(hidden,random).map(piece=>{
      const options=beliefs[piece.id];
      const powers:Power[]=publicState.enPassant?.pawnId===piece.id?['pawn']:
        Array.isArray(options)&&options.length?options:allPowers;
      return {id:piece.id, powers:weightedOrder(powers,piece.id,beliefs,random)};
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
    const world={...base,pieces:base.pieces.map(piece=>assignment[piece.id]?{...piece,power:assignment[piece.id]}:piece)};
    if(publicState.ownKingInCheck===undefined||inCheck(world,beliefs.observer)===publicState.ownKingInCheck) worlds.push(world);
  }
  return worlds.map(world=>reconstructHistory(world,beliefs.observer));
}

const makePst=(power:Power,endgame:boolean)=>Array.from({length:64},(_,index)=>{const row=Math.floor(index/8),col=index%8,center=3.5-Math.max(Math.abs(3.5-row),Math.abs(3.5-col));if(power==='pawn')return (7-row)*(endgame?7:4)+Math.max(0,3-Math.abs(3.5-col));if(power==='knight')return center*(endgame?9:6)-Math.abs(row-3.5)*(endgame?1:2);if(power==='bishop')return center*(endgame?6:4)+(row===col||row+col===7?3:0);if(power==='rook')return (7-row)*(endgame?2:1)+(col===0||col===7?0:2);if(power==='queen')return center*(endgame?3:2);return endgame?center*8:((row>=6?8:0)-Math.max(0,center)*2);});
const pstMid:Record<Power,number[]>=Object.fromEntries((['pawn','knight','bishop','rook','queen','king'] as Power[]).map(power=>[power,makePst(power,false)])) as Record<Power,number[]>;
const pstEnd:Record<Power,number[]>=Object.fromEntries((['pawn','knight','bishop','rook','queen','king'] as Power[]).map(power=>[power,makePst(power,true)])) as Record<Power,number[]>;
const phaseWeight:Record<Power,number>={pawn:0,knight:1,bishop:1,rook:2,queen:4,king:0};
function gamePhase(state:GameState){return Math.min(1,state.pieces.reduce((sum,piece)=>sum+phaseWeight[piece.power],0)/24);}
function pstBonus(piece:Piece,phase:number):number{const row=piece.side==='white'?7-piece.square.row:piece.square.row,index=row*8+piece.square.col;return pstMid[piece.power][index]*phase+pstEnd[piece.power][index]*(1-phase);}
function mobilityScore(state:GameState,side:Side){const weights:Record<Power,number>={pawn:1,knight:2,bishop:3,rook:3,queen:4,king:1};return state.pieces.filter(piece=>piece.side===side).reduce((sum,piece)=>sum+pseudo(state,piece).length*weights[piece.power],0);}
function kingSafety(state:GameState,side:Side,phase:number){const king=royal(state,side);if(!king)return 0;const direction=side==='white'?-1:1;let shield=0;for(let offset=-1;offset<=1;offset+=1){const square={row:king.square.row+direction,col:king.square.col+offset};if(state.pieces.some(piece=>piece.side===side&&piece.power==='pawn'&&same(piece.square,square)))shield+=8;}return shield*phase;}

const centerDistance=(square:Square)=>Math.max(Math.abs(3.5-square.row),Math.abs(3.5-square.col));
const chebyshev=(a:Square,b:Square)=>Math.max(Math.abs(a.row-b.row),Math.abs(a.col-b.col));
function materialEdge(state:GameState,forSide:Side){const enemy=other(forSide);const sum=(side:Side)=>state.pieces.filter(piece=>piece.side===side).reduce((total,piece)=>total+value[piece.power],0);return sum(forSide)-sum(enemy);}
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
          if(at(after,square)) { moves+=3; break; }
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

export function evaluateChampion(state:GameState,forSide:Side='black'):number {
  if(state.status==='over')return state.winner?(state.winner===forSide?MATE_SCORE:-MATE_SCORE):DRAW_SCORE;
  const enemy=other(forSide); let score=0;const phase=gamePhase(state);
  for(const piece of state.pieces){
    const sign=piece.side===forSide?1:-1;
    let contribution=value[piece.power]+pstBonus(piece,phase);
    const attacked=isAttacked(state,piece.square,enemy), defended=isAttacked(state,piece.square,piece.side);
    // Stronger hanging-piece logic: almost full value loss when hanging, extra for high-value
    if(attacked&&!defended&&piece.power!=='king'){
      const hangFactor=piece.power==='queen'||piece.power==='rook'?1.05:0.92;
      contribution-=value[piece.power]*hangFactor;
    }
    score+=sign*contribution;
  }
  // More aggressive check rewards / penalties
  if(inCheck(state,enemy)) score+=40+Math.round(phase*45);
  if(inCheck(state,forSide)) score-=55+Math.round(phase*45);
  score+=(mobilityScore(state,forSide)-mobilityScore(state,enemy))*((phase*2.2+1)/3);
  score+=kingSafety(state,forSide,phase)-kingSafety(state,enemy,phase);
  score+=mopUpBonus(state,forSide)-mopUpBonus(state,enemy);
  score-=kingRadiusExposurePenalty(state,forSide);
  score+=kingRadiusExposurePenalty(state,enemy)*0.7;
  // Core new terms for the reported problems
  score-=infiltratorPenalty(state,forSide);           // punish enemy pieces deep on our side
  score+=infiltratorPenalty(state,enemy)*0.85;       // reward our own infiltration
  score+=attackPressure(state,forSide)-attackPressure(state,enemy)*0.7;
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
export function zobristHash(state:GameState):number{let hash=state.turn==='white'?0x9e3779b9:0x85ebca6b;for(const piece of state.pieces){const index=((piece.side==='white'?0:1)*64+piece.square.row*8+piece.square.col)*6+powerIndex[piece.power];hash^=zobristTable[index];if(piece.hasMoved)hash^=zobristTable[768+piece.square.row*8+piece.square.col];}const rights=state.castling;hash^=rights.white.kingSide?0x13579bdf:0;hash^=rights.white.queenSide?0x2468ace0:0;hash^=rights.black.kingSide?0x369c2581:0;hash^=rights.black.queenSide?0x48ace013:0;if(state.enPassant)hash^=zobristTable[768+state.enPassant.target.row*8+state.enPassant.target.col];return hash|0;}
export type SearchTelemetry = { nodes:number; ttHits:number; ttStores:number; quiescenceNodes:number };
type SearchContext = { deadline: number; table: Map<string, number>; timedOut: boolean; aiSide: Side; killers: Map<number,string[]>; history: Map<string,number>; telemetry?:SearchTelemetry; drawValue?:number };
export const AI_SEARCH_TIME_BUDGET_MS=1800;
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
function isPromotionMove(state:GameState,move:Move):boolean { const piece=at(state,move.from); return !!piece&&piece.power==='pawn'&&(move.to.row===0||move.to.row===7); }
function givesCheckAfter(state:GameState,move:Move):boolean{const moving=at(state,move.from);if(!moving)return false;const next=simulate(state,moving,move.to,move.promotion);return inCheck(next,other(state.turn));}
function quiescence(state:GameState,alpha:number,beta:number,aiSide:Side,depthGuard=8,context?:SearchContext,ply=0):number{
  if(context){context.telemetry??={nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0};context.telemetry.quiescenceNodes+=1;}
  const terminal=terminalScore(state,aiSide,ply,context?.drawValue);if(terminal!==undefined)return terminal;
  if(context&&performance.now()>=context.deadline){context.timedOut=true;return evaluateChampion(state,aiSide);}
  const moves=allLegalMoves(state,state.turn);if(!moves.length)return inCheck(state,state.turn)?(state.turn===aiSide?-MATE_SCORE+ply:MATE_SCORE-ply):DRAW_SCORE;
  const maximizing=state.turn===aiSide, evading=inCheck(state,state.turn), standPat=evaluateChampion(state,aiSide);
  // A side in check cannot "stand pat" - it must resolve the check, even via a quiet move, so every legal evasion is searched.
  if(depthGuard<=-2) return standPat;
  if(!evading){
    if(depthGuard<=0)return standPat;
    if(maximizing){if(standPat>=beta)return beta;alpha=Math.max(alpha,standPat);}else{if(standPat<=alpha)return alpha;beta=Math.min(beta,standPat);}
  }
  // Prioritise captures of high-value / infiltrating pieces and checks; when in check, every legal escape is a candidate
  const noisyMoves=(evading?moves:moves.filter(move=>isCaptureMove(state,move)||isPromotionMove(state,move)||givesCheckAfter(state,move)))
    .map(move=>({move,order:moveOrderValue(state,move)}))
    .sort((a,b)=>b.order-a.order);
  if(!noisyMoves.length)return standPat;
  for(const {move} of noisyMoves){if(context&&performance.now()>=context.deadline){context.timedOut=true;break;}const next=applyMove(state,move);if(!next)continue;const score=quiescence(next,alpha,beta,aiSide,depthGuard-1,context,ply+1);if(maximizing){alpha=Math.max(alpha,score);if(alpha>=beta)break;}else{beta=Math.min(beta,score);if(beta<=alpha)break;}}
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
  const next=moving?simulate(state,moving,move.to,move.promotion):undefined;
  if(next&&inCheck(next,other(state.turn))) score+=6500; // checks first
  // Prefer moves that attack the enemy king more closely in endgames
  if(next){
    const theirKing=royal(next,other(state.turn));
    if(theirKing&&moving){
      const before=chebyshev(moving.square,theirKing.square);
      const after=chebyshev(move.to,theirKing.square);
      if(after<before) score+=180*(before-after);
    }
  }
  const id=moveKey(move);
  if(context?.killers.get(ply)?.includes(id)) score+=4500;
  score+=context?.history.get(id)??0;
  return score;
}
function positionKey(state:GameState,depth:number,extension:number,drawValue:number){
  // Positions before the most recent irreversible move cannot recur.
  const reversible=state.halfMoveClock??0;
  const counts=reversible?Object.entries(state.positionCounts??{})
    .sort(([a],[b])=>a.localeCompare(b)).map(([hash,count])=>`${hash}:${count}`).join(';'):'';
  return `${zobristHash(state)}|${depth}|${extension}|${drawValue}|${reversible}|${counts}`;
}

function createsTacticalThreat(before:GameState,after:GameState,move:Move):boolean {
  const piece=at(after,move.to);
  if(!piece||piece.power==='king'||piece.power==='pawn') return false;
  const targets=after.pieces.filter(target=>target.side!==piece.side&&value[target.power]>=value.knight);
  const attacked=targets.filter(target=>attacksFrom(after,piece,target.square));
  const former=at(before,move.from)!;
  if(attacked.length>=2&&attacked.some(target=>!attacksFrom(before,former,target.square))) return true;
  if(piece.power==='knight') return false;
  return attacked.some(front=>{
    const behind={...after,pieces:after.pieces.filter(target=>target.id!==front.id)};
    return targets.some(target=>target.id!==front.id&&attacksFrom(behind,piece,target.square)
      &&!attacksFrom(after,piece,target.square));
  });
}

export function search(state:GameState,depth:number,alpha=-Infinity,beta=Infinity,context?:SearchContext,ply=0,extension=1):number {
  if(!context)context={deadline:performance.now()+DIRECT_SEARCH_TIME_BUDGET_MS,table:new Map(),timedOut:false,aiSide:'black',killers:new Map(),history:new Map(),telemetry:{nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0}};
  context.telemetry??={nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0};
  context.telemetry.nodes+=1;
  const aiSide=context.aiSide,terminal=terminalScore(state,aiSide,ply,context.drawValue);if(terminal!==undefined)return terminal;
  if(context&&performance.now()>=context.deadline){context.timedOut=true;return evaluateChampion(state,aiSide);}
  if(depth<=0)return quiescence(state,alpha,beta,aiSide,QUIESCENCE_DEPTH,context,ply);
  const cacheKey=positionKey(state,depth,extension,context.drawValue??0), alphaStart=alpha, betaStart=beta;
  const cached=context.table.get(cacheKey);
  if(cached!==undefined){context.telemetry.ttHits+=1;return restoreTtScore(cached,ply);}
  const moves=allLegalMoves(state,state.turn)
    .map(move=>({move,order:moveOrderValue(state,move,context,ply)}))
    .sort((a,b)=>b.order-a.order);
  if(!moves.length)return inCheck(state,state.turn)?(state.turn===aiSide?-MATE_SCORE+ply:MATE_SCORE-ply):DRAW_SCORE;
  const maximizing=state.turn===aiSide; let best=maximizing?-Infinity:Infinity;
  for(const {move} of moves){if(performance.now()>=context.deadline){context.timedOut=true;break;} const next=applyMove(state,move); if(!next) continue;
    const extend=depth===1&&extension>0&&!isCaptureMove(state,move)&&createsTacticalThreat(state,next,move)?1:0;
    const score=search(next,depth-1+extend,alpha,beta,context,ply+1,extension-extend);
    if(maximizing){best=Math.max(best,score);alpha=Math.max(alpha,best);}else{best=Math.min(best,score);beta=Math.min(beta,best);} if(beta<=alpha){if(context&&!isCaptureMove(state,move)){const id=moveKey(move),list=context.killers.get(ply)??[];if(!list.includes(id))context.killers.set(ply,[id,...list].slice(0,2));context.history.set(id,(context.history.get(id)??0)+depth*depth);}break;}
  }
  if(!context.timedOut&&best>alphaStart&&best<betaStart){
    context.table.set(cacheKey,storeTtScore(best,ply));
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
    if(!pseudo(state,attacker).some(to=>same(to,target))) continue;
    for(const move of moveChoices(attacker,target)) {
      const next=simulate(state,attacker,target,move.promotion);
      if(inCheck(next,attacker.side)) continue;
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
function immediateReplyLoss(state: GameState, baseline = false): number {
  let worstLoss=0;
  const attackerSide=state.turn, defenderSide=other(attackerSide);
  for(const attacker of state.pieces){
    if(attacker.side!==attackerSide) continue;
    for(const target of pseudo(state,attacker)){
      const captured=at(state,target)??(enPassantTarget(state,attacker,target)?at(state,state.enPassant!.captureSquare):undefined);
      for(const move of moveChoices(attacker,target)) {
        if(baseline&&move.promotion&&move.promotion!=='queen') continue;
        const reply={...simulate(state,attacker,target,move.promotion),turn:defenderSide,enPassant:enPassantAfter(attacker,target)};
        const checking=inCheck(reply,defenderSide);
        if(!captured&&!move.promotion&&!checking||inCheck(reply,attackerSide)) continue;
        if(captured?.power==='king'||checking&&!hasLegalMove(reply)) return MATE_SCORE-2;
        const gain=exchangeGain(captured,move.promotion);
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

function forcedWin(state:GameState,side:Side,remaining:number,deadline:number):boolean {
  if(state.status==='over') return state.winner===side;
  if(!remaining||performance.now()>=deadline) return false;
  const moves=allLegalMoves(state,state.turn).map(move=>({move,order:moveOrderValue(state,move)}))
    .sort((a,b)=>b.order-a.order);
  if(!moves.length) return state.turn!==side&&inCheck(state,state.turn);
  const wins=({move}:typeof moves[number])=>forcedWin(applyMove(state,move)!,side,remaining-1,deadline);
  return state.turn===side?moves.some(wins):moves.every(wins);
}

function observedReply(state:GameState):string {
  const move=state.lastMove!;
  return [moveKey(move),move.capturedPieceId??'',Number(move.isCastling),Number(move.isEnPassant),
    state.enPassant?.pawnId??'',Number(inCheck(state,state.turn)),state.reason??''].join('|');
}

/** The reply is public. Our continuation must be the same in worlds with that reply. */
function planSharedReply(positions:GameState[],side:Side,deadline:number):number|undefined {
  const branches=new Map<string,Array<{world:number;state:GameState;order:number}>>();
  const considered=new Set<string>();
  for(const [world,state] of positions.entries()) {
    if(performance.now()>=deadline) return;
    if(state.status==='over') continue;
    const replies=allLegalMoves(state,state.turn).map(move=>{
      const next=applyMove(state,move)!;
      const score=terminalScore(next,side,2,rootDrawValue(state,side));
      const order=score??(materialEdge(next,side)-moveOrderValue(state,move)*0.015);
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
    const responses=allLegalMoves(first,side).map(move=>({move,order:moveOrderValue(first,move)}))
      .sort((a,b)=>b.order-a.order);
    let best=-Infinity, bestScores:number[]=[];
    let tried=0;
    for(const {move} of responses) {
      if(performance.now()>=deadline) return;
      const next=branch.map(({state})=>applyMove(state,move));
      if(next.some(state=>!state)) continue;
      const scores=next.map(state=>{
        const position=state!;
        return terminalScore(position,side,3,rootDrawValue(first,side))
          ??evaluateChampion(position,side)-immediateReplyLoss(position);
      });
      const score=robustScore(scores);
      if(score>best) { best=score; bestScores=scores; }
      if(++tried>=5) break;
    }
    branch.forEach(({world,state},index)=>{
      const score=terminalScore(state,side,2,rootDrawValue(positions[world],side))??bestScores[index]??-MATE_SCORE;
      worst[world]=Math.min(worst[world],score);
    });
  }
  if(worst.every(Number.isFinite)) return robustScore(worst);
}

type RootEvidence = {
  coverage:number; immediateMates:number; worstReplyLoss:number; draws:number;
  searchedDepth?:number; tacticalExtensions?:number; forcedMatePlies?:number; sharedReplyScore?:number;
};
export type AiCandidate = {move:Move;perWorld:number[];average:number;evidence?:RootEvidence};
export type AiSearchReport = { elapsedMs:number; completedDepth:number; nodes:number; ttHits:number; ttStores:number; quiescenceNodes:number; sampledWorlds:number; perWorldRootScores:number[]; finalCandidateScores:AiCandidate[]; selectedMove:Move|null; timedOut:boolean; rootCandidates:number };
export type AiSearchOptions = { random?:RandomSource; timeBudgetMs?:number; planning?:boolean; safety?:'one-recapture'|'exchange' };

export async function chooseAiMoveReport(publicState:PublicState,beliefs:BeliefState,options:AiSearchOptions={}):Promise<AiSearchReport> {
  const aiSide=beliefs.observer;
  const budget=options.timeBudgetMs??AI_SEARCH_TIME_BUDGET_MS;
  const startTime=performance.now(), deadline=startTime+budget;
  const worlds=sampledWorlds(publicState,beliefs,3,options.random);
  const assignments=worlds.map(world=>world.pieces.map(piece=>piece.power).join('/'));
  const distinct=new Set(assignments);
  const candidates=new Map<string,{move:Move; positions:Array<GameState|null>}>();
  const lastOwnMove=publicState.history.length>=2?publicState.history[publicState.history.length-2]:undefined;
  for(const [index,world] of worlds.entries()){
    const duplicate=assignments.indexOf(assignments[index]);
    if(duplicate!==index) {
      for(const candidate of candidates.values()) candidate.positions[index]=candidate.positions[duplicate];
      continue;
    }
    for(const move of allLegalMoves(world,aiSide)){
      const id=moveKey(move);
      const candidate=candidates.get(id)??{move,positions:worlds.map(()=>null)};
      candidate.positions[index]=applyMove(world,move);
      candidates.set(id,candidate);
    }
  }
  // Finish the immediate defense pass before reserving time for deeper search.
  const ordered=[...candidates.values()].map(({move,positions})=>{
    const evidence:RootEvidence={coverage:positions.filter(Boolean).length,immediateMates:0,worstReplyLoss:0,draws:0};
    const perWorld:number[]=[];
    for(const [index,position] of positions.entries()) {
      const duplicate=assignments.indexOf(assignments[index]);
      if(duplicate!==index) {
        perWorld.push(perWorld[duplicate]);
        if(position?.status==='over'&&!position.winner) evidence.draws++;
        if(perWorld[duplicate]===-MATE_SCORE+2) evidence.immediateMates++;
        continue;
      }
      const score=()=>{
        if(!position) return -MATE_SCORE;
        const terminal=terminalScore(position,aiSide,1,rootDrawValue(worlds[index],aiSide));
        if(position.status==='over'&&!position.winner) evidence.draws++;
        if(terminal!==undefined) return terminal;
        const loss=immediateReplyLoss(position,options.safety==='one-recapture');
        if(loss>=MATE_SCORE-2) { evidence.immediateMates++; return -loss; }
        evidence.worstReplyLoss=Math.max(evidence.worstReplyLoss,loss);
        const gain=materialEdge(position,aiSide)-materialEdge(worlds[index],aiSide);
        const endgame=position.pieces.length<=6?evaluateChampion(position,aiSide)*0.22:0;
        return gain-loss*1.25+endgame+moveOrderValue(worlds[index],move)/1000;
      };
      perWorld.push(score());
    }
    const average=perWorld.reduce((sum,score)=>sum+score,0)/worlds.length;
    const priority=robustScore(perWorld);
    return {move,positions,perWorld,average,priority,evidence,coverage:evidence.coverage,immediateMates:evidence.immediateMates};
  }).sort((a,b)=>a.immediateMates-b.immediateMates||b.coverage-a.coverage||b.priority-a.priority);
  const first=ordered[0];
  const isSearchable=(candidate:typeof first)=>candidate.coverage===first?.coverage&&candidate.immediateMates===first?.immediateMates;
  const searchable=ordered.filter(isSearchable);
  const resolved=publicState.pieces.filter(piece=>piece.side!==aiSide)
    .every(piece=>{
      const candidates=beliefs[piece.id];
      return piece.power||Array.isArray(candidates)&&candidates.length===1;
    })
    ||publicState.pieces.filter(piece=>piece.side!==aiSide).length===1;
  const mateDeadline=Math.min(deadline,performance.now()+budget*0.14);
  if(resolved&&distinct.size===1&&worlds[0].pieces.length<=5&&materialEdge(worlds[0],aiSide)>=300) {
    for(const plies of [1,3,5]) {
      for(const candidate of searchable) {
        if(plies>1&&performance.now()>=mateDeadline) break;
        const next=candidate.positions[0];
        if(next&&forcedWin(next,aiSide,plies-1,mateDeadline)) {
          candidate.evidence.forcedMatePlies=plies;
          candidate.average=MATE_SCORE-plies;
          candidate.priority=MATE_SCORE-plies;
          candidate.perWorld=candidate.perWorld.map(()=>MATE_SCORE-plies);
        }
      }
      if(searchable.some(candidate=>candidate.evidence.forcedMatePlies)||performance.now()>=mateDeadline) break;
    }
    searchable.sort((a,b)=>b.priority-a.priority);
  }
  const table=new Map<string,number>();
  const telemetry:SearchTelemetry={nodes:0,ttHits:0,ttStores:0,quiescenceNodes:0};
  let completedDepth=0, timedOut=performance.now()>=deadline;
  const asReport=({move,perWorld,average,evidence}:typeof first):AiCandidate=>({move,perWorld,average,evidence});
  const excluded=ordered.filter(candidate=>!isSearchable(candidate)).map(asReport);
  let finalCandidateScores=[...searchable.map(asReport),...excluded];
  const planning=options.planning!==false&&distinct.size>1&&searchable.length>1;
  const searchDeadline=planning?deadline-budget*0.24:deadline;
  for(let depth=1;searchable.length&&!timedOut&&depth<=9&&!searchable[0].evidence.forcedMatePlies;depth+=1){
    const context:SearchContext={deadline:searchDeadline,table,timedOut:false,aiSide,killers:new Map(),history:new Map(),telemetry};
    const depthScores:Array<AiCandidate & {priority:number;tacticalPriority:number}>=[];
    for(const {move,positions,priority,evidence} of searchable){
      if(performance.now()>=searchDeadline){context.timedOut=true;break;}
      const perWorld:number[]=[];
      const extended:boolean[]=[];
      for(const [index,next] of positions.entries()){
        const duplicate=assignments.indexOf(assignments[index]);
        if(duplicate!==index) {
          perWorld.push(perWorld[duplicate]);
          extended.push(extended[duplicate]);
          continue;
        }
        context.drawValue=rootDrawValue(worlds[index],aiSide);
        const tactical=!!next&&!isCaptureMove(worlds[index],move)&&createsTacticalThreat(worlds[index],next,move);
        extended.push(tactical);
        perWorld.push(next?search(next,depth-1+(tactical?1:0),-Infinity,Infinity,context,1,tactical?0:1):-MATE_SCORE);
        if(context.timedOut) break;
      }
      if(context.timedOut) break;
      const average=perWorld.reduce((sum,score)=>sum+score,0)/worlds.length;
      const reverse=lastOwnMove&&same(move.from,lastOwnMove.to)&&same(move.to,lastOwnMove.from)&&!isCaptureMove(worlds[0],move);
      const kingHunt=worlds[0].pieces.length<=6&&materialEdge(worlds[0],aiSide)>=400;
      const rankScore=robustScore(perWorld)-(reverse&&(kingHunt||Math.abs(average)<MATE_TT_THRESHOLD)?75:0);
      depthScores.push({move,perWorld,average,evidence:{...evidence,searchedDepth:depth,
        tacticalExtensions:extended.filter(Boolean).length},priority:rankScore,tacticalPriority:priority});
    }
    if(context.timedOut){timedOut=true;break;}
    depthScores.sort((a,b)=>b.priority-a.priority||b.tacticalPriority-a.tacticalPriority);
    const order=new Map(depthScores.map(({move},index)=>[moveKey(move),index]));
    searchable.sort((a,b)=>order.get(moveKey(a.move))!-order.get(moveKey(b.move))!);
    finalCandidateScores=[...depthScores.map(({move,perWorld,average,evidence})=>({move,perWorld,average,evidence})),...excluded];
    completedDepth=depth;
  }
  if(planning&&performance.now()<deadline&&Math.abs(finalCandidateScores[0]?.average??0)<MATE_TT_THRESHOLD) {
    const best=searchable.slice(0,3);
    const planned=best.map(candidate=>{
      const positions=new Map<string,GameState>();
      candidate.positions.forEach((position,index)=>{
        if(position) positions.set(assignments[index],position);
      });
      return positions.size===distinct.size?planSharedReply([...positions.values()],aiSide,deadline):undefined;
    });
    if(planned.length>1&&planned.every(score=>score!==undefined)) {
      const top=finalCandidateScores.slice(0,best.length).map((candidate,index)=>({
        ...candidate,evidence:{...candidate.evidence!,sharedReplyScore:planned[index]},
      }));
      const rank=(item:AiCandidate)=>robustScore(item.perWorld)*0.55+item.evidence!.sharedReplyScore!*0.45;
      top.sort((a,b)=>rank(b)-rank(a));
      finalCandidateScores=[...top,...finalCandidateScores.slice(best.length)];
    }
  }
  timedOut=performance.now()>=deadline;
  const selected=finalCandidateScores[0];
  return {elapsedMs:performance.now()-startTime,completedDepth,nodes:telemetry.nodes,ttHits:telemetry.ttHits,ttStores:telemetry.ttStores,quiescenceNodes:telemetry.quiescenceNodes,sampledWorlds:worlds.length,perWorldRootScores:selected?.perWorld??[],finalCandidateScores,selectedMove:selected?.move??null,timedOut,rootCandidates:ordered.length};
}

export async function chooseAiMove(publicState:PublicState,beliefs:BeliefState):Promise<Move|null> {
  return (await chooseAiMoveReport(publicState,beliefs)).selectedMove;
}
