import { expect, it } from 'vitest';
import { parseMultiplayerRequest, readMultiplayerRequest } from './protocol';

const mutation = {
  gameId: '10000000-0000-4000-8000-000000000001',
  token: 'a'.repeat(64),
  requestId: '20000000-0000-4000-8000-000000000002',
  expectedVersion: 2,
  action: 'move',
  move: { from: { row: 0, col: 1 }, to: { row: 4, col: 1 } },
};

it('accepts only a versioned move intent with bounded coordinates', () => {
  expect(parseMultiplayerRequest(mutation)).toEqual(mutation);
  const create = { action: 'create', attempt: 'b'.repeat(64) };
  const join = { ...create, action: 'join', joinCode: 'ABCDE' };
  expect(parseMultiplayerRequest(create)).toEqual(create);
  expect(parseMultiplayerRequest(join)).toEqual(join);
  for (const value of [
    { ...mutation, status: 'finished' },
    { ...mutation, expectedVersion: '2' },
    { ...mutation, token: 'K7P4X' },
    { ...mutation, move: { ...mutation.move, pieceId: 'white-pawn-1' } },
    { ...mutation, move: { ...mutation.move, promotion: 'king' } },
    { ...mutation, move: { ...mutation.move, to: { row: 8, col: 1 } } },
    { ...join, joinCode: 'OOOOO' },
    { ...create, attempt: 'short' },
    { action: 'create', token: mutation.token },
    [],
    null,
  ]) expect(parseMultiplayerRequest(value)).toBeUndefined();
});

it('rejects oversized request bodies even when content-length is missing', async () => {
  const request = (body: string) => new Request('https://example.test', {
    method: 'POST', body, headers: { 'Content-Type': 'application/json' },
  });
  expect(await readMultiplayerRequest(request(JSON.stringify(mutation)))).toEqual(mutation);
  expect(await readMultiplayerRequest(request(' '.repeat(1024) + '{"action":"create"}'))).toBeUndefined();
  expect(await readMultiplayerRequest(request('{"action":'))).toBeUndefined();
});
