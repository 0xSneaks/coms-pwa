// End-to-end check of the real browser code (public/send.js, app.js,
// setup.js) against the real handlers, in Chromium with a virtual
// platform authenticator (user verification on = "Face ID passed").
// GitHub is faked in-process; nothing leaves the machine.
//
//   node test/e2e-send.mjs        (needs the `playwright` package + Chromium)
import { handleWorkerPilot } from '../lib/worker-pilot.mjs';
import { workerPreview } from '../lib/worker-preview.mjs';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { cloudReturn } from '../tools/worker/cloud-return.mjs';
import http from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { handlePresence } from '../lib/presence.mjs';
import { handleStatus } from '../lib/status.mjs';
import { handleOrder, handleRegister } from '../lib/handlers.mjs';
import { fakeGitHub } from './webauthn-helper.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const BOARD = '# BOARD\n\n## 📬 Latest handoffs\n- [codex → muse] owner-test · private signal · [handoff](handoffs/2026-10-25_0120_codex_owner-test.md)\n\n## 📨 Requests (agent → agent)\n\n- [a → b] p · x · OPEN · 2026-10-24\n\n---\n';

const gh = fakeGitHub({ board: BOARD });
const env = { WORKER_PILOT_MODE: 'signed-fixture-v1', VERCEL_ENV: 'development', SESSION_SECRET: 'e'.repeat(40), SETUP_CODE: 'setup-e2e-code', GITHUB_TOKEN: 'fake', RP_ID: 'localhost' };
const results = [];
const tree = 'a'.repeat(40);
let archived = ['2026-01-02_1234_astra_test-only.md'];
let roomDown = false;
let presenceReads = 0;
let roomRefreshes = 0;
const roomFetch = (url, init) => {
  if (roomDown) return Response.json({}, { status: 502 });
  if (url.endsWith('/git/trees/HEAD'))
    return Response.json({ tree: [{ path: 'handoffs', type: 'tree', sha: tree }] });
  if (url.endsWith('/git/trees/' + tree))
    return Response.json({ tree: archived.map((path) => ({ path, type: 'blob' })) });
  return gh.fetchImpl(url, init);
};
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, env.ORIGIN);
  if (url.pathname.startsWith('/api/')) {
    const chunks = []; for await (const c of req) chunks.push(c);
    const request = new Request(url, { method: req.method, headers: req.headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const routes = { '/api/worker-pilot': handleWorkerPilot, '/api/worker-fixture': request => workerPreview(request, 'preview'),
      '/api/status': handleStatus, '/api/order': handleOrder,
      '/api/presence': handlePresence, '/api/passkey/register': handleRegister };
    if (url.pathname === '/api/presence') presenceReads++;
    if (url.pathname === '/api/status' && JSON.parse(Buffer.concat(chunks).toString()).action === 'room-refresh')
      roomRefreshes++;
    const handler = routes[url.pathname];
    const out = await handler(request, env, {
      fetch: handler === handleStatus ? roomFetch : gh.fetchImpl,
      limit: () => true, limitChallenge: () => true, limitSend: () => true
    });
    res.writeHead(out.status, Object.fromEntries(out.headers)); res.end(Buffer.from(await out.arrayBuffer()));
    return;
  }
  const path = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1));
  try { const body = await readFile(join(PUBLIC, path)); res.writeHead(200, { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' }); res.end(body); }
  catch { res.writeHead(404); res.end(); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
env.ORIGIN = `http://localhost:${server.address().port}`;

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? {executablePath: process.env.CHROMIUM_PATH} : {});
try {
  const page = await (await browser.newContext({
    viewport: { width: 393, height: 852 }, hasTouch: true, reducedMotion: 'reduce'
  })).newPage();
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: {
    protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true } });

  // 1. One-time setup page creates the passkey and shows OWNER_PASSKEY.
  await page.goto(`${env.ORIGIN}/setup.html`);
  await page.fill('#setup-code', 'setup-e2e-code');
  await page.click('#create-passkey');
  await page.waitForFunction(() => document.querySelector('#owner-passkey').value.length > 20, null, { timeout: 15000 });
  const owner = await page.inputValue('#owner-passkey');
  check('setup page registers a passkey', JSON.parse(owner).id.length > 10);
  env.OWNER_PASSKEY = owner; // what Sneaks pastes into Vercel

  // 2. The main app sends a REACT order with Face ID.
  await page.goto(`${env.ORIGIN}/classic.html`);
  await page.fill('#command-input', 'E2E: wire the relay');
  await page.click('[data-command="check"]');
  const visible = await page.inputValue('#command-output');
  check('command box shows its own part first', visible.split('\n').slice(0, 4).join(' ').includes('E2E: wire the relay'));
  await page.click('#send-command');
  await page.waitForFunction(() => /Recorded on board|failed|cancel|not/i.test(document.querySelector('#send-status').textContent), null, { timeout: 15000 });
  const status = await page.textContent('#send-status');
  check('Send to crew succeeds', status.includes('Recorded on board'), status.trim());
  const orders = [...gh.files.keys()].filter((k) => k.startsWith('orders/'));
  const board = gh.files.get('BOARD.md').text;
  check('order file + board line written', orders.length === 1 && board.includes('- [sneaks → all] general · REACT: E2E: wire the relay · OPEN'));

  await page.clock.install();
  await page.goto(env.ORIGIN + '/?workerPreview=1#Workers');
  check('no saved pilot controls while locked', await page.locator('#owner-worker').count() === 0);
  const fixtureResponse = () => page.waitForResponse(r => r.url().endsWith('/api/worker-fixture'), {timeout: 10000});
  const roomResult = fixtureResponse();
  await page.click('[data-action="worker:start"]');
  await page.click('nav [data-action=Room]');
  await page.clock.runFor(4600);
  const roomResponse = await roomResult;
  check('SDK simulation reaches preview handler', roomResponse.ok(), String(roomResponse.status()));
  await page.locator('#worker-return').getByText('Completed').waitFor({ timeout: 5000 });
  check('SDK receipt returns to Room', (await page.innerText('#worker-return')).includes('4/4 checks passed'));
  await page.click('[data-action=Missions]');
  gh.files.set('TICKETS.md',{text:'## #007 · OPEN · blocker · [a → codex] owner-test · Private test record',sha:'fixture'});
  gh.files.get('BOARD.md').text=gh.files.get('BOARD.md').text.replace('---','- [sneaks → all] general · ROLL CALL · OPEN · 2026-10-25 → [order](orders/2026-10-25_0100_abcdef012345.md) · codex ✓ check 01:15 ET\n---');
  check('no private data before unlock', !/private signal|Private test record/.test(await page.content()));
  await page.click('[data-action=unlock]');
  await page.waitForSelector('[data-action=lock]');
  check('owner ticket readable after verification', (await page.innerText('#list')).includes('Private test record'));
  await page.click('nav [data-action=Workers]');
  await page.click('[data-action="pilot:run"]');
  await page.waitForFunction(() => document.querySelector('#owner-worker').innerText.includes('SDK simulation completed'), null, {timeout: 8000});
  const pilotWrites = () => gh.calls.filter(c => c.method === 'PUT' && c.path.startsWith('worker-receipts/')).length;
  check('fresh passkey approval saves a claim and a verified result', pilotWrites() === 2);
  await page.click('nav [data-action=Room]');
  check('owner receipt reaches Room', (await page.innerText('#owner-worker')).includes('simulation completed'));
  await page.click('[data-action=lock]');
  check('lock clears pilot record', await page.locator('#owner-worker').count() === 0);
  await page.click('[data-action=unlock]');
  await page.waitForSelector('[data-action=lock]');
  await page.click('nav [data-action=Workers]');
  await page.click('[data-action="pilot:status"]');
  await page.waitForFunction(() => document.querySelector('#owner-worker').innerText.includes('SDK simulation completed'), null, {timeout: 8000});
  check('receipt recovery performs no additional write', pilotWrites() === 2);
  await page.click('nav [data-action=Room]');
  await page.click('[data-action="inspect:codex"]');
  await page.click('dialog summary');
  check('owner sees board evidence in inspector', (await page.innerText('dialog')).includes('owner-test'));
  await page.click('dialog .related');
  check('inspector opens private ticket', (await page.innerText('dialog')).includes('Private test record'));
  await page.click('dialog .close');
  await page.click('nav [data-action=Coms]');
  await page.selectOption('#project-filter','owner-test');
  check('unlocked project thread shows private handoff', (await page.innerText('#list')).includes('private signal'));
  const projectResult = fixtureResponse();
  const boardBefore = gh.files.get('BOARD.md').text;
  await page.click('[data-action="worker:project"]');
  await page.click('[data-action="thread:owner-test"]');
  await page.clock.runFor(4600);
  const fixtureRequest = (await projectResult).request();
  check('fixture sends no project data', !fixtureRequest.postData() &&
    !JSON.stringify(fixtureRequest.headers()).includes('owner-test') && !fixtureRequest.headers().referer);
  await page.locator('#worker-return').getByText('Completed').waitFor({ timeout: 5000 });
  check('SDK receipt delivered once to verified project', await page.locator('#worker-return .worker').count() === 1 &&
    (await page.innerText('#worker-return')).includes('owner-test') && gh.files.get('BOARD.md').text === boardBefore);
  await page.locator('.message').first().click();
  await page.click('[data-action="team:owner-test"]');
  await page.fill('textarea','Local team test');
  await page.click('[data-action=review]');
  check('team draft cannot broadcast', await page.locator('#post').count()===0);
  await page.click('#copy-draft');
  await page.waitForFunction(()=>document.querySelector('dialog [role=status]').textContent.includes('Nothing sent'));
  await page.click('dialog .close');
  await page.click('[data-action=unread]');
  check('opened event excluded from unread',await page.locator('.message').count()===0);
  await page.click('[data-action="calls:"]');
  check('check-in appears with exact owner order', (await page.innerText('dialog')).includes('01:15 ET') && (await page.getAttribute('dialog a','href')).endsWith('orders/2026-10-25_0100_abcdef012345.md'));
  await page.click('dialog .close');
  await page.click('nav [data-action=Room]');
  const astra = page.locator('[data-action="inspect:astra"]');
  check('archived board evidence never claims Astra is working',
    /Activity unknown.*stale record.*Board handoff archive/s.test(await astra.innerText()));
  check('initial owner snapshot records last successful sync',
    (await page.innerText('#notice')).includes('Last successful sync'));
  gh.files.set('TICKETS.md', {
    text: '## #007 · DONE · request · [a → codex] owner-test · Private test record', sha: 'completed'
  });
  const refresh = page.getByRole('button', { name: 'Refresh Crew Room' });
  const roomRead = () => page.waitForResponse((response) =>
    response.url().endsWith('/api/status') && response.request().postDataJSON().action === 'room-refresh');
  let received = roomRead();
  await refresh.click();
  check('header refresh re-reads the authoritative snapshot', (await received).ok());
  await page.click('nav [data-action=Missions]');
  check('completed ticket updates Missions after refresh', (await page.innerText('#list')).includes('Completed'));
  await page.click('nav [data-action=Room]');

  received = roomRead();
  await page.evaluate(() => {
    const finger = (y) => new Touch({ identifier: 1, target: document.body, clientX: 160, clientY: y });
    document.body.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [finger(100)] }));
    document.body.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [finger(200)] }));
  });
  check('downward gesture refreshes the owner backend', (await received).ok());
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('Last successful sync'));
  received = roomRead();
  await page.clock.fastForward(30000);
  check('visible Crew Room polls owner state after 30 seconds', (await received).ok());
  roomDown = true;
  received = roomRead();
  await refresh.click();
  check('upstream read failure returns 502', (await received).status() === 502);
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('stale evidence'));
  check('failed refresh retains explicitly stale evidence',
    /Activity unknown.*stale record/s.test(await astra.innerText()));
  const retries = roomRefreshes;
  await page.clock.fastForward(30000);
  check('failed requests back off past the regular polling interval', roomRefreshes === retries);
  roomDown = false;
  received = roomRead();
  await page.clock.fastForward(30000);
  check('automatic retry recovers after upstream failure', (await received).ok());
  await page.waitForFunction(() => !document.querySelector('#notice').classList.contains('sync-error'));

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  check('backgrounding clears private evidence', !(await astra.innerText()).includes('Board handoff archive'));
  const readsBefore = presenceReads;
  await page.evaluate(() => {
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.querySelector('#notice').textContent.includes('Board locked'));
  check('foreground synchronizes immediately while preserving the owner lock', presenceReads > readsBefore);
  await page.locator('[data-action=unlock]').click();
  await page.waitForSelector('[data-action=lock]');
  await page.click('nav [data-action=Coms]');
  await page.click('[data-action=lock]');
  check('lock clears feed, filters and tickets', !/private signal|Private test record|owner-test/.test(await page.content()));
  check('lock removes roll call history',await page.locator('[data-action="calls:"]').count()===0 && !(await page.content()).includes('abcdef012345'));
  await page.click('nav [data-action=Room]');
  await page.click('[data-action="inspect:codex"]');
  await page.click('dialog summary');
  check('relocking removes private evidence', !(await page.innerText('dialog')).includes('owner-test'));
  await page.click('dialog .close');
  check('locked ticket removed from DOM', !(await page.content()).includes('Private test record'));
  await page.click('[data-action=Coms]');
  await page.click('[data-action=draft]');
  await page.fill('textarea','Virtual board test');
  await page.click('[data-action=review]');
  await page.click('#post');
  await page.waitForFunction(()=>document.querySelector('dialog').innerText.includes('Recorded on board'));
  check('crew-wide board receipt leaves delivery unknown', (await page.innerText('dialog')).includes('Delivery and ACK unknown') && gh.files.get('BOARD.md').text.includes('Virtual board test'));
  // A private controller writes a signed test result. The PWA has only the public key.
  const source = 'docker-cloud-test';
  const id = randomUUID();
  const delivery = cloudReturn({ source, ownerId: JSON.parse(owner).id, origin: env.ORIGIN, scope: 'a'.repeat(64) },
    { key: generateKeyPairSync('ed25519').privateKey, token: 'fake-controller', fetchImpl: gh.fetchImpl });
  await delivery.claim(id);
  await delivery.confirm({ source, task: 'worker-cloud-probe-v1', thread: 'crew-room',
    id, state: 'completed', cleanup: 'absent' }, true);
  env.WORKER_PILOT_MODE = 'cloud-receipt-v1';
  env.WORKER_RECEIPT_PUBLIC_KEY = delivery.publicKey;
  const writes = pilotWrites();
  await page.goto(env.ORIGIN);
  await page.click('[data-action=unlock]');
  await page.waitForSelector('[data-action=lock]');
  await page.click('nav [data-action=Workers]');
  check('receipt-only mode offers no owner run button', await page.locator('[data-action="pilot:run"]').count() === 0);
  await page.click('[data-action="pilot:cloud-status"]');
  const saved = page.locator('#owner-worker');
  await saved.getByText(/Probe completed/).waitFor({ timeout: 8000 });
  await page.click('nav [data-action=Room]');
  check('verified controller receipt reaches Room as a test without writes',
    (await saved.innerText()).includes('Offline controller test') && (await saved.innerText()).includes(id.slice(0, 8)) &&
    pilotWrites() === writes);
  await page.click('[data-action=lock]');
  check('lock clears controller receipt', await saved.count() === 0);
  env.WORKER_PILOT_MODE = 'signed-fixture-v1';
  delete env.WORKER_RECEIPT_PUBLIC_KEY;
  if (process.env.COMS_ARCHIVE_CHECKOUT) {
    const checkout = process.env.COMS_ARCHIVE_CHECKOUT;
    archived = await readdir(join(checkout, 'handoffs'));
    for (const file of ['BOARD.md', 'TICKETS.md']) {
      gh.files.set(file, { text: await readFile(join(checkout, file), 'utf8'), sha: 'local-checkout' });
    }
    await page.goto(env.ORIGIN);
    await page.locator('[data-action=unlock]').click();
    await page.waitForSelector('[data-action=lock]');
    await page.click('[data-action="inspect:astra"]');
    const href = await page.locator('dialog a').filter({ hasText: 'Open recorded handoff' }).getAttribute('href');
    const name = decodeURIComponent(new URL(href).pathname.split('/').at(-1));
    check('genuine Astra archive record reaches the Crew Room through the loopback API',
      archived.includes(name) && /_astra_/.test(name) &&
      (await page.innerText('dialog')).includes('Activity unknown'));
    if (process.env.COMS_ARCHIVE_SCREENSHOT)
      await page.screenshot({ path: process.env.COMS_ARCHIVE_SCREENSHOT });
  }
  await page.goto(env.ORIGIN+'/classic.html');
  await page.fill('#command-input','Test rejected assertion');
  await page.click('[data-command="check"]');
  // 3. Face ID fails (user not verified): nothing is sent.
  await cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
  const before = gh.calls.length;
  await page.click('#send-command'); // dialog is still open from step 2
  await page.waitForFunction(() => { const t = document.querySelector('#send-status').textContent; return t && !/Waiting/.test(t); }, null, { timeout: 20000 });
  check('Face ID fails -> nothing written', gh.calls.length === before, (await page.textContent('#send-status')).trim());

} finally {
  await browser.close();
  server.close();
}
const failed = results.filter((ok) => !ok).length;
console.log(`E2E: ${failed ? 'FAIL' : 'PASS'} (${results.length - failed}/${results.length})`);
process.exit(failed ? 1 : 0);
