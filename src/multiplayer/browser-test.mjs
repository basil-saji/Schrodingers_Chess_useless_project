import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { chromium } from './.validation/node_modules/playwright-core/index.mjs';

const aiTraffic = [];
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  if (/ai\.worker|fairy-schrodinger/.test(path)) aiTraffic.push(path);
  const file = path === '/' ? '/index.html' : path;
  const type = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm' };
  const stream = createReadStream(new URL('../../dist' + file, import.meta.url));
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
  const gameId = '10000000-0000-4000-8000-000000000001';
  const topic = '20000000-0000-4000-8000-000000000002';
  const frame = (socket, joined, name, payload) => socket.send(JSON.stringify([joined[0], null, joined[2], name, payload]));
  for (const [index, context] of contexts.entries()) {
    await context.routeWebSocket('**/realtime/v1/websocket**', socket => {
      socket.onMessage(message => {
        if (typeof message !== 'string') return;
        const value = JSON.parse(message);
        const [joinRef, ref, channel, event] = value;
        if (event === 'phx_join') sockets.set(index, [socket, value]);
        if (event === 'phx_leave') sockets.delete(index);
        socket.send(JSON.stringify([joinRef, ref, channel, 'phx_reply', { status: 'ok', response: {} }]));
      });
    });
    await context.route('**/functions/v1/multiplayer', async route => {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*' };
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
      const body = route.request().postDataJSON();
      if (body.action === 'state') requests[index]++;
      if (body.action === 'join') {
        version = 1;
        for (const [socket, joined] of sockets.values()) frame(socket, joined, 'broadcast', { event: 'version', payload: { version } });
      }
      const side = index === 0 ? 'white' : 'black';
      const view = {
        gameId, topic, side, joinCode: 'ABCDE', stateVersion: version,
        status: version === 2 ? 'finished' : version === 1 ? 'active' : 'waiting',
        ...(version === 2 && { winner: 'white', reason: 'Resignation' }),
        deadline: '2099-01-01', legalMoves: {},
        state: { pieces: [], turn: 'white', history: [], castling: {}, moveNumber: 1, promotionsCount: {} },
        ...(body.action !== 'state' && { token: index === 0 ? 'a'.repeat(64) : 'b'.repeat(64) }),
      };
      await route.fulfill({ headers: cors, json: body.knownVersion === version ? { unchanged: true, stateVersion: version } : view });
    });
  }
  const [white, black] = await Promise.all(contexts.map(context => context.newPage()));
  const address = 'http://127.0.0.1:' + server.address().port;
  await Promise.all([white.goto(address), black.goto(address)]);
  for (const page of [white, black]) await page.getByRole('button', { name: /multiplayer/i }).click();
  await white.getByRole('button', { name: 'Create room' }).click();
  await white.getByLabel('Room code').waitFor();
  await white.getByText('Live', { exact: true }).waitFor();
  await white.waitForTimeout(1800);
  const waiting = requests[0];
  assert(waiting >= 1, 'valid initial catch-up');
  await white.clock.install();
  await white.clock.fastForward(60000);
  assert.equal(requests[0], waiting);
  await black.getByRole('button', { name: 'Enter room code' }).click();
  await black.getByLabel('Room code').fill('ABCDE');
  await black.getByRole('button', { name: 'Join game' }).click();
  for (const page of [white, black]) await page.getByRole('heading', { name: 'Online match' }).waitFor();
  await black.waitForTimeout(1800);
  const active = requests.slice();
  await black.clock.install();
  await Promise.all([white.clock.fastForward(60000), black.clock.fastForward(60000)]);
  assert.deepEqual(requests, active);
  await black.reload();
  await black.getByRole('heading', { name: 'Online match' }).waitFor();
  assert.equal(await black.locator('.multiplayer-board button').count(), 64);
  const blackTab = await contexts[1].newPage();
  await blackTab.goto(address);
  await blackTab.getByText('You · black', { exact: true }).waitFor();

  // Skip the last broadcast to both perspectives.
  version = 2;
  await white.getByRole('button', { name: 'Refresh room' }).click();
  await white.getByText('You win · Resignation', { exact: true }).waitFor();
  await blackTab.reload();
  await blackTab.getByText('Opponent wins · Resignation', { exact: true }).waitFor();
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
