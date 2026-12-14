import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createGame, toPublicState } from '../game/engine';
import { createMultiplayerGame, mutateMultiplayerGame, saveSeat, syncMultiplayerGame } from '../multiplayer/api';
import { MultiplayerGame } from './MultiplayerGame';

vi.mock('../lib/supabase', () => ({ supabase: null }));
vi.mock('../multiplayer/api', async importOriginal => ({
  ...await importOriginal<typeof import('../multiplayer/api')>(),
  createMultiplayerGame: vi.fn(),
  syncMultiplayerGame: vi.fn(),

  joinMultiplayerGame: vi.fn(),
  mutateMultiplayerGame: vi.fn(),
}));

// @ts-expect-error React act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('shows the room code in the waiting room and renders a restored online match', async () => {
  const code = 'K7P4X';
  const sessionKey = 'schrodinger-multiplayer-seat';
  const session = {
    gameId: 'test-room', joinCode: code, side: 'white' as const, token: 'test-token',
    topic: 'test-topic', deadline: '2099-01-01', stateVersion: 0, state: toPublicState(createGame(() => 0.1), 'white'), legalMoves: {},
  };
  vi.mocked(createMultiplayerGame).mockResolvedValue({ ...session, status: 'waiting' });
  vi.mocked(syncMultiplayerGame).mockResolvedValue({ ...session, status: 'active', stateVersion: 1 });
  const container = document.createElement('div');
  const root = createRoot(container);
  const onExit = vi.fn();

  try {
    await act(async () => root.render(<MultiplayerGame key="create" onExit={onExit} />));
    const create = Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Create room')!;
    await act(async () => create.click());
    expect(container.querySelector('output')?.textContent).toBe(code);

    await act(async () => root.render(<MultiplayerGame key="restore" onExit={onExit} />));
    expect(container.querySelector('h1')?.textContent).toBe('Online match');
    expect(container.querySelectorAll('.multiplayer-board button')).toHaveLength(64);
    expect(container.querySelector('.online-room strong')?.textContent).toBe(code);
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem(sessionKey);
  }
});

it('restores silently, deduplicates versions and plays the resignation outcome once', async () => {
  const session = {
    gameId: 'sound-room', joinCode: 'K7P4X', side: 'black' as const, token: 'sound-token',
    topic: 'sound-topic', deadline: '2099-01-01', stateVersion: 1, status: 'active' as const,
    state: toPublicState(createGame(() => 0.1), 'black'), legalMoves: {},
  };
  saveSeat(session);
  vi.mocked(syncMultiplayerGame).mockResolvedValue(session);
  vi.mocked(mutateMultiplayerGame)
    .mockResolvedValueOnce({ ...session, drawOffer: 'black', stateVersion: 2 })
    .mockResolvedValueOnce({ ...session, drawOffer: 'black', stateVersion: 2 })
    .mockResolvedValueOnce({ ...session, stateVersion: 3, status: 'finished', winner: 'white', reason: 'Resignation' });
  const container = document.createElement('div');
  const root = createRoot(container);
  const sound = vi.fn();
  const click = (label: string) => act(async () => {
    const button = Array.from(container.querySelectorAll('button')).find(button => button.textContent === label);
    expect(button).toBeDefined();
    button?.click();
  });
  try {
    await act(async () => root.render(<MultiplayerGame onExit={vi.fn()} playSound={sound} />));
    expect(sound).not.toHaveBeenCalled();
    await click('Offer draw');
    await click('Withdraw draw offer');
    expect(sound).not.toHaveBeenCalled();
    await click('Resign');
    expect(container.querySelector('dialog')?.textContent).toContain('Leave the match');
    await click('Confirm resignation');
    expect(sound.mock.calls).toEqual([['loss', 0]]);
    await click('Review game');
    expect(sound).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[aria-label="Online match"]')?.textContent).toContain('Opponent wins');
  } finally {
    await act(async () => root.unmount());
    saveSeat();
    vi.mocked(mutateMultiplayerGame).mockReset();
  }
});
