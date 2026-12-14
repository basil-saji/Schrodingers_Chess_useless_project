import { legalMoves, royal, toPublicState, type GameState, type Side } from '../game/engine.ts';

export function multiplayerView(board: GameState, side: Side, active: boolean) {
  const state = toPublicState(compactBoard(board), side);
  const playable = active && board.status === 'playing' && board.turn === side;
  return {
    state,
    legalMoves: playable ? Object.fromEntries(board.pieces.filter(piece => piece.side === side)
      .map(piece => [piece.id, legalMoves(board, piece)])) : {},
    inCheck: state.ownKingInCheck,
    checkSquare: playable && state.ownKingInCheck ? royal(board, side)?.square : undefined,
  };
}

/** Move receipts retain the accepted intents. Modern referee positions already
 * carry all adjudication inputs, including the repetition counts and clocks. */
export function compactBoard(board: GameState): GameState {
  return { ...board, history: [], checkHistory: undefined };
}
