import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { chromium } from './.validation/node_modules/playwright-core/index.mjs';

const address = process.env.MULTIPLAYER_TEST_FRONTEND;
assert(address, 'Set MULTIPLAYER_TEST_FRONTEND to a frontend linked to the disposable Supabase project');
const url = new URL(address);
url.searchParams.set('trace-match', '1');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const contexts = await Promise.all([browser.newContext(), browser.newContext({ viewport: { width: 390, height: 844 } })]);
  const pages = await Promise.all(contexts.map(context => context.newPage()));
  let ignoreBlackPeerNotice = true;
  const idleMs = Number(process.env.MULTIPLAYER_TEST_IDLE_MS ?? 60000);
  assert(Number.isInteger(idleMs) && idleMs >= 0);
  let dropBlackNotices = false;
  let firstDroppedAt;
  let dropped = 0;
  // White must receive the database version event. Keep the actual Black socket
  // connected, but suppress its advisory client broadcasts until White catches up.
  await pages[1].routeWebSocket('**/realtime/v1/websocket**', socket => {
    const upstream = socket.connectToServer();
    upstream.onMessage(message => {
      let broadcast = typeof message !== 'string' && Buffer.from(message)[0] === 4;
      if (typeof message === 'string') {
        try { broadcast = JSON.parse(message)[3] === 'broadcast'; } catch { /* Pass non-JSON transport frames. */ }
      }
      if (dropBlackNotices && broadcast) {
        firstDroppedAt ??= performance.now();
        if (performance.now() - firstDroppedAt < 550) { dropped++; return; }
      }
      socket.send(message);
    });
    socket.onMessage(message => {
      if (ignoreBlackPeerNotice && typeof message !== 'string' && Buffer.from(message)[0] === 3) return;
      if (ignoreBlackPeerNotice && typeof message === 'string') {
        try { if (JSON.parse(message)[3] === 'broadcast') return; } catch { /* Pass non-JSON transport frames. */ }
      }
      upstream.send(message);
    });
  });
  const counts = { state: 0, notices: 0, pageErrors: 0, navigationAborts: 0 };
  const failedRequests = [];
  const navigations = new Map();
  const traces = [];
  const capture = async (page) => {
    const trace = await page.evaluate(() => performance.getEntriesByType('mark').filter(entry => entry.name.startsWith('match:'))
      .map(entry => ({ name: entry.name, at: Math.round(entry.startTime), detail: entry.detail })));
    traces.push(trace);
    counts.notices += trace.filter(entry => entry.name === 'match:notice').length;
  };
  const reload = async page => {
    navigations.set(page, performance.now() + 3000);
    await page.reload();
  };
  for (const page of pages) {
    page.on('pageerror', () => { counts.pageErrors++; });
    page.on('requestfailed', request => {
      if (!request.url().includes('/functions/v1/multiplayer')) return;
      const error = request.failure()?.errorText;
      if (error === 'net::ERR_ABORTED' && (navigations.get(page) ?? 0) >= performance.now()) counts.navigationAborts++;
      else failedRequests.push({ action: request.postDataJSON()?.action, error });
    });
    page.on('request', request => {
      if (request.url().endsWith('/functions/v1/multiplayer') && request.method() === 'POST' &&
          request.postDataJSON()?.action === 'state') counts.state++;
    });
    await page.goto(url.toString());
    await page.getByRole('button', { name: /multiplayer/i }).click();
  }
  const [white, black] = pages;
  await white.getByRole('button', { name: 'Create room' }).click();
  const code = await white.getByLabel('Room code').textContent();
  const original = new URL(white.url()).pathname;
  assert.match(original, /^\/multi\/[a-f0-9-]+$/);
  assert(code);
  await white.getByText('Live', { exact: true }).waitFor();
  await white.waitForTimeout(2500);
  const idleWaiting = counts.state;
  await white.waitForTimeout(idleMs);
  assert.equal(counts.state, idleWaiting);
  await black.getByRole('button', { name: 'Enter room code' }).click();
  await black.getByLabel('Room code').fill(code);
  await black.getByRole('button', { name: 'Join game' }).click();
  await white.getByRole('heading', { name: 'Online match' }).waitFor();
  ignoreBlackPeerNotice = false;
  for (const page of pages) await page.getByText('Connected', { exact: true }).waitFor();
  await white.waitForTimeout(2500);
  const idleActive = counts.state;
  await white.waitForTimeout(idleMs);
  assert.equal(counts.state, idleActive);

  const samples = [];
  for (let ply = 0; ply < 2; ply++) {
    const sender = pages[ply % 2], receiver = pages[1 - ply % 2];
    const candidates = await sender.locator('.match-square[data-grabbable="true"]').all();
    let target;
    for (const piece of candidates) {
      await piece.click();
      const available = sender.locator('.match-square:has(.match-target)').first();
      if (await available.count()) { target = available; break; }
    }
    assert(target, 'Fixture must have a legal action');
    if (ply === 0 && process.env.MULTIPLAYER_TEST_DROP_NOTICES === "1") dropBlackNotices = true;
    const start = performance.now();
    await target.click();
    const promotion = sender.getByRole('dialog', { name: 'Choose promotion power' });
    if (await promotion.isVisible()) await promotion.getByRole('button', { name: 'queen' }).click();
    await receiver.waitForFunction(value => performance.getEntriesByName('match:render').some(entry => entry.detail.ply === value), ply + 1);
    samples.push(Math.round(performance.now() - start));
    if (dropBlackNotices) {
      assert(dropped >= 1, 'at least one real notification must have been suppressed');
      dropBlackNotices = false;
    }
    if (await receiver.getByRole('dialog').filter({ hasText: /Review game/ }).count()) break;
  }
  await white.getByRole('button', { name: 'Offer draw' }).click();
  await black.getByRole('button', { name: 'Decline', exact: true }).click();
  await white.getByRole('button', { name: 'Offer draw' }).click();
  await black.getByRole('button', { name: 'Accept', exact: true }).waitFor();
  await white.getByRole('button', { name: 'Withdraw draw offer' }).click();
  await black.getByRole('button', { name: 'Accept', exact: true }).waitFor({ state: 'hidden' });

  const secondBlackTab = await contexts[1].newPage();
  await secondBlackTab.goto(new URL(original, address).toString());
  await secondBlackTab.getByRole('heading', { name: 'Online match' }).waitFor();
  await secondBlackTab.getByRole('button', { name: 'Resign', exact: true }).click();
  const resign = secondBlackTab.getByRole('dialog', { name: 'Resign this match?' });
  assert.deepEqual(await resign.getByRole('button').allTextContents(), ['Cancel','Confirm resignation']);
  await resign.getByRole('button', { name: 'Cancel', exact: true }).click();
  await secondBlackTab.getByRole('button', { name: 'Resign', exact: true }).click();
  await resign.getByRole('button', { name: 'Confirm resignation' }).click();
  await white.getByRole('heading', { name: 'You win', exact: true }).waitFor();
  await black.getByRole('heading', { name: 'Opponent wins', exact: true }).waitFor();
  await secondBlackTab.getByRole('heading', { name: 'Opponent wins', exact: true }).waitFor();

  for (const page of pages) await capture(page);
  await white.getByRole('dialog').getByRole('button', { name: 'Play again', exact: true }).click();
  await white.getByLabel('Room code').waitFor();
  const nextRoom = new URL(white.url()).pathname;
  assert.notEqual(nextRoom, original);
  await reload(white);
  await white.getByLabel('Room code').waitFor();
  assert.equal(new URL(white.url()).pathname, nextRoom);
  await white.getByRole('button', { name: 'Refresh room' }).click();
  await white.getByText('Room is already up to date.', { exact: true }).waitFor();
  await white.getByRole('button', { name: 'Back', exact: true }).click();
  await white.waitForURL(url => url.pathname === '/');
  await white.getByRole('button', { name: /multiplayer/i }).click();
  await white.getByRole('button', { name: 'Resume match', exact: true }).click();
  await white.getByLabel('Room code').waitFor();
  assert.equal(new URL(white.url()).pathname, nextRoom);
  await white.getByRole('button', { name: 'Close room' }).click();
  await white.getByRole('heading', { name: 'Match ended', exact: true }).waitFor();
  await reload(white);
  await white.getByRole('heading', { name: 'Room unavailable' }).waitFor();
  navigations.set(black, performance.now() + 3000);
  await black.goto(new URL(nextRoom, address).toString());
  await black.getByText('No saved seat for this room on this browser.').waitFor();
  assert.equal(counts.pageErrors, 0);
  assert.deepEqual(failedRequests, []);
  for (const trace of traces) console.log(JSON.stringify(trace));
  console.log(JSON.stringify({ moveToReactMs: samples, stateCalls: counts.state, receivedVersionNotices: counts.notices,
    idleWindowMs: idleMs, waitingIdleCalls: 0, activeIdleCalls: 0, droppedNotices: dropped }));
} finally {
  await browser.close();
}
