/* Run against a disposable deployed Supabase project. See MULTIPLAYER.md. */
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

const url = process.env.SUPABASE_TEST_URL;
let key = process.env.SUPABASE_TEST_KEY;
assert(url && key, 'Set SUPABASE_TEST_URL and SUPABASE_TEST_KEY for a disposable project');
const headers = { apikey: key, authorization: 'Bearer ' + key, 'content-type': 'application/json' };
async function call(body) {
  const response = await fetch(url + '/functions/v1/multiplayer', {
    method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json() };
}
function privateView(view, side) {
  assert.equal(view.side, side);
  assert.equal(view.state.history.length, 0);
  for (const piece of view.state.pieces) assert.equal(Object.hasOwn(piece, 'power'), piece.side === side);
  for (const key of Object.keys(view.state.ownOriginalPowers)) {
    assert(view.state.roster.some(piece => piece.id === key && piece.side === side));
  }
}
const seat = ({ gameId, token }) => ({ gameId, token });
const health = await call({ action: 'health' });
assert.equal(health.status, 200);
const { browserKey, ...protocolHealth } = health.data;
assert.deepEqual(protocolHealth, {
  apiProtocol: 3, databaseProtocol: 3, ready: true,
  actions: ['create','join','state','move','resign','close','draw-offer','draw-accept','draw-decline','draw-withdraw'],
});
if (typeof browserKey === 'string') {
  assert(browserKey.startsWith('sb_publishable_') || JSON.parse(Buffer.from(browserKey.split('.')[1], 'base64url')).role === 'anon');
  key = browserKey;
  headers.apikey = key;
  headers.authorization = 'Bearer ' + key;
}
const attempt = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), n => n.toString(16).padStart(2, '0')).join('');
const create = { action: 'create', attempt: attempt() };
const created = await call(create);
assert.equal(created.status, 200);
const white = created.data;
assert.equal((await call(create)).data.token, white.token);
privateView(white, 'white');
const direct = await fetch(url + '/rest/v1/fair_rooms?select=*', { headers });
assert([401, 403, 404].includes(direct.status));
assert.equal((await call({ action: 'state', gameId: white.gameId, token: '0'.repeat(64) })).status, 401);
assert.equal((await call({ action: 'create', board: {} })).status, 400);
assert.equal((await call(' '.repeat(1100))).status, 400);

const client = createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
let observe;
const notices = [];
const channel = client.channel('fair:' + white.topic).on('broadcast', { event: 'version' }, ({ payload }) => {
  notices.push(payload);
  observe?.();
});
try {
  await waitFor(done => channel.subscribe(status => {
    if (status === 'SUBSCRIBED') done();
  }));
  const joins = await Promise.all([1, 2].map(async () => {
    const request = { action: 'join', joinCode: white.joinCode, attempt: attempt() };
    return { ...await call(request), request };
  }));
  assert.deepEqual(joins.map(result => result.status).sort(), [200, 404]);
  const winner = joins.find(result => result.status === 200);
  const black = winner.data;
  assert.equal((await call(winner.request)).data.token, black.token);
  privateView(black, 'black');
  await waitForNotice(1);
  const front = (await call({ action: 'state', ...seat(white) })).data;
  privateView(front, 'white');
  const id = Object.keys(front.legalMoves).find(id => front.legalMoves[id].length > 0);
  assert(id, 'Fixture game needs a legal opening move');
  const piece = front.state.pieces.find(piece => piece.id === id);
  const to = front.legalMoves[id][0];
  const intent = {
    action: 'move', ...seat(white), expectedVersion: front.stateVersion, requestId: crypto.randomUUID(),
    move: { from: piece.square, to, ...(piece.power === 'pawn' && [0, 7].includes(to.row) && { promotion: 'queen' }) },
  };
  const outcomes = await Promise.all([
    call(intent), call(intent),
  ]);
  const successes = outcomes.filter(response => response.status === 200);
  assert.equal(successes.length, 2);
  assert.equal((await call({ ...intent, requestId: crypto.randomUUID() })).status, 409);
  const accepted = successes[0].data;
  assert.equal(accepted.stateVersion, front.stateVersion + 1);
  await waitForNotice(accepted.stateVersion);
  assert.deepEqual(await call({ action: 'state', ...seat(white), knownVersion: accepted.stateVersion }), {
    status: 200, data: { unchanged: true, stateVersion: accepted.stateVersion, apiProtocol: 3 },
  });
  await client.removeChannel(channel);
  const offer = await call({
    action: 'draw-offer', ...seat(black), expectedVersion: accepted.stateVersion, requestId: crypto.randomUUID(),
  });
  assert.equal(offer.status, 200);
  assert.equal(offer.data.drawOffer, 'black');
  const accept = {
    action: 'draw-accept', ...seat(white), expectedVersion: offer.data.stateVersion, requestId: crypto.randomUUID(),
  };
  const finished = await call(accept);
  assert.equal(finished.status, 200);
  assert.equal(finished.data.winner, null);
  assert.equal(finished.data.reason, 'Draw by agreement');
  assert.equal((await call(accept)).data.stateVersion, finished.data.stateVersion);
  const restored = await call({ action: 'state', ...seat(black), knownVersion: accepted.stateVersion });
  assert.equal(restored.data.reason, 'Draw by agreement');
  privateView(restored.data, 'black');
  assert.equal((await call(intent)).data.stateVersion, restored.data.stateVersion);
  console.log('Deployed multiplayer integration passed');
} finally {
  await client.removeChannel(channel);
  client.realtime.disconnect();
}

function waitFor(setup) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Realtime timed out')), 10000);
    setup(() => { clearTimeout(timer); resolve(); });
  });
}
async function waitForNotice(version) {
  const check = () => notices.some(payload => {
    assert(Object.keys(payload).every(field => field === 'version' || field === 'id'));
    if (Object.hasOwn(payload, 'id')) {
      assert.match(payload.id, /^[0-9a-f-]{36}$/);
      assert.notEqual(payload.id, white.gameId);
    }
    return payload.version === version;
  });
  if (!check()) await waitFor(done => { observe = () => { if (check()) done(); }; });
}
