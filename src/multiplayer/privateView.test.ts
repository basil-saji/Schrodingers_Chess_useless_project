import { expect, it } from 'vitest';
import { applyMove, createGame, legalMoves, type Move, type Side } from '../game/engine';
import { compactBoard, multiplayerView } from './privateView';

it('filters both seats before play, through a deterministic game and after termination', () => {
  let seed = 123;
  let board = createGame(() => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32));
  let compact = compactBoard(board);
  function check(side: Side, active: boolean) {
    const view = multiplayerView(board, side, active);
    for (const piece of view.state.pieces) {
      if (piece.side !== side) expect(piece).not.toHaveProperty('power');
      else expect(piece.power).toBe(board.pieces.find(p => p.id === piece.id)?.power);
    }
    const own = board.initialPieces?.filter(piece => piece.side === side).map(piece => piece.id).sort();
    expect(Object.keys(view.state.ownOriginalPowers ?? {}).sort()).toEqual(own);
    expect(view.state.history).toEqual([]);
    expect(view.state).not.toHaveProperty('positionCounts');
    if (!active || board.turn !== side) {
      expect(view.checkSquare).toBeUndefined();
      expect(view.legalMoves).toEqual({});
    }
  }
  check('white', false);
  check('black', false);
  for (let ply = 0; ply < 100 && board.status === 'playing'; ply++) {
    check('white', true);
    check('black', true);
    const moves: Move[] = board.pieces.filter(piece => piece.side === board.turn).flatMap(piece =>
      legalMoves(board, piece).map(to => ({
        from: piece.square, to,
        promotion: piece.power === 'pawn' && (to.row === 0 || to.row === 7) ? 'queen' : undefined,
      })));
    const next = applyMove(board, moves[(ply * 7) % moves.length]);
    expect(next).toBeTruthy();
    const compactNext = applyMove(compact, moves[(ply * 7) % moves.length]);
    expect(compactNext).toBeTruthy();
    compact = compactBoard(compactNext!);
    board = next!;
    expect(compact).toEqual(compactBoard(board));
  }
  check('white', false);
  check('black', false);
});
