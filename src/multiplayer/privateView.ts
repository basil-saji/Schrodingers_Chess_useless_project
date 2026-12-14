import { toPlayerSessionView, type GameState, type Side } from '../game/engine.ts';

export function multiplayerView(board: GameState, side: Side, active: boolean) {
  const { state, legalMoves, checkSquare } = toPlayerSessionView(
    { ...board, history: [], checkHistory: undefined, status: active ? board.status : 'over' }, side,
  );
  return { state, legalMoves, inCheck: state.ownKingInCheck, checkSquare };
}

/** Move receipts retain the accepted intents. Modern referee positions already
 * carry all adjudication inputs, including the repetition counts and clocks. */
export function compactBoard(board: GameState): GameState {
  return { ...board, history: [], checkHistory: undefined };
}
