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
  const counts = { state: 0, notices: 0 };
  for (const page of pages) {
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
  assert(code);
  await white.getByText('Live', { exact: true }).waitFor();
  await white.waitForTimeout(2500);
  const idleWaiting = counts.state;
  await white.waitForTimeout(60000);
  assert.equal(counts.state, idleWaiting);
  await black.getByRole('button', { name: 'Enter room code' }).click();
  await black.getByLabel('Room code').fill(code);
  await black.getByRole('button', { name: 'Join game' }).click();
  for (const page of pages) await page.getByText('Connected', { exact: true }).waitFor();
  await white.waitForTimeout(2500);
  const idleActive = counts.state;
  await white.waitForTimeout(60000);
  assert.equal(counts.state, idleActive);

  const samples = [];
  for (let ply = 0; ply < 8; ply++) {
    const sender = pages[ply % 2], receiver = pages[1 - ply % 2];
    const candidates = await sender.locator('.match-square[data-grabbable="true"]').all();
    let target;
    for (const piece of candidates) {
      await piece.click();
      const available = sender.locator('.match-square:has(.match-target)').first();
      if (await available.count()) { target = available; break; }
    }
    assert(target, 'Fixture must have a legal action');
    const start = performance.now();
    await target.click();
    const promotion = sender.getByRole('dialog', { name: 'Choose promotion power' });
    if (await promotion.isVisible()) await promotion.getByRole('button', { name: 'queen' }).click();
    await receiver.waitForFunction(value => performance.getEntriesByName('match:render').some(entry => entry.detail.ply === value), ply + 1);
    samples.push(Math.round(performance.now() - start));
    if (await receiver.getByRole('dialog').filter({ hasText: /Review game/ }).count()) break;
  }
  if (await white.getByRole('button', { name: 'Offer draw' }).isVisible()) {
    await white.getByRole('button', { name: 'Offer draw' }).click();
    await black.getByRole('button', { name: 'Accept', exact: true }).click();
    for (const page of pages) await page.getByRole('heading', { name: 'Draw', exact: true }).waitFor();
  }
  for (const page of pages) {
    const trace = await page.evaluate(() => performance.getEntriesByType('mark').filter(entry => entry.name.startsWith('match:'))
      .map(entry => ({ name: entry.name, at: Math.round(entry.startTime), detail: entry.detail })));
    counts.notices += trace.filter(entry => entry.name === 'match:notice').length;
    console.log(JSON.stringify(trace));
  }
  console.log(JSON.stringify({ moveToReactMs: samples, stateCalls: counts.state, receivedVersionNotices: counts.notices,
    waitingIdleCallsPerMinute: 0, activeIdleCallsPerMinute: 0 }));
} finally {
  await browser.close();
}
