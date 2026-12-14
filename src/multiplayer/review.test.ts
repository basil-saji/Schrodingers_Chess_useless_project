import { expect, it } from 'vitest';
import { reviewPieces } from './review';
import type { PublicState } from '../game/engine';

it('reviews public castle and en passant without gaining opponent powers', () => {
  const sq = (row: number, col: number) => ({ row, col });
  const state: PublicState = {
    pieces: [], turn: 'black', moveNumber: 2, history: [], castling: {}, promotionsCount: { white: 0, black: 0 },
    ownOriginalPowers: { wk: 'king', wr: 'rook', wp: 'pawn' },
    roster: [
      { id: 'wk', initialSquare: sq(7, 4), side: 'white', visual: 'bishop' },
      { id: 'wr', initialSquare: sq(7, 7), side: 'white', visual: 'pawn' },
      { id: 'bp', initialSquare: sq(1, 2), side: 'black', visual: 'queen' },
      { id: 'wp', initialSquare: sq(3, 3), side: 'white', visual: 'rook' },
    ],
  };
  const moves = [
    { from: sq(7, 4), to: sq(7, 6), pieceId: 'wk', isCastling: true },
    { from: sq(1, 2), to: sq(3, 2), pieceId: 'bp', doublePawnAdvance: true },
    { from: sq(3, 3), to: sq(2, 2), pieceId: 'wp', isEnPassant: true, capturedPieceId: 'bp' },
  ];
  const castle = reviewPieces(state, 'white', moves, 2);
  expect(castle.find(piece => piece.id === 'wr')?.square).toEqual(sq(7, 5));
  expect(castle.find(piece => piece.id === 'bp')).not.toHaveProperty('power');
  expect(reviewPieces(state, 'white', moves, 3).find(piece => piece.id === 'bp')).toBeUndefined();
});
