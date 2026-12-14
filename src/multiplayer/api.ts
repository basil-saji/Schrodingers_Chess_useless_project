import { supabase } from '../lib/supabase';
import type { RoomAction } from './protocol';
import type { Move, PublicState, Side, Square } from '../game/engine';

export type MultiplayerSession = {
  state: PublicState;
  legalMoves: Record<string, Square[]>;
  status: 'waiting' | 'active' | 'finished' | 'abandoned' | 'expired';
  winner?: Side | null;
  drawOffer?: Side | null;
  moves?: Move[];
  timing?: { edgeMs: number; prepareMs?: number; refereeMs?: number; commitMs?: number; committedAt?: number };
  reason?: string | null;
  inCheck?: boolean;
  checkSquare?: Square;
  gameId: string;
  joinCode: string | null;
  topic: string;
  deadline: string;
  token: string;
  side: Side;
  stateVersion: number;
};
export type Seat = Pick<MultiplayerSession, 'gameId' | 'token'>;
type Snapshot = Omit<MultiplayerSession, 'token'>;

export const seatKey = 'schrodinger-multiplayer-seat';
export function loadSeat(): Seat | undefined {
  try {
    const value = JSON.parse(localStorage.getItem(seatKey) ?? 'null') as Seat | null;
    if (typeof value?.gameId === 'string' && typeof value.token === 'string') return value;
  } catch { /* Storage can be disabled. */ }
}
export function saveSeat(seat?: Seat) {
  try {
    if (seat) {
      const value = JSON.stringify({ gameId: seat.gameId, token: seat.token });
      if (localStorage.getItem(seatKey) !== value) localStorage.setItem(seatKey, value);
    } else localStorage.removeItem(seatKey);
  } catch { /* The open tab can still play. */ }
}

export function clearSeat(expected: Seat) {
  const saved = loadSeat();
  if (saved?.gameId === expected.gameId && saved.token === expected.token) saveSeat();
}

export class MultiplayerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function invoke<T>(body: Record<string, unknown>): Promise<T> {
  if (!supabase) throw new Error('Multiplayer needs Supabase configuration.');
  const result = await supabase.functions.invoke<T>('multiplayer', { body, signal: AbortSignal.timeout(10000) });
  if (result.error) {
    const context = (result.error as { context?: Response }).context;
    const status = context?.status ?? 0;
    const payload = await context?.clone?.().json().catch(() => undefined) as { error?: string } | undefined;
    throw new MultiplayerError(payload?.error ?? 'Could not reach multiplayer. Try again.', status);
  }
  return result.data as T;
}

const roomAttempts = new Map<string, { secret: string; until: number; room?: string }>();
async function openRoom(action: 'create' | 'join', joinCode?: string) {
  const id = 'schrodinger-room-attempt:' + action;
  let current = roomAttempts.get(id);
  try { current ??= JSON.parse(sessionStorage.getItem(id) ?? 'null') ?? undefined; } catch { /* In-memory retry still works. */ }
  if (!current || current.room !== joinCode || current.until <= Date.now()) {
    const secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
    current = { secret, until: Date.now() + 15 * 60000, room: joinCode };
  }
  roomAttempts.set(id, current);
  try { sessionStorage.setItem(id, JSON.stringify(current)); } catch { /* Storage can be disabled. */ }
  const session = await invoke<MultiplayerSession>({ action, joinCode, attempt: current.secret });
  saveSeat(session);
  roomAttempts.delete(id);
  try { sessionStorage.removeItem(id); } catch { /* The seat is already usable. */ }
  return session;
}

export const createMultiplayerGame = () => openRoom('create');
export const joinMultiplayerGame = (joinCode: string) => openRoom('join', joinCode);
export async function syncMultiplayerGame(seat: Seat, knownVersion?: number) {
  const next = await invoke<Snapshot | { unchanged: true }>({
    action: 'state', gameId: seat.gameId, token: seat.token, knownVersion,
  });
  return 'unchanged' in next ? undefined : { ...next, token: seat.token };
}
export async function mutateMultiplayerGame(session: MultiplayerSession, requestId: string, intent: Move | RoomAction) {
  const move = typeof intent === 'string' ? undefined : intent;
  const result = await invoke<Snapshot>({
    action: move ? 'move' : intent, gameId: session.gameId, token: session.token,
    expectedVersion: session.stateVersion, requestId,
    ...(move && { move: { from: move.from, to: move.to, promotion: move.promotion } }),
  });
  return { ...result, token: session.token };
}
