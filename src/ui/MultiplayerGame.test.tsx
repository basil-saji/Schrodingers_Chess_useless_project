import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createGame, toPublicState } from '../game/engine';
import { createMultiplayerGame, mutateMultiplayerGame, syncMultiplayerGame } from '../multiplayer/api';
import { saveRoomSeat } from '../multiplayer/seats';
import { MultiplayerGame } from './MultiplayerGame';

vi.mock('../lib/supabase', () => ({ supabase: null }));
vi.mock('../multiplayer/api', async importOriginal => ({
  ...await importOriginal<typeof import('../multiplayer/api')>(),
  checkMultiplayerProtocol: vi.fn().mockResolvedValue(undefined),
  createMultiplayerGame: vi.fn(),
  syncMultiplayerGame: vi.fn(),

  joinMultiplayerGame: vi.fn(),
  mutateMultiplayerGame: vi.fn(),
}));

// @ts-expect-error React act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('shows the room code in the waiting room and renders a restored online match', async () => {
  const code = 'K7P4X';
  const callbacks = { onExit: vi.fn(), onLobby: vi.fn(), onOpenRoom: vi.fn(), onEnterRoom: vi.fn() };
  const session = {
    gameId: '10000000-0000-4000-8000-000000000001', joinCode: code, side: 'white' as const, token: 'a'.repeat(64),
    topic: 'test-topic', deadline: '2099-01-01', stateVersion: 0, state: toPublicState(createGame(() => 0.1), 'white'), legalMoves: {},
  };
  vi.mocked(createMultiplayerGame).mockResolvedValue({ ...session, status: 'waiting' });
  vi.mocked(syncMultiplayerGame).mockResolvedValue({ ...session, status: 'active', stateVersion: 1 });
  const container = document.createElement('div');
  const root = createRoot(container);

  try {
    await act(async () => root.render(<MultiplayerGame key="create" {...callbacks}
      roomId={session.gameId} initialSession={{ ...session, status: 'waiting' }} />));
    expect(container.querySelector('output')?.textContent).toBe(code);

    saveRoomSeat(session);
    await act(async () => root.render(<MultiplayerGame key="restore" {...callbacks} roomId={session.gameId} />));
    expect(container.querySelector('h1')?.textContent).toBe('Online match');
    expect(container.querySelectorAll('.multiplayer-board button')).toHaveLength(64);
    expect(container.querySelector('.online-room strong')?.textContent).toBe(code);
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
  }
});

it('restores silently, deduplicates versions and plays the resignation outcome once', async () => {
  const session = {
    gameId: '20000000-0000-4000-8000-000000000002', joinCode: 'K7P4X', side: 'black' as const, token: 'b'.repeat(64),
    topic: 'sound-topic', deadline: '2099-01-01', stateVersion: 1, status: 'active' as const,
    state: toPublicState(createGame(() => 0.1), 'black'), legalMoves: {},
  };
  saveRoomSeat(session);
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
    await act(async () => root.render(<MultiplayerGame onExit={vi.fn()} onLobby={vi.fn()} onOpenRoom={vi.fn()} onEnterRoom={vi.fn()} roomId={session.gameId} playSound={sound} />));
    expect(sound).not.toHaveBeenCalled();
    await click('Offer draw');
    await click('Withdraw draw offer');
    expect(sound).not.toHaveBeenCalled();
    await click('Resign');
    expect(container.querySelector('dialog')?.textContent).toContain('Resign this match');
    expect([...container.querySelectorAll('dialog button')].map(button => button.textContent)).toEqual(['Cancel', 'Confirm resignation']);
    await click('Cancel');
    expect(vi.mocked(mutateMultiplayerGame)).toHaveBeenCalledTimes(2);
    await click('Resign');
    await click('Confirm resignation');
    expect(sound.mock.calls).toEqual([['loss', 0]]);
    await click('Review game');
    expect(sound).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[aria-label="Online match"]')?.textContent).toContain('Opponent wins');
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
    vi.mocked(mutateMultiplayerGame).mockReset();
  }
});
