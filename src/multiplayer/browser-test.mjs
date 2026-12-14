import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { chromium } from './.validation/node_modules/playwright-core/index.mjs';

const aiTraffic = [];
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (/ai\.worker|fairy-schrodinger/.test(path)) aiTraffic.push(path);
  const file = path === '/' ? '/index.html' : path;
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
  const stream = createReadStream(process.env.MATCH_TEST_DIST ? resolve(process.env.MATCH_TEST_DIST, '.' + file) : new URL('../../dist' + file, import.meta.url));
  stream.on('error', () => { res.writeHead(404); res.end(); });
  stream.on('open', () => {
    res.setHeader('content-type', type[file.slice(file.lastIndexOf('.'))] ?? 'application/octet-stream');
    stream.pipe(res);
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, headless: true });
  const contexts = await Promise.all([browser.newContext(), browser.newContext({ viewport: { width: 390, height: 844 } })]);
  const sockets = new Map();
  const requests = [0, 0];
  let version = 0;
  let terminal;
  let offer;
  let missed = false;
  let peerBroadcasts = 0;
  let databaseBroadcasts = 0;
  const moves = [];
  const squares = [{ row: 6, col: 4 }, { row: 1, col: 4 }];
  const roster = ['white', 'black'].map((side, index) => ({
    id: side + '-pawn', side, visual: 'pawn', initialSquare: squares[index],
  }));
  const deliveryMs = [];
  const gameId = '10000000-0000-4000-8000-000000000001';
  const topic = '20000000-0000-4000-8000-000000000002';
  const frame = (socket, joined, name, payload) => socket.send(JSON.stringify([joined[0], null, joined[2], name, payload]));
  const broadcast = () => {
    databaseBroadcasts++;
    for (const [socket, joined] of sockets.values()) {
      frame(socket, joined, 'broadcast', { event: 'version', payload: { version } });
      frame(socket, joined, 'broadcast', { event: 'version', payload: { version } });
    }
  };
  for (const [index, context] of contexts.entries()) {
    await context.routeWebSocket('**/realtime/v1/websocket**', socket => {
      socket.onMessage(message => {
        if (typeof message !== 'string') {
          if (message[0] === 3 && message[6] === 1) {
            const payloadOffset = 7 + message.subarray(1, 6).reduce((sum, length) => sum + length, 0);
            const payload = JSON.parse(message.subarray(payloadOffset).toString('utf8'));
            assert.deepEqual(Object.keys(payload), ['version']);
            peerBroadcasts++;
            if (!missed) for (const [peer, [connection, joined]] of sockets) {
              if (peer !== index) frame(connection, joined, 'broadcast', { event: 'version', payload });
            }
          }
          return;
        }
        const value = JSON.parse(message);
        const [joinRef, ref, channel, event] = value;
        if (event === 'phx_join') sockets.set(index, [socket, value]);
        if (event === 'phx_leave' && sockets.get(index)?.[0] === socket) sockets.delete(index);
        socket.send(JSON.stringify([joinRef, ref, channel, 'phx_reply', { status: 'ok', response: {} }]));
      });
    });
    await context.route('**/functions/v1/multiplayer', async route => {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = route.request().postDataJSON();
      if (body.action === 'state') requests[index]++;
      const side = index === 0 ? 'white' : 'black';
      const before = version;
      if (body.action === 'join') { version++; broadcast(); }
      if (body.action === 'move') {
        assert.equal(body.expectedVersion, version);
        squares[index] = body.move.to;
        moves.push({ ...body.move, pieceId: side + '-pawn', version: ++version });
        if (moves.length !== 2) broadcast(); // The second ply arrives via the peer version notice.
      }
      if (body.action === 'draw-offer' || body.action === 'draw-decline' || body.action === 'draw-withdraw') {
        assert.equal(body.expectedVersion, version);
        offer = body.action === 'draw-offer' ? side : undefined;
        version++;
        broadcast();
      }
      if (body.action === 'draw-accept' || body.action === 'resign') {
        assert.equal(body.expectedVersion, version);
        terminal = body.action === 'draw-accept' ? { reason: 'Draw by agreement' }
          : { reason: 'Resignation', winner: side === 'white' ? 'black' : 'white' };
        offer = undefined;
        version++;
        if (!missed) broadcast();
      }
      const turn = moves.length % 2 ? 'black' : 'white';
      const view = {
        gameId, topic, side, joinCode: 'ABCDE', stateVersion: version,
        status: terminal ? 'finished' : version ? 'active' : 'waiting', ...terminal, drawOffer: offer,
        deadline: '2099-01-01',
        moves: moves.filter(move => move.version > (body.knownVersion ?? body.expectedVersion ?? -1)),
        legalMoves: turn === side && !terminal ? { [side + '-pawn']: [{ row: squares[index].row + (index === 0 ? -1 : 1), col: 4 }] } : {},
        state: {
          roster, pieces: roster.map((piece, i) => ({ ...piece, square: squares[i], ...(index === i && { power: 'pawn' }) })),
          ownOriginalPowers: { [side + '-pawn']: 'pawn' }, lastMove: moves.at(-1),
          turn, history: [], castling: {}, moveNumber: 1 + Math.floor(moves.length / 2), promotionsCount: {},
        },
        ...(body.action !== 'state' && { token: index === 0 ? 'a'.repeat(64) : 'b'.repeat(64) }),
      };
      assert(version >= before);
      await route.fulfill({ headers: cors, json: body.knownVersion === version ? { unchanged: true, stateVersion: version } : view });
    });
  }
  const [white, black] = await Promise.all(contexts.map(context => context.newPage()));
  const address = 'http://127.0.0.1:' + server.address().port;
  await Promise.all([white.goto(address + '/?trace-match=1'), black.goto(address + '/?trace-match=1')]);
  for (const page of [white, black]) await page.getByRole('button', { name: /multiplayer/i }).click();
  await white.getByRole('button', { name: 'Create room' }).click();
  await white.getByLabel('Room code').waitFor();
  await white.getByText('Live', { exact: true }).waitFor();
  await white.waitForTimeout(1800);
  const waiting = requests[0];
  const waitingBroadcasts = peerBroadcasts + databaseBroadcasts;
  assert(waiting >= 1, 'valid initial catch-up');
  await white.clock.install();
  await white.clock.fastForward(60000);
  assert.equal(requests[0], waiting);
  assert.equal(peerBroadcasts + databaseBroadcasts, waitingBroadcasts);
  await black.getByRole('button', { name: 'Enter room code' }).click();
  await black.getByLabel('Room code').fill('ABCDE');
  await black.getByRole('button', { name: 'Join game' }).click();
  for (const page of [white, black]) await page.getByRole('heading', { name: 'Online match' }).waitFor();
  await black.waitForTimeout(1800);
  const active = requests.slice();
  const activeBroadcasts = peerBroadcasts + databaseBroadcasts;
  await black.clock.install();
  await Promise.all([white.clock.fastForward(60000), black.clock.fastForward(60000)]);
  assert.deepEqual(requests, active);
  assert.equal(peerBroadcasts + databaseBroadcasts, activeBroadcasts);
  async function play(sender, receiver, from, to) {
    // Place a successful synchronization immediately before the move notice.
    const receiveBefore = requests[receiver === white ? 0 : 1];
    const refreshed = receiver.waitForResponse(response => response.url().endsWith('/functions/v1/multiplayer')
      && response.request().method() === 'POST' && response.request().postDataJSON()?.action === 'state');
    await receiver.getByRole('button', { name: 'Refresh room' }).click();
    await refreshed;
    assert(requests[receiver === white ? 0 : 1] > receiveBefore);
    await sender.getByRole('button', { name: new RegExp('^' + from + ',') }).click();
    const started = performance.now();
    await sender.getByRole('button', { name: to, exact: true }).click();
    await receiver.getByRole('cell').filter({ hasText: new RegExp(from + '.*' + to) }).waitFor();
    deliveryMs.push(Math.round(performance.now() - started));
    assert.equal(requests[receiver === white ? 0 : 1], receiveBefore + 2, 'duplicate notices coalesce');
    await sender.getByRole('cell').filter({ hasText: new RegExp(from + '.*' + to) }).waitFor();
  }
  await play(white, black, 'e2', 'e3');
  await play(black, white, 'e7', 'e6');
  console.log(JSON.stringify({ mockMoveToDisplayMs: deliveryMs, idleWaitingStateCalls: 0, idleActiveStateCalls: 0 }));
  await white.getByRole('button', { name: 'Offer draw' }).click();
  await black.getByRole('button', { name: 'Decline', exact: true }).click();
  await white.getByRole('button', { name: 'Offer draw' }).click();
  await black.getByRole('button', { name: 'Accept', exact: true }).waitFor();
  await white.getByRole('button', { name: 'Withdraw draw offer' }).click();
  await black.getByRole('button', { name: 'Accept', exact: true }).waitFor({ state: 'hidden' });

  await black.getByRole('button', { name: 'Main menu', exact: true }).click();
  await black.getByRole('button', { name: 'Return to menu', exact: true }).click();
  await black.getByRole('button', { name: /multiplayer/i }).click();
  await black.getByRole('heading', { name: 'Online match' }).waitFor();
  await black.reload();
  await black.getByRole('heading', { name: 'Online match' }).waitFor();
  assert.equal(await black.locator('.multiplayer-board button').count(), 64);
  const blackTab = await contexts[1].newPage();
  await blackTab.goto(address);
  await blackTab.getByText('You \u00b7 black', { exact: true }).waitFor();

  if (process.env.MATCH_TEST_DRAW) {
    await white.getByRole('button', { name: 'Offer draw' }).click();
    await blackTab.getByRole('button', { name: 'Accept', exact: true }).click();
    for (const page of [white, blackTab]) await page.getByRole('heading', { name: 'Draw', exact: true }).waitFor();
  } else {
    // Drop the terminal room broadcasts and recover through a private refresh.
    missed = true;
    await blackTab.getByRole('button', { name: 'Resign', exact: true }).click();
    await blackTab.getByRole('button', { name: 'Confirm resignation' }).click();
    await blackTab.getByRole('heading', { name: 'Opponent wins', exact: true }).waitFor();
    await white.getByRole('button', { name: 'Refresh room' }).click();
    await white.getByRole('heading', { name: 'You win', exact: true }).waitFor();
  }
  await white.getByRole('button', { name: 'Review game' }).click();
  await white.getByRole('button', { name: /^e2, white pawn/ }).waitFor();
  assert.equal(await white.getByRole('button', { name: /^e7, black pawn.*moves as/ }).count(), 0);
  assert.equal(await blackTab.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  console.log(JSON.stringify({ peerBroadcasts, databaseBroadcasts }));
  assert.deepEqual(aiTraffic, []);
  const single = await browser.newPage();
  await single.goto(address);
  await single.getByRole('button', { name: /singleplayer/i }).click();
  const until = Date.now() + 15000;
  while (!aiTraffic.some(path => /fairy-schrodinger.*\.wasm/.test(path)) && Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(aiTraffic.some(path => /fairy-schrodinger.*\.wasm/.test(path)), JSON.stringify(aiTraffic));
  console.log('Chromium smoke passed with mocked HTTP and Realtime: waiting/active idle, mobile perspective, reload, same-seat tabs, missed-event recovery and lazy WASM.');
} finally {
  await browser?.close();
  server.close();
}
