// Start static public/ server on 3000. No real APIs or owner credentials used.
import { createRequire } from 'node:module';
import { mkdir, readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const url = 'http://127.0.0.1:3000';
const errors = [],
  writes = [];
const out = 'docs/crew';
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
    await p.locator('dialog .related').first().tap();
    assert.match(await p.innerText('dialog'), /Progress archive/);
    await tap('close');
    await tap('Missions');
    await screenshot('Missions');
    await tap('mission:0');
    await tap('close');
    await tap('Approvals');
    await screenshot('Approvals');
    assert.equal(await p.locator('button:disabled').count(), 2);
    await tap('rules');
    await tap('close');
    await tap('Coms');
    await screenshot('Coms');
    await p.selectOption('#project-filter', 'coms-pwa');
    assert.ok((await p.locator('.message').count()) > 0);
    await p.locator('.message').first().tap();
    await tap('team:coms-pwa');
    assert.equal(await p.inputValue('#audience'), 'Project team');
    assert.equal(await p.inputValue('#project'), 'coms-pwa');
    await p.fill('textarea', 'Project test');
    await tap('review');
    assert.equal(await p.locator('#post').count(), 0);
    await p.click('#copy-draft');
    await p.waitForFunction(() =>
      document.querySelector('dialog [role=status]').textContent.includes('Nothing sent'),
    );
    await tap('close');
    await p.selectOption('#project-filter', '');
    await tap('event:0');
    await tap('close');
    await tap('unread');
    assert.equal(await p.locator('[data-action="event:0"]').count(), 0);
    await tap('draft');
    await p.selectOption('#audience', 'Individual');
    await p.check('#recipients input[value="astra"]');
    await p.fill('textarea', '<b>private test</b>');
    await tap('review');
    assert.equal(await p.locator('#post,pre b').count(), 0);
    await tap('close');
    await tap('Control');
    await screenshot('Control');
    assert.equal(await p.locator('button:disabled').count(), 4);
    await tap('limits');
    assert.match(await p.innerText('dialog'), /Secure context/);
    assert.match(await p.innerText('dialog'), /Authorized session/);
    await screenshot('Device');
    await tap('close');
    const crew = JSON.parse(await readFile('public/crew.json'));
    crew.agents[0].name = 'Long'.repeat(35);
    await p.route('**/crew.json', (r) => r.fulfill({ json: crew }));
    await p.reload();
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
    await tap('reload');
    await p.waitForSelector('.Stale');
    console.log(
      width,
      'six screens + filters, inspector, unread, local draft, unavailable actions, reduced motion, long name, stale',
    );
    await context.close();
  }
  const offline = await browser.newContext({ viewport: { width: 393, height: 852 } });
  const app = await offline.newPage();
  app.on('pageerror', (e) => errors.push(e.message));
  await app.goto(url);
  await app.waitForSelector('.seat');
  assert.ok(await app.evaluate(() => document.getAnimations().length > 0));
  await app.keyboard.press('Tab');
  await app.keyboard.press('Enter');
  await app.click('[data-action=motion]');
  assert.equal(await app.evaluate(() => document.getAnimations().length), 0);
  await app.waitForFunction(() => !!navigator.serviceWorker.controller);
  await offline.setOffline(true);
  await app.reload();
  await app.waitForSelector('.seat');
  assert.equal(await app.locator('.seat').count(), 24);
  await app.click('[data-action=Coms]');
  await app.waitForSelector('.message');
  await offline.setOffline(false);
  await app.click('[data-action=Room]');
  await app.click('[data-action=menu]');
  await app.click('[data-action=reload]');
  await app.waitForFunction(() => !document.querySelector('#notice').textContent);
  await offline.close();
  console.log('Keyboard, decorative motion pause, offline shell and archive, reconnect passed');
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
} finally {
  await browser.close();
}
