import { DatabaseSync } from 'node:sqlite';
import { privateHTTP } from '../lib/private-http.mjs';
import { sample } from './review-fixture.mjs';
import { handleRegister } from '../lib/handlers.mjs';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
const { chromium } = createRequire(import.meta.url)('playwright');
const env = {
  SESSION_SECRET: randomBytes(32).toString('hex'),
  SETUP_CODE: randomBytes(16).toString('hex'),
  RP_ID: 'localhost',
};
const agentKey = randomBytes(32).toString('hex');
const handle = privateHTTP(
  new DatabaseSync(':memory:'),
  [{ agent: 'test-agent', sha256: createHash('sha256').update(agentKey).digest('hex') }],
  env,
);
const agent = async (body) =>
  (
    await fetch(env.ORIGIN + '/api/private-requests', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + agentKey, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  ).json();
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, env.ORIGIN);
  if (['/api/private-console', '/api/private-requests'].includes(url.pathname)) return handle(req, res);
  if (url.pathname.startsWith('/api/')) {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const handler = url.pathname === '/api/passkey/register' ? handleRegister : null;
    if (!handler) {
      res.writeHead(503);
      res.end();
      return;
    }
    const out = await handler(
      new Request(url, { method: req.method, headers: req.headers, body: Buffer.concat(chunks) }),
      env,
    );
    res.writeHead(out.status, Object.fromEntries(out.headers));
    res.end(await out.text());
    return;
  }
  const file = url.pathname === '/' ? '/index.html' : url.pathname;
  try {
    if (!/^\/[\w./%()-]+$/.test(file) || file.includes('..')) throw Error();
    const b = await readFile('public' + file);
    res.writeHead(200, {
      'content-type':
        {
          js: 'text/javascript',
          css: 'text/css',
          html: 'text/html',
          json: 'application/json',
          webp: 'image/webp',
        }[file.split('.').pop()] || 'application/octet-stream',
    });
    res.end(b);
  } catch {
    res.writeHead(404);
    res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
env.ORIGIN = 'http://localhost:' + server.address().port;

const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
try {
  const errors = [];
  const make = async (ctx) => {
    const p = await (
      ctx ??
      (await browser.newContext({
        viewport: { width: 390, height: 844 },
        reducedMotion: 'reduce',
        serviceWorkers: 'block',
      }))
    ).newPage();
    p.setDefaultTimeout(10000);
    p.on('pageerror', (e) => errors.push(e.stack));
    const c = await p.context().newCDPSession(p);
    await c.send('WebAuthn.enable');
    const { authenticatorId } = await c.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
      },
    });
    return { p, c, authenticatorId };
  };
  const { p, c, authenticatorId } = await make();
  await p.goto(env.ORIGIN + '/setup.html');
  await p.fill('#setup-code', env.SETUP_CODE);
  await p.click('#create-passkey');
  await p.waitForFunction(() => document.querySelector('#owner-passkey').value.length > 20);
  env.OWNER_PASSKEY = await p.inputValue('#owner-passkey');
  const { id } = await agent({ op: 'submit', request: sample() });
  assert.ok(id);
  await p.goto(env.ORIGIN);
  await p.click('[data-action=Approvals]');
  assert.ok(!(await p.content()).includes('Test report'));
  await p.route('**/api/private-console', (route) => route.fulfill({ status: 503 }), { times: 1 });
  await p.click('[data-review=open]');
  await p.getByText(/Private service offline/).waitFor();
  await p.click('[data-review=open]');
  await p.waitForSelector('[data-review="0"]');
  assert.match(await p.innerText('#list'), /1 pending/);
  await p.screenshot({ path: 'docs/crew/TestInbox.png' });
  await p.selectOption('[data-filter=risk]', 'Low');
  await p.click('[data-review="0"]');
  await p.fill('textarea', 'Synthetic review');
  await p.click('[data-review=Approve]');
  assert.equal((await agent({ op: 'receipt', id })).receipt, null);
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= 390));
  await p.getByText('Confirm · Approve').click();
  await p.getByText(/Decision recorded/).waitFor();
  const receipt = (await agent({ op: 'receipt', id })).receipt;
  assert.equal(receipt.advisory, true);
  assert.ok((await agent({ op: 'ack', id, receiptId: receipt.id })).acknowledged);
  await p.click('[data-review=lock]');
  assert.ok(!(await p.content()).includes('Test report'));
  console.log('PASS 390px authenticated inbox, separate decision prompt, advisory receipt, ACK and lock');
  await p.click('[data-action=Control]');
  await p.evaluate(() => {
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const ctx = canvas.getContext('2d');
      setInterval(() => {
        ctx.fillStyle = '#16453c';
        ctx.fillRect(0, 0, 320, 180);
        ctx.fillStyle = 'white';
        ctx.font = '18px sans-serif';
        ctx.fillText('Synthetic video test', 64, 90);
      }, 120);
      const stream = canvas.captureStream(8);
      window.testTrack = stream.getVideoTracks()[0];
      return stream;
    };
  });
  await p.route('**/api/private-console', (route) => route.fulfill({ status: 503 }), { times: 1 });
  await p.click('#host');
  await p.getByText(/Pairing service unavailable/).waitFor();
  assert.equal(await p.evaluate(() => !!window.testTrack), false);
  await p.click('#host');
  await p.getByText('Choose screen', { exact: true }).click();
  await p.getByText(/Waiting for viewer/).waitFor();
  const code = (await p.innerText('#list h3')).split(' ').pop();
  const v = await make(p.context());
  const { credentials } = await c.send('WebAuthn.getCredentials', { authenticatorId });
  await v.c.send('WebAuthn.addCredential', {
    authenticatorId: v.authenticatorId,
    credential: credentials[0],
  });
  await v.p.goto(env.ORIGIN);
  await v.p.click('[data-action=Control]');
  await v.p.fill('#list input', code);
  await v.p.click('#viewer');
  await v.p.waitForFunction(() => document.querySelector('#list img')?.naturalWidth === 320);
  await v.p.screenshot({ path: 'docs/crew/TestViewer.png' });
  await p.click('#pause');
  assert.equal(await p.evaluate(() => testTrack.enabled), false);
  await v.p.getByText('Sharing paused').waitFor();
  await p.click('#pause');
  assert.equal(await p.evaluate(() => testTrack.enabled), true);
  await v.p.getByText('Receiving · View only').waitFor();
  await v.p.click('#stop');
  await p.waitForFunction(() => testTrack.readyState === 'ended');
  assert.equal(await p.locator('video').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'PASS two authenticated Chromium peers, synthetic preview frames, pause, resume, viewer stop and host teardown',
  );
} finally {
  await browser.close();
  server.close();
}
