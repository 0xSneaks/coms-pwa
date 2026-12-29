// Serve public/ at localhost:3000. No backend or credentials required.
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', r => { if (r.method() !== 'GET') writes.push(r.url()); });
  await page.route('**/api/**', r => r.fulfill({ status: 503 }));
  page.setDefaultTimeout(7000);
  await page.clock.install();
  // Substitute only the read interface. No real passkey, server or private records.
  await page.route('**/status.js', route => route.fulfill({
    contentType: 'text/javascript',
    body: `export async function fetchStatus() {
      const observed = new Date().toISOString();
      return {
        observed, roomView: 'fixture', expiresAt: new Date(Date.now() + 90000).toISOString(),
        sources: { board: true }, presence: { generatedAt: observed, agents: {} },
        events: ['alpha', 'beta'].map(project => ({ project, who: 'fixture', what: project, kind: 'Board' }))
      };
    }
    export const refreshRoom = fetchStatus;`,
  }));
  await page.goto('http://127.0.0.1:3000/');
  const tap = action => page.locator('[data-action="' + action + '"]').first().click();
  await tap('Workers');
  for (const width of [320, 393, 430]) {
    await page.setViewportSize({ width, height: 750 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
      [...document.querySelectorAll('nav button')].every(b => b.scrollWidth <= b.clientWidth)));
  }
  if (process.env.WORKER_SCREEN) await page.screenshot({ path: process.env.WORKER_SCREEN });
  await tap('worker:start');
  await tap('worker:pause');
  await page.clock.runFor(6000);
  assert.match(await page.locator('#list').innerText(), /Paused/);
  await tap('worker:resume');
  await tap('Room');
  await page.clock.runFor(5000);
  assert.match(await page.locator('#worker-return').innerText(), /Completed/);
  await tap('Workers');
  await tap('worker:start');
  await tap('worker:stop');
  await page.clock.runFor(5000);
  assert.equal(await page.locator('#list .badge').count(), 3);
  await tap('Room');
  assert.match(await page.locator('#worker-return').innerText(), /Stopped/);
  await page.reload();
  await tap('Workers');
  assert.equal(await page.locator('#list .badge').count(), 1);
  await tap('Room');
  await tap('unlock');
  await page.waitForSelector('[data-action="lock"]');
  await tap('Coms');
  const filter = page.locator('#project-filter');
  await filter.selectOption('alpha');
  await tap('worker:project');
  await tap('thread:alpha');
  await filter.selectOption('beta');
  await page.clock.runFor(5000);
  const slot = page.locator('#worker-return');
  assert.doesNotMatch(await slot.innerText(), /Completed|alpha/);
  await filter.selectOption('alpha');
  assert.match(await slot.innerText(), /Completed/);
  assert.equal(await slot.locator('details').count(), 1);
  await tap('worker:project');
  await tap('thread:alpha');
  await tap('lock');
  await page.clock.runFor(6000);
  await tap('Workers');
  assert.doesNotMatch(await page.locator('#list').innerText(), /alpha|Completed|Stopped/);
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} finally { await browser.close(); }
