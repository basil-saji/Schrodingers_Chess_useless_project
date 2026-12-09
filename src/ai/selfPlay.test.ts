import {afterEach, describe, expect, it, vi} from 'vitest';
import * as engine from '../game/engine';
import {buildGameExport, playSelfPlayGame} from './selfPlay';

const settings = {
  openingRandom: () => 0.3,
  searchRandom: {white: () => 0.4, black: () => 0.6},
  maxPlies: 3,
  beforePly: async () => true,
};

const emptySearch = (): engine.AiSearchReport => ({
  ...engine.workerFallbackReport('ERROR_FALLBACK', 0),
  source: 'BUDGET_FALLBACK', termination: 'no ranked intent', hardFailure: false,
});

afterEach(() => vi.restoreAllMocks());

describe('headless self-play', () => {
  it('isolates each seat and applies only authoritative moves across separate games', async () => {
    const search = vi.spyOn(engine, 'chooseAiMoveReport').mockImplementation(async () => emptySearch());
    const first = await playSelfPlayGame(settings);
    const second = await playSelfPlayGame({...settings, openingRandom: () => 0.7, maxPlies: 1});
    const calls = search.mock.calls;
    expect(calls.map(([view, beliefs]) => [view.turn, beliefs.observer]))
      .toEqual([['white', 'white'], ['black', 'black'], ['white', 'white'], ['white', 'white']]);
    for (const [view, beliefs, options] of calls) {
      expect(view.pieces.every(piece => ('power' in piece) === (piece.side === beliefs.observer))).toBe(true);
      expect(Object.keys(view.castling)).toEqual([beliefs.observer]);
      expect(view).not.toHaveProperty('initialPieces');
      expect(view).not.toHaveProperty('positionCounts');
      expect(options).toEqual({diagnostics: true, posterior: expect.any(Object), random: settings.searchRandom[view.turn]});
    }
    expect(calls[0][2]?.posterior).toBe(calls[2][2]?.posterior);
    expect(calls[0][2]?.posterior).not.toBe(calls[1][2]?.posterior);
    expect(calls[0][2]?.posterior).not.toBe(calls[3][2]?.posterior);
    expect(calls[0][1]).not.toBe(calls[1][1]);
    expect(calls[0][1]).not.toBe(calls[2][1]);
    expect(second.state.initialPieces).not.toEqual(first.state.initialPieces);

    let replay = engine.createGame(settings.openingRandom);
    for (const move of first.state.history) {
      expect(engine.allLegalMoves(replay, replay.turn).map(engine.moveKey)).toContain(engine.moveKey(move));
      replay = engine.applyMove(replay, move)!;
    }
    expect(replay).toEqual(first.state);
    expect(first.endReason).toBe('Safety ply limit reached (3)');
    expect(first.explanations).toHaveLength(3);
    expect(first.telemetry.map(row => row.selectedMove)).toEqual(first.state.history);
    const markdown = buildGameExport(first.state, {telemetry: first.telemetry, explanations: first.explanations,
      selfPlay: {gameNumber: 1, seed: 'test', endReason: first.endReason, elapsedMs: 10, configuration: 'test'}});
    expect(markdown).toContain('- Result: Incomplete');
    expect(markdown).toContain('2 | AI Black | BUDGET_FALLBACK');
    expect(markdown).toContain('## AI Move Explanations');
  });

  it('keeps a genuine terminal draw on the last allowed ply', async () => {
    const initial = engine.createGame(settings.openingRandom);
    const pieces = initial.pieces.filter(piece => piece.power === 'king').map(piece => ({
      ...piece, square: {row: piece.side === 'white' ? 7 : 0, col: 4},
    }));
    vi.spyOn(engine, 'createGame').mockReturnValue({...initial, pieces});
    vi.spyOn(engine, 'chooseAiMoveReport').mockResolvedValue(emptySearch());
    const game = await playSelfPlayGame({...settings, maxPlies: 1});
    expect(game.state.history).toHaveLength(1);
    expect(game.state.status).toBe('over');
    expect(game.state.reason).toBe('Draw by Insufficient Material');
    expect(game.endReason).toBeUndefined();
  });

  it('distinguishes search failure from failure to accept a legal move', async () => {
    const search = vi.spyOn(engine, 'chooseAiMoveReport').mockRejectedValueOnce(new Error('test fault'));
    const failed = await playSelfPlayGame(settings);
    expect(failed.endReason).toMatch(/^Engine failure.*test fault$/);
    expect(failed.telemetry[0]).toMatchObject({source: 'ERROR_FALLBACK', selectedMove: null});
    expect(failed.state.history).toHaveLength(0);

    search.mockResolvedValue(emptySearch());
    vi.spyOn(engine, 'applyAiIntent').mockReturnValue(null);
    const rejected = await playSelfPlayGame(settings);
    expect(rejected.endReason).toMatch(/^Illegal-move error/);
    expect(rejected.telemetry[0].selectedMove).toBeNull();
    expect(rejected.state.history).toHaveLength(0);
  });
});
