import type { Move, Square } from '../game/engine.ts';

type Seat = { gameId: string; token: string };
type Mutation = Seat & { requestId: string; expectedVersion: number };
type Intent = Pick<Move, 'from' | 'to' | 'promotion'>;
export { multiplayerProtocol, multiplayerDatabaseProtocol } from './protocolVersion.ts';
export const roomActions = ['resign', 'close', 'draw-offer', 'draw-accept', 'draw-decline', 'draw-withdraw'] as const;
export type RoomAction = typeof roomActions[number];
export const multiplayerActions = ['create', 'join', 'state', 'move', ...roomActions] as const;
export type MultiplayerRequest = { action: 'health' } | { action: 'create'; attempt: string } | { action: 'join'; joinCode: string; attempt: string } |
  (Seat & { action: 'state'; knownVersion?: number }) |
  (Mutation & ({ action: 'move'; move: Intent } | { action: RoomAction }));

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const token = /^[0-9a-f]{64}$/;
const matches = (value: unknown, pattern: RegExp): value is string =>
  typeof value === 'string' && pattern.test(value);
export const isRoomId = (value: unknown): value is string => matches(value, uuid);
export const isSeatToken = (value: unknown): value is string => matches(value, token);
export function isBrowserApiKey(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return true;
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(value)) return false;
  try {
    const payload = value.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(payload)).role === 'anon';
  } catch { return false; }
}

const shape = (value: unknown, keys: string[]): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) &&
  Object.keys(value).every(key => keys.includes(key));
const version = (value: unknown) => Number.isInteger(value) && Number(value) >= 0 && Number(value) < 2147483647;
const square = (value: unknown): value is Square =>
  shape(value, ['row', 'col']) && [value.row, value.col].every(n => Number.isInteger(n) && Number(n) >= 0 && Number(n) < 8);
const promotions = ['queen', 'rook', 'bishop', 'knight'];

export function parseMultiplayerRequest(value: unknown): MultiplayerRequest | undefined {
  if (!shape(value, ['action', 'joinCode', 'gameId', 'token', 'move', 'requestId', 'knownVersion', 'expectedVersion', 'attempt'])) return;
  const { action, attempt, joinCode, gameId, token: credential, expectedVersion, knownVersion, requestId, move } = value;
  if (action === 'health' && shape(value, ['action'])) return { action };
  if (action === 'create' && shape(value, ['action', 'attempt']) && matches(attempt, token)) return { action, attempt };
  if (action === 'join' && shape(value, ['action', 'joinCode', 'attempt']) && matches(attempt, token) && matches(joinCode, /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{5}$/)) {
    return { action, joinCode, attempt };
  }
  if (!matches(gameId, uuid) || !matches(credential, token)) return;
  const seat = { gameId, token: credential };
  if (action === 'state' && shape(value, ['action', 'gameId', 'token', 'knownVersion']) &&
    (knownVersion === undefined || version(knownVersion))) {
    return { action, ...seat, knownVersion: knownVersion as number | undefined };
  }
  if (!version(expectedVersion) || !matches(requestId, uuid)) return;
  const mutation = { ...seat, requestId, expectedVersion: expectedVersion as number };
  const keys = ['action', 'gameId', 'token', 'requestId', 'expectedVersion'];
  if (roomActions.includes(action as RoomAction) && shape(value, keys)) return { action: action as RoomAction, ...mutation };
  if (action !== 'move' || !shape(value, [...keys, 'move']) || !shape(move, ['from', 'to', 'promotion'])) return;
  if (!square(move.from) || !square(move.to) || (move.promotion !== undefined && !promotions.includes(move.promotion as string))) return;
  return { action, ...mutation, move: move as Intent };
}

export async function readMultiplayerRequest(request: Request) {
  const limit = 1024;
  if (!request.headers.get('content-type')?.match(/^application\/json(?:\s*;|$)/i)) return;
  if (Number(request.headers.get('content-length')) > limit || !request.body) return;
  const reader = request.body.getReader();
  const bytes = new Uint8Array(limit);
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (size + value.length > limit) {
        void reader.cancel();
        return;
      }
      bytes.set(value, size);
      size += value.length;
    }
    return parseMultiplayerRequest(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size))));
  } catch {
    return;
  } finally {
    reader.releaseLock();
  }
}
