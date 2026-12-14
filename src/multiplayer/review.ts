import type { Move, PublicPiece, PublicState, Side } from '../game/engine';

export const positionPly = (state: PublicState) => (state.moveNumber - 1) * 2 + Number(state.turn === 'black');

/** Replays recorded public actions. This never asks the referee to infer hidden powers. */
export function reviewPieces(state: PublicState, side: Side, moves: Move[], ply: number): PublicPiece[] {
  const pieces = new Map(state.roster?.map(piece => [piece.id, {
    ...piece, square: piece.initialSquare, hasMoved: false,
    ...(piece.side === side && { power: state.ownOriginalPowers?.[piece.id] }),
  }]));
  for (const move of moves.slice(0, ply)) {
    const piece = move.pieceId ? pieces.get(move.pieceId) : undefined;
    if (move.capturedPieceId) pieces.delete(move.capturedPieceId);
    if (!piece) continue;
    if (move.isCastling) {
      const col = move.to.col === 6 ? 7 : 0;
      const corner = [...pieces.values()].find(unit => unit.square.row === move.to.row && unit.square.col === col);
      if (corner) pieces.set(corner.id, { ...corner, square: { row: move.to.row, col: col === 7 ? 5 : 3 }, hasMoved: true });
    }
    pieces.set(piece.id, { ...piece, square: move.to, hasMoved: true,
      ...(move.promotion && piece.side === side && { power: move.promotion }) });
  }
  return [...pieces.values()];
}
