import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { createGame, toPublicState } from '../game/engine';
import { createMultiplayerGame, syncMultiplayerGame } from '../multiplayer/api';
import { MultiplayerGame } from './MultiplayerGame';

vi.mock('../lib/supabase', () => ({ supabase: null }));
vi.mock('../multiplayer/api', () => ({
  createMultiplayerGame: vi.fn(),
  syncMultiplayerGame: vi.fn(),
  disconnectMultiplayerGame: vi.fn(),
  joinMultiplayerGame: vi.fn(),
  submitMultiplayerMove: vi.fn(),
}));

// @ts-expect-error React act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

it('shows the room code in the waiting room and renders a restored online match', async () => {
  const code = 'K7P4X';
  const sessionKey = 'schrodinger-multiplayer-session';
  const session = {
    gameId: 'test-room', joinCode: code, side: 'white' as const, token: 'test-token',
    stateVersion: 0, state: toPublicState(createGame(() => 0.1), 'white'), legalMoves: {},
  };
  vi.mocked(createMultiplayerGame).mockResolvedValue({ ...session, status: 'waiting' });
  vi.mocked(syncMultiplayerGame).mockResolvedValue({ ...session, status: 'active' });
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
