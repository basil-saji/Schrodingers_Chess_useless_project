import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { applyMove, createGame, type GameState } from '../game/engine';
import * as engine from '../game/engine';
import { App, GameOverReveal } from './App';
import { MatchView } from './MatchView';

beforeEach(() => history.replaceState(null, '', '/'));

// @ts-expect-error test act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('starts single-player with the board and keeps the mapping export on the result screen', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const random = vi.spyOn(Math, 'random').mockReturnValue(0);
  const play = vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  const pause = vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  try {
    act(() => root.render(<App />));
    expect(container.querySelector('[aria-label="Game sound"]')).toBeNull();
    const start = Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('SINGLEPLAYER'));
    expect(start).toBeDefined();
    act(() => start!.click());
    expect(container.querySelectorAll('.chess-board button')).toHaveLength(64);
    expect(container.querySelector('[aria-label="Game sound"]')?.getAttribute('aria-pressed')).toBe('true');
    expect((play.mock.contexts[0] as HTMLAudioElement).src).toContain('/default/game-start.mp3');
    expect(container.textContent).not.toContain('Export game');
    const forfeit = Array.from(container.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === 'Forfeit');
    expect(forfeit).toBeDefined();
    act(() => forfeit!.click());
    expect(container.textContent).toContain('Export game');
  } finally {
    act(() => root.unmount());
    random.mockRestore();
    play.mockRestore();
    pause.mockRestore();
  }
});

it('keeps the last move visible, then waits for the player to open the review', () => {
  const original = createGame(() => .1);
  const pieces: engine.Piece[] = [
    {id:'wk',side:'white',power:'king',visual:'king',square:{row:2,col:5},initialSquare:{row:2,col:5},hasMoved:true},
    {id:'wq',side:'white',power:'queen',visual:'queen',square:{row:2,col:6},initialSquare:{row:2,col:6},hasMoved:true},
    {id:'bk',side:'black',power:'king',visual:'king',square:{row:0,col:7},initialSquare:{row:0,col:7},hasMoved:true},
  ];
  const container = document.createElement('div');
  const root = createRoot(container);
  const game = vi.spyOn(engine,'createGame').mockReturnValue({...original,pieces,initialPieces:pieces,positionCounts:undefined});
  const random = vi.spyOn(Math,'random').mockReturnValue(0);
  const play = vi.spyOn(HTMLMediaElement.prototype,'play').mockResolvedValue(undefined);
  const pause = vi.spyOn(HTMLMediaElement.prototype,'pause').mockImplementation(() => {});
  vi.useFakeTimers();
  try {
    act(() => root.render(<App />));
    act(() => container.querySelector<HTMLButtonElement>('.match-home-primary')!.click());
    act(() => container.querySelector<HTMLButtonElement>('.match-square[aria-label^="g6,"]')!.click());
    act(() => container.querySelector<HTMLButtonElement>('.match-square[aria-label="g7"]')!.click());
    expect(container.querySelector('.match-square.is-last[aria-label^="g7,"]')).not.toBeNull();
    expect(container.querySelector('.match-square.is-checked[aria-label^="h8,"]')).not.toBeNull();
    expect(container.querySelector('dialog')).toBeNull();
    act(() => vi.advanceTimersByTime(650));
    expect(container.querySelector('dialog[open]')?.textContent).toContain('You won');
    expect(container.querySelector('dialog')?.textContent).toContain('White won by checkmate');
    act(() => vi.advanceTimersByTime(5000));
    expect(container.querySelector('.result-panel')).toBeNull();
    act(() => container.querySelector<HTMLButtonElement>('dialog .game-button-primary')!.click());
    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('.view-toggle [aria-selected="true"]')?.textContent).toBe('Final position');
    expect(container.querySelector('.reveal-square.last-move[aria-label$="on g7"]')).not.toBeNull();
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
    game.mockRestore();
    random.mockRestore();
    play.mockRestore();
    pause.mockRestore();
  }
});

it('reviews a move without disclosing opponent powers or accepting moves until live play resumes', () => {
  const initial = createGame(() => 0.1);
  const opening = { ...initial, pieces: initial.pieces.map(piece => ({ ...piece, power: piece.visual })) };
  const game = applyMove(opening, { from:{row:6,col:4}, to:{row:4,col:4} })!;
  const container = document.createElement('div');
  const root = createRoot(container);
  const onSquare = vi.fn();
  const noop = () => {};
  try {
    act(() => root.render(
      <MatchView game={game} opening={opening} side="white" selected={null} legalTargets={[]} thinking={false}
        promotion={null} onSquare={onSquare} onPromote={noop} onExit={noop} onForfeit={noop} />
    ));
    const at = (name: string) => container.querySelector<HTMLButtonElement>(`.match-square[aria-label^="${name}"]`)!;
    expect(at('e7').getAttribute('aria-label')).toBe('e7, black pawn');
    expect(at('e4').getAttribute('aria-label')).toContain('white pawn');
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Starting position"]')!.click());
    expect(at('e2').getAttribute('aria-label')).toContain('moves as pawn');
    act(() => at('e2').click());
    expect(onSquare).not.toHaveBeenCalled();
    const live = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Live')!;
    act(() => live.click());
    expect(at('e4').getAttribute('aria-label')).toContain('white pawn');
    act(() => at('e4').click());
    expect(onSquare).toHaveBeenCalledWith(4, 4);
    expect(game.history).toHaveLength(1);
  } finally {
    act(() => root.unmount());
  }
});

