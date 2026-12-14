import type { MultiplayerSession } from './api';
import { isRoomId, isSeatToken } from './protocol';

export type Seat = Pick<MultiplayerSession, 'gameId' | 'token'>;
const prefix = 'schrodinger-seat:';
const legacyKey = 'schrodinger-multiplayer-seat';

function parse(text: string | null): (Seat & { savedAt?: number }) | undefined {
  try {
    const item = JSON.parse(text ?? 'null');
    if (isRoomId(item?.gameId) && isSeatToken(item?.token)) return item;
  } catch { /* Corrupt or inaccessible browser storage. */ }
}

function legacySeat() {
  const legacy = parse(localStorage.getItem(legacyKey));
  if (legacy) {
    if (!loadRoomSeat(legacy.gameId)) saveRoomSeat(legacy);
    localStorage.removeItem(legacyKey);
  }
}

export function loadRoomSeat(roomId: string): Seat | undefined {
  if (!isRoomId(roomId)) return;
  try {
    const seat = parse(localStorage.getItem(prefix + roomId));
    if (seat?.gameId === roomId) return seat;
  } catch { /* Storage can be disabled. */ }
}

export function restoreRoomSeat(roomId: string) {
  try { legacySeat(); } catch { /* Storage can be disabled. */ }
  return loadRoomSeat(roomId);
}

export function listRoomSeats(): Seat[] {
  try {
    legacySeat();
    const all = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix)) continue;
      const seat = parse(localStorage.getItem(key));
      if (seat && key === prefix + seat.gameId) all.push(seat);
    }
    return all.sort((a, b) => (b.savedAt ?? 0) - (a.savedAt ?? 0));
  } catch { return []; }
}

export function saveRoomSeat({ gameId, token }: Seat) {
  if (!isRoomId(gameId) || !isSeatToken(token)) return;
  try {
    localStorage.setItem(prefix + gameId, JSON.stringify({ gameId, token, savedAt: Date.now() }));
  } catch { /* The current tab can still use its in-memory seat. */ }
}

export function forgetRoomSeat(seat: Seat) {
  try {
    if (loadRoomSeat(seat.gameId)?.token === seat.token) localStorage.removeItem(prefix + seat.gameId);
    const legacy = parse(localStorage.getItem(legacyKey));
    if (legacy?.gameId === seat.gameId && legacy.token === seat.token) localStorage.removeItem(legacyKey);
  } catch { /* Storage can be disabled. */ }
}
