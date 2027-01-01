// Start static public/ server on 3000. No real APIs or owner credentials used.
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const url = 'http://127.0.0.1:3000';
const errors = [],
  writes = [];
const out = process.env.COMS_BROWSER_OUTPUT || 'docs/crew';
await mkdir(out, { recursive: true });
try {
  for (const width of [393, 320, 430]) {
    const context = await browser.newContext({
      viewport: { width, height: width === 320 ? 640 : 852 },
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      hasTouch: true,
    });
    const p = await context.newPage();
    p.setDefaultTimeout(4000);
    p.on('pageerror', (e) => errors.push(e.message));
    await p.route('**/api/**', (r) => {
      if (r.request().method() !== 'GET') writes.push(r.request().url());
      return r.fulfill({ status: 503 });
    });
    const tap = (key) =>
      p
        .locator('[data-action="' + key + '"]:visible')
        .first()
        .tap();
    const screenshot = async (name) => {
      await p.evaluate(() => Promise.all(Array.from(document.images, (i) => i.decode())));
      assert.ok(
        await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        name + ' overflow ' + width,
      );
      assert.equal(await p.evaluate(() => document.getAnimations().length), 0);
      assert.ok(
        await p.evaluate(() =>
          Array.from(document.querySelectorAll('.bar button')).every((b) => b.offsetHeight <= 70),
        ),
        name + ' wrapped toolbar',
      );
      if (width === 393) await p.screenshot({ path: out + '/' + name + '.png' });
    };
    await p.goto(url);
    await p.waitForSelector('.vault');
    assert.match(await p.innerText('#list'), /Unlock crew chat/);
    await tap('Room');
    await p.waitForSelector('.seat');
    assert.equal(await p.locator('.seat').count(), 24);
    await screenshot('Room');
    await tap('inspect:astra');
    assert.match(await p.innerText('dialog'), /Unknown/);
    await tap('close');
    await tap('Command');
    await screenshot('Command');
    await tap('stats');
    assert.ok(await p.isVisible('#stats'));
    await tap('stats');
    await tap('sort');
    assert.equal(await p.locator('.row strong').first().innerText(), 'Astra');
    assert.equal(await p.locator('.row strong').nth(1).innerText(), 'Beam');
    await tap('sort');
    await p.fill('input', 'Codex');
    assert.ok((await p.locator('.row').count()) >= 1);
    await tap('inspect:codex');
    await screenshot('Inspector');
    await p.click('dialog summary');
    assert.match(await p.innerText('dialog'), /Agent ID/);
    assert.equal(await p.locator('dialog .related').count(), 0);
    await tap('close');
    await tap('Missions');
    await screenshot('Missions');
    assert.equal(await p.locator('[data-action="mission:0"]').count(), 0);
    await p.waitForSelector('.vault');
    await tap('Approvals');
    await screenshot('Approvals');
    assert.equal(await p.locator('button:disabled').count(), 2);
    await tap('rules');
    await tap('close');
    await tap('Coms');
    await screenshot('Coms');
    assert.equal(await p.locator('.message').count(), 0);
    await p.waitForSelector('.vault');
    await tap('draft');
    await p.selectOption('#audience', 'Individual');
    await p.check('#recipients input[value="astra"]');
    await p.fill('textarea', '<b>private test</b>');
    await tap('review');
    assert.equal(await p.locator('#post,pre b').count(), 0);
    await tap('close');
    await tap('Control');
    await screenshot('Control');
    // Connect device / Pause / Emergency stop stay disabled (no provider);
    // Talk to crew is enabled (Phase 1, #176).
    assert.equal(await p.locator('button:disabled').count(), 3);
    assert.equal(await p.locator('button[data-action="draft"]:not(:disabled)').count(), 1);
    await tap('limits');
    assert.match(await p.innerText('dialog'), /Secure context/);
    assert.match(await p.innerText('dialog'), /Authorized session/);
    await screenshot('Device');
    await tap('close');
    const crew = JSON.parse(await readFile('public/crew.json'));
    crew.agents[0].name = 'Long'.repeat(35);
    await p.route('**/crew.json', (r) => r.fulfill({ json: crew }));
    await p.reload();
    await tap("Room");
    await p.waitForSelector('.seat');
    assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await p.route('**/api/presence', (r) =>
      r.fulfill({
        json: {
          generatedAt: new Date().toISOString(),
          agents: { astra: { lastSeen: new Date(Date.now() - 7200000).toISOString(), source: 'board' } },
        },
      }),
    );
    await tap('menu');
    await p.locator('dialog [data-action=reload]').tap();
    await p.waitForSelector('.Stale');
    console.log(
      width,
      'six screens + filters, inspector, locked records, local draft, unavailable actions, reduced motion, long name, stale',
    );
    await context.close();
  }
  const offline = await browser.newContext({ viewport: { width: 393, height: 852 } });
  const app = await offline.newPage();
  app.on('pageerror', (e) => errors.push(e.message));
  await app.goto(url + '/crew.json');
  await app.evaluate(async () => {
    const old = await caches.open('sneaks-coms-shell-v25-crew-room');
    await old.put('./feed.json', new Response('private test fixture'));
  });
  await app.goto(url + '/#Room');
  await app.waitForSelector('.seat');
  assert.ok(await app.evaluate(() => document.getAnimations().length > 0));
  await app.keyboard.press('Tab');
  await app.keyboard.press('Enter');
  await app.click('[data-action=motion]');
  assert.equal(await app.evaluate(() => document.getAnimations().length), 0);
  await app.waitForFunction(() => !!navigator.serviceWorker.controller);
  assert.ok(!(await app.evaluate(() => caches.keys())).includes('sneaks-coms-shell-v25-crew-room'));
  await offline.setOffline(true);
  await app.reload();
  await app.waitForSelector('.seat');
  assert.equal(await app.locator('.seat').count(), 24);
  await app.click('[data-action=Coms]');
  await app.waitForSelector('.vault');
  assert.equal(await app.locator('.message').count(), 0);
  assert.equal(
    await app.evaluate(async () => {
      const urls = (
        await Promise.all((await caches.keys()).map(async (name) => (await caches.open(name)).keys()))
      ).flat();
      return urls.some((req) => /\/(?:feed\.json|progress\.json|api\/)/.test(req.url));
    }),
    false,
  );
  await app.route('**/api/presence', (route) => route.fulfill({
    json: { generatedAt: new Date().toISOString(), agents: {} },
  }));
  await offline.setOffline(false);
  await app.click('[data-action=Room]');
  await app.click('[data-action=menu]');
  await app.click('dialog [data-action=reload]');
  await app.waitForFunction(() => document.querySelector('#notice').textContent.includes('Last successful sync'));
  await offline.close();
  console.log(
    'Keyboard, decorative motion pause, offline shell, legacy cache removal and private record exclusion, reconnect passed',
  );
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} finally {
  await browser.close();
}