describe('GameOverReveal component', () => {
  it('renders default Original Reveal view and allows switching without mutating game state', () => {
    const originalGame = createGame(() => 0.1);
    // Find pieces where we differentiate visual and power
    const modifiedOriginals = originalGame.initialPieces!.map((piece, idx) => {
      if (idx === 0) return { ...piece, visual: 'rook' as const, power: 'knight' as const };
      if (idx === 1) return { ...piece, visual: 'rook' as const, power: 'queen' as const };
      return piece;
    });
    const target = modifiedOriginals[0];
    const game: GameState = {
      ...originalGame,
      initialPieces: modifiedOriginals,
      pieces: modifiedOriginals.slice(1).map((piece, idx) =>
        idx === 0 ? { ...piece, square: { row: 4, col: 4 } } : piece
      ),
      status: 'over',
      reason: 'Checkmate',
      winner: 'white',
      history: [{ from: { row: 6, col: 4 }, to: { row: 4, col: 4 } }],
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    const onPlay = vi.fn();
    const onExport = vi.fn();

    act(() => {
      root.render(<GameOverReveal game={game} playerSide="white" onPlay={onPlay} onExport={onExport} />);
    });

    // 1. Result hero: NO eyebrow
    expect(container.querySelector('.eyebrow')).toBeNull();
    expect(container.querySelector('h1')?.textContent).toBe('CHECKMATE');
    expect(container.textContent).toContain('White won by checkmate');
    expect(container.querySelector('.match-panel .match-history table [aria-current="step"]')?.textContent).toContain('e4');

    // 2. Toggle control exists with two options
    const toggleButtons = container.querySelectorAll<HTMLButtonElement>('.view-toggle button');
    expect(toggleButtons).toHaveLength(2);
    expect(toggleButtons[0].textContent).toBe('Original reveal');
    expect(toggleButtons[1].textContent).toBe('Final position');

    // Default is ORIGINAL REVEAL
    expect(toggleButtons[0].classList.contains('active')).toBe(true);
    expect(toggleButtons[1].classList.contains('active')).toBe(false);
    expect(toggleButtons[0].getAttribute('aria-selected')).toBe('true');
    expect(toggleButtons[1].getAttribute('aria-selected')).toBe('false');

    // Exactly one board rendered
    expect(container.querySelectorAll('.chess-board')).toHaveLength(1);

    // In Original Reveal, the modified piece (id 0) is at initialSquare showing knight power glyph (♘)
    const initialSquareLabel = `${target.side} ${target.power} (originally ${target.visual}) on ${String.fromCharCode(97 + target.initialSquare.col)}${8 - target.initialSquare.row}`;
    const revealSquare = container.querySelector(`[aria-label="${initialSquareLabel}"]`);
    expect(revealSquare).not.toBeNull();
    expect(revealSquare?.querySelector('img[data-piece="knight"]')).not.toBeNull();

    // 3. Switch to Final Position
    const stateBeforeToggle = JSON.stringify(game);
    act(() => {
      toggleButtons[1].click();
    });

    // Toggle button active state changed
    expect(toggleButtons[0].classList.contains('active')).toBe(false);
    expect(toggleButtons[1].classList.contains('active')).toBe(true);

    // Switching does not mutate game state
    expect(JSON.stringify(game)).toBe(stateBeforeToggle);

    // Exactly one board still rendered
    expect(container.querySelectorAll('.chess-board')).toHaveLength(1);

    // In Final Position, captured piece 0 is NOT on the board
    const finalMissing = container.querySelector(`[aria-label="${initialSquareLabel}"]`);
    expect(finalMissing).toBeNull();

    // In Final Position, moved piece at (4,4) renders original visual glyph (rook: ♖), NOT power (queen: ♕)
    const finalMovedSquare = container.querySelector('[aria-label*="on e4"]');
    expect(finalMovedSquare).not.toBeNull();
    expect(finalMovedSquare?.querySelector('img[data-piece="rook"]')).not.toBeNull();
    expect(finalMovedSquare?.querySelector('img[data-piece="queen"]')).toBeNull();

    // 4. Switch back to Original Reveal
    act(() => {
      toggleButtons[0].click();
    });
    expect(toggleButtons[0].classList.contains('active')).toBe(true);
    expect(toggleButtons[1].classList.contains('active')).toBe(false);

    // 5. Actions exist
    const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('.gameover-actions button'));
    expect(buttons.map(b => b.textContent?.replace(/\s+/g, ' ').trim())).toEqual([
      'Export game',
      'Start new game',
    ]);

    act(() => {
      buttons[0].click();
      buttons[1].click();
    });
    expect(onExport).toHaveBeenCalledTimes(1);
    expect(onPlay).toHaveBeenCalledTimes(1);

    act(() => {
      root.unmount();
    });
    document.body.removeChild(container);
  });
});
