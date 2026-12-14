/* Optional privileged test. Only the rooms created by this invocation are modified. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';

const url = new URL(process.env.SUPABASE_TEST_URL);
const ref = process.env.SUPABASE_TEST_PROJECT_REF;
const cli = process.env.SUPABASE_TEST_CLI;
const key = process.env.SUPABASE_TEST_KEY;
assert(ref && /^[a-z0-9]{20}$/.test(ref) && url.hostname === ref + '.supabase.co');
assert(cli && key, 'Set SUPABASE_TEST_CLI to the authenticated CLI binary and SUPABASE_TEST_KEY to the browser key');
const headers = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
async function call(body, status = 200) {
  const response = await fetch(new URL('/functions/v1/multiplayer', url), { method: 'POST', headers, body: JSON.stringify(body) });
  assert.equal(response.status, status, body.action);
  return response.json();
}
const health = await call({ action: 'health' });
assert(health.ready && health.apiProtocol === 3 && health.databaseProtocol === 3);
const browserKey = health.browserKey;
if (browserKey?.startsWith('sb_publishable_')) {
  headers.apikey = browserKey;
  headers.authorization = 'Bearer ' + browserKey;
}
const attempt = () => randomBytes(32).toString('hex');
const credentials = ({gameId, token}) => ({gameId, token});

function updateOwnFixture(room, assignment, status) {
  assert.match(room.gameId, /^[a-f0-9-]{36}$/);
  assert(Number.isInteger(room.stateVersion));
  const digest = createHash('sha256').update(room.token).digest('hex');
  const sql = `update public.fair_rooms set ${assignment}
    where id = '${room.gameId}' and white_hash = '${digest}'
      and version = ${room.stateVersion} and status = '${status}' returning id`.replace(/\s+/g, ' ');
  const output = execFileSync(cli, ['db', 'query', '--remote=' + ref, '--yes', '--output', 'json', sql], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15000,
  });
  assert.deepEqual(JSON.parse(output).rows, [{ id: room.gameId }]);
}
const waiting = await call({ action: 'create', attempt: attempt() });
updateOwnFixture(waiting, "deadline = now() - interval '1 second'", 'waiting');
const expired = await call({ action: 'state', ...credentials(waiting) });
assert.equal(expired.status, 'expired');
assert.equal(expired.reason, 'Room expired');
await call({ action: 'join', joinCode: waiting.joinCode, attempt: attempt() }, 404);

const host = await call({ action: 'create', attempt: attempt() });
const opponent = await call({ action: 'join', joinCode: host.joinCode, attempt: attempt() });
const white = await call({ action: 'state', ...credentials(host) });
const unit = (id, side, power, visual, row, col) => ({
  id, side, power, visual, square: { row, col }, initialSquare: { row, col }, hasMoved: true,
});
const pieces = [
  unit('wk', 'white', 'king', 'bishop', 2, 5),
  unit('wq', 'white', 'queen', 'rook', 2, 6),
  unit('bk', 'black', 'king', 'knight', 0, 7),
];
const board = {
  pieces, initialPieces: pieces, turn: 'white', history: [], status: 'playing', moveNumber: 1,
  castling: { white: { kingSide: false, queenSide: false }, black: { kingSide: false, queenSide: false } },
};
updateOwnFixture({ ...white, token: host.token }, `board = '${JSON.stringify(board)}'::jsonb`, 'active');
const played = await call({
  action: 'move', ...credentials(host), requestId: randomUUID(), expectedVersion: white.stateVersion,
  move: { from: { row: 2, col: 6 }, to: { row: 1, col: 6 } },
});
const observed = await call({ action: 'state', ...credentials(opponent) });
for (const result of [played, observed]) {
  assert.equal(result.status, 'finished');
  assert.equal(result.winner, 'white');
  assert.equal(result.reason, 'Checkmate');
  for (const piece of result.state.pieces) assert.equal(Object.hasOwn(piece, 'power'), piece.side === result.side);
}
console.log('Hosted test-only expiry and movement-power checkmate passed.');
