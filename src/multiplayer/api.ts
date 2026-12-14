import { clientWithBrowserKey, supabase } from '../lib/supabase';
import { isBrowserApiKey, isRoomId, isSeatToken, multiplayerActions, multiplayerDatabaseProtocol, multiplayerProtocol, type RoomAction } from './protocol';
import { forgetRoomSeat, saveRoomSeat, type Seat } from './seats';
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
type Snapshot = Omit<MultiplayerSession, 'token'>;
export type { Seat } from './seats';

export class MultiplayerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

let matchClient = supabase;
export const getMatchClient = () => matchClient;

async function invoke<T>(body: Record<string, unknown>, requireVersion = true): Promise<T> {
  if (!matchClient) throw new Error('Multiplayer needs Supabase configuration.');
  const result = await matchClient.functions.invoke<T>('multiplayer', { body, signal: AbortSignal.timeout(10000) });
  if (result.error) {
    const context = (result.error as { context?: Response }).context;
    const status = context?.status ?? 0;
    const payload = await context?.clone?.().json().catch(() => undefined) as { error?: string; apiProtocol?: number } | undefined;
    if (requireVersion && status && payload?.apiProtocol !== multiplayerProtocol) throw incompatible();
    throw new MultiplayerError(payload?.error ?? 'Could not reach multiplayer. Try again.', status);
  }
  if (requireVersion && (result.data as { apiProtocol?: number } | null)?.apiProtocol !== multiplayerProtocol) throw incompatible();
  return result.data as T;
}

const incompatible = () => new MultiplayerError(
  'This multiplayer server is running an incompatible version. Ask the site operator to update the Edge Function and database, then reload.', 426,
);
type Health = { apiProtocol?: number; databaseProtocol?: number; ready?: boolean; actions?: unknown; browserKey?: unknown };
export function requireCompatibleProtocol(health: Health | null | undefined) {
  const actions = health?.actions;
  if (health?.apiProtocol !== multiplayerProtocol) throw incompatible();
  if (health.databaseProtocol !== multiplayerDatabaseProtocol || health.ready !== true) {
    throw new MultiplayerError(
      'The multiplayer database is missing the required protocol migration or notification trigger. Ask the site operator to check the deployment.', 426,
    );
  }
  if (!Array.isArray(actions) || !multiplayerActions.every(action => actions.includes(action))) throw incompatible();
}

let healthCheck: Promise<void> | undefined;
export function checkMultiplayerProtocol() {
  healthCheck ??= invoke<Health>({ action: 'health' }, false).then(health => {
    requireCompatibleProtocol(health);
    if (isBrowserApiKey(health?.browserKey)) matchClient = clientWithBrowserKey(health.browserKey) ?? matchClient;
  }).catch(cause => {
    healthCheck = undefined;
    if (cause instanceof MultiplayerError && [400, 401, 404, 405, 503].includes(cause.status)) throw incompatible();
    throw cause;
  });
  return healthCheck;
}

const roomAttempts = new Map<string, { secret: string; until: number; room?: string }>();
async function openRoom(action: 'create' | 'join', joinCode?: string) {
  await checkMultiplayerProtocol();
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
  if (!isRoomId(session?.gameId) || !isSeatToken(session.token)) throw incompatible();
  roomAttempts.delete(id);
  try { sessionStorage.removeItem(id); } catch { /* The seat is already usable. */ }
  if (session.status !== 'waiting' && session.status !== 'active') {
    forgetRoomSeat(session);
    throw new MultiplayerError('That room has ended. Start or join a new room.', 410);
  }
  saveRoomSeat(session);
  return session;
}

export const createMultiplayerGame = () => openRoom('create');
export const joinMultiplayerGame = (joinCode: string) => openRoom('join', joinCode);
export async function syncMultiplayerGame(seat: Seat, knownVersion?: number) {
  const next = await invoke<Snapshot | { unchanged: true }>({
    action: 'state', gameId: seat.gameId, token: seat.token, knownVersion,
  });
  if ('unchanged' in next) return undefined;
  if (next.gameId !== seat.gameId) throw new MultiplayerError('The response belongs to a different room.', 409);
  return { ...next, token: seat.token };
}
export async function mutateMultiplayerGame(session: MultiplayerSession, requestId: string, intent: Move | RoomAction) {
  const move = typeof intent === 'string' ? undefined : intent;
  const result = await invoke<Snapshot>({
    action: move ? 'move' : intent, gameId: session.gameId, token: session.token,
    expectedVersion: session.stateVersion, requestId,
    ...(move && { move: { from: move.from, to: move.to, promotion: move.promotion } }),
  });
  if (result.gameId !== session.gameId) throw new MultiplayerError('The response belongs to a different room.', 409);
  return { ...result, token: session.token };
}
