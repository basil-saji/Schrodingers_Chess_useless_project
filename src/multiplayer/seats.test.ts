import { afterEach, expect, it } from 'vitest';
import { forgetRoomSeat, listRoomSeats, loadRoomSeat, restoreRoomSeat, saveRoomSeat } from './seats';

const a = { gameId: '10000000-0000-4000-8000-000000000001', token: 'a'.repeat(64) };
const b = { gameId: '20000000-0000-4000-8000-000000000002', token: 'b'.repeat(64) };
afterEach(() => localStorage.clear());

it('migrates a legacy credential without restoring a different room and forgets only the chosen seat', () => {
  localStorage.setItem('schrodinger-multiplayer-seat', JSON.stringify(a));
  expect(restoreRoomSeat(b.gameId)).toBeUndefined();
  expect(loadRoomSeat(a.gameId)).toMatchObject(a);
  saveRoomSeat(b);
  expect(listRoomSeats()).toHaveLength(2);
  forgetRoomSeat(a);
  expect(loadRoomSeat(a.gameId)).toBeUndefined();
  expect(loadRoomSeat(b.gameId)).toMatchObject(b);
});

it('rejects invalid and mismatched storage entries', () => {
  localStorage.setItem('schrodinger-seat:' + a.gameId, JSON.stringify(b));
  expect(loadRoomSeat(a.gameId)).toBeUndefined();
  expect(listRoomSeats()).toEqual([]);
  expect(loadRoomSeat('../multi')).toBeUndefined();
});
