// End-to-end check of the real browser code (public/send.js, app.js,
// setup.js) against the real handlers, in Chromium with a virtual
// platform authenticator (user verification on = "Face ID passed").
// GitHub is faked in-process; nothing leaves the machine.
//
//   node test/e2e-send.mjs        (needs the `playwright` package + Chromium)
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
const env = { SESSION_SECRET: 'e'.repeat(40), SETUP_CODE: 'setup-e2e-code', GITHUB_TOKEN: 'fake', RP_ID: 'localhost' };
const results = [];
const tree = 'a'.repeat(40);
let archived = ['2026-01-02_1234_astra_test-only.md'];
let roomDown = false;
let runReport = null;
let presenceReads = 0;
let roomRefreshes = 0;
const roomFetch = (url, init) => {
  if (url.endsWith('/runtime/runs.json?ref=crew-runtime') && !roomDown) {
    const raw = JSON.stringify({version:1,agents:runReport ? {codex:runReport} : {}});
    return Response.json({content:Buffer.from(raw).toString('base64')});
  }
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
    const request = new Request(url, { method: req.method, headers: req.headers, body: req.method === 'POST' ? Buffer.concat(chunks) : undefined });
    const routes = { '/api/status': handleStatus, '/api/order': handleOrder,
      '/api/presence': handlePresence, '/api/passkey/register': handleRegister };
    if (url.pathname === '/api/presence') presenceReads++;
    if (url.pathname === '/api/status' && JSON.parse(Buffer.concat(chunks).toString()).action === 'room-refresh')
      roomRefreshes++;
    const handler = routes[url.pathname];
    const out = await handler(request, env, {
      fetch: handler === handleStatus ? roomFetch : gh.fetchImpl,
      panelFetch: async () => Response.json({ choices: [{ message: { content: 'Local panel answer [CONSENSUS]' } }] }),
      limit: () => true, limitChallenge: () => true, limitSend: () => true
    });
    res.writeHead(out.status, Object.fromEntries(out.headers)); for await (const chunk of out.body) res.write(chunk); res.end();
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
  await page.goto(env.ORIGIN);
  await page.click('[data-action=unlock]');
  await page.waitForSelector('#chat textarea');
  check('first launch opens chat immediately after passkey', await page.locator('#chat').isVisible());
  await page.fill('#chat textarea', 'unsent iPhone draft');
  const boardBefore = gh.files.get('BOARD.md').text;
  gh.files.get('BOARD.md').text = boardBefore.replace('---','- [muse → all] general · CHAT abcdef012345 2026-12-31T21:21:21Z · test inbound reply\n---');
  await page.clock.fastForward(10001);
  await page.waitForFunction(()=>document.querySelector('#turns').innerText.includes('test inbound reply'));
  check('incoming board reply preserves draft',await page.inputValue('#chat textarea')==='unsent iPhone draft');
  gh.files.get('BOARD.md').text = boardBefore;
  await page.click('dialog .close');
  await page.click('[data-action=lock]');
  await page.click('[data-action=Missions]');
  gh.files.set('TICKETS.md',{text:'## #007 · OPEN · blocker · [a → codex] owner-test · Private test record',sha:'fixture'});
  gh.files.get('BOARD.md').text=gh.files.get('BOARD.md').text.replace('---','- [sneaks → all] general · ROLL CALL · OPEN · 2026-10-25 → [order](orders/2026-10-25_0100_abcdef012345.md) · codex ✓ check 01:15 ET\n---');
  check('no private data before unlock', !/private signal|Private test record/.test(await page.content()));
  await page.click('[data-action=unlock]');
  await page.waitForSelector('[data-action=lock]');
  check('owner ticket readable after verification', (await page.innerText('#list')).includes('Private test record'));
  await page.click('nav [data-action=Room]');
  await page.click('[data-action="inspect:codex"]');
  await page.click('dialog summary');
  check('owner sees board evidence in inspector', (await page.innerText('dialog')).includes('owner-test'));
  await page.click('dialog .related');
  check('inspector opens private ticket', (await page.innerText('dialog')).includes('Private test record'));
  await page.click('dialog .close');
  await page.click('nav [data-action=Coms]');
  await page.waitForSelector('#chat');
  await page.click('dialog .close');
  await page.selectOption('#project-filter','owner-test');
  check('unlocked project thread shows private handoff', (await page.innerText('#list')).includes('private signal'));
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
    /Last handoff.*stale record.*test-only.*Board handoff archive/s.test(await astra.innerText()));
  check('matching owner handoff shows its summary on the card',
    (await page.locator('[data-action="inspect:codex"]').innerText()).includes('private signal'));
  check('initial owner snapshot records last successful sync',
    (await page.innerText('#notice')).includes('Last successful sync'));
  gh.files.set('TICKETS.md', {
    text: '## #007 · DONE · request · [a → codex] owner-test · Private test record', sha: 'completed'
  });
  const refresh = page.getByRole('button', { name: 'Refresh Crew Room' });
  const roomRead = () => page.waitForResponse((response) =>
    response.url().endsWith('/api/status') && response.request().postDataJSON().action === 'room-refresh');
  gh.files.get('BOARD.md').text += '\n- **#007** [OPEN] · Test\n';
  const codex = page.locator('[data-action="inspect:codex"]');
  const update = async () => {
    const read = roomRead();
    await refresh.click();
    await read;
    await page.waitForFunction(() => !document.querySelector('#notice').textContent.includes('Synchronizing'));
  };
  const at = new Date(Date.now()-1000).toISOString();
  runReport = {run:'abcde12345678901',job:'test',phase:'start',at,started:at};
  await update();
  check('owner sees a task start with provenance', /Running · test.*Self-report/s.test(await codex.innerText()));
  await codex.click();
  check('inspector distinguishes run and handoff', /self-report/.test(await page.innerText('dialog')) &&
    (await page.innerText('dialog')).includes('owner-test'));
  await page.click('dialog .close');
  runReport=null;
  await update();
  runReport={run:'b123456789012345',job:'test',phase:'heartbeat',
    started:new Date(Date.now()-97000).toISOString(),at:new Date(Date.now()-91000).toISOString()};
  await update();
  check('missing heartbeat clears executing state', (await codex.innerText()).includes('Run signal lost'));
  runReport.phase='completed';
  runReport.at=at;
  await update();
  check('reported exit ends the active state', (await codex.innerText()).includes('Last test completed'));
  runReport.phase='heartbeat';
  await update();
  check('late heartbeat cannot revive a finished run', (await codex.innerText()).includes('Last test completed'));
  await page.click('nav [data-action=Coms]');
  await page.waitForSelector('#chat');
  await page.click('dialog .close');
  check('private activity is visible in Coms', (await page.innerText('#list')).includes('Self-report · test · completed'));
  await page.click('nav [data-action=Room]');
  runReport=null;
  await update();
  check('no run falls back to board evidence', !(await codex.innerText()).includes('Self-report'));
  const auditRead = roomRead();
  await page.click('[data-action=audit]');
  await page.click('[data-action=confirm-audit]');
  const auditRoom = await (await auditRead).json();
  check('passkey ticket check exits and refreshes automatically', auditRoom.results[0]?.cleanup === 'exited');
  await page.click('dialog .close');
  await page.click('[data-action^="result:worker-receipts/"]');
  check('signed report opens in Room', (await page.innerText('dialog')).includes('#007 · board OPEN / registry DONE'));
  await page.click('dialog .close');
  env.EXPERIENTIAL_API_KEY = 'local-fixture-only';
  await page.click('nav [data-action=Coms]');
  await page.waitForSelector('#chat');
  await page.click('dialog .close');
  await page.click('[data-action=draft]');
  await page.fill('textarea', 'Discussion mode: local test');
  await page.click('[data-action=review]');
  const panelRead = roomRead();
  await page.click('#post');
  const panelRoom = await (await panelRead).json();
  check('brokered panel exits before automatic Room delivery', panelRoom.results[0]?.cleanup === 'exited' &&
    panelRoom.results[0].replies.length === 3 && !!panelRoom.results[0].synthesis);
  await page.click('dialog .close');
  await page.click('nav [data-action=Room]');
  gh.files.get('BOARD.md').text = gh.files.get('BOARD.md').text.split('\n').filter(l => !l.includes('[room result]')).join('\n');
  const archiveRead = roomRead();
  await refresh.click();
  check('both receipts survive board archival', (await (await archiveRead).json()).results.length === 2);
  await page.click('[data-action="inspect:deepseek"]');
  check('verified reply linked from its agent', (await page.innerText('dialog')).includes('Signed panel reply'));
  await page.click('dialog .close');
  await page.click('[data-action^="result:orders/"]');
  check('authenticated discussion reopens in Room', (await page.innerText('dialog')).includes('Local panel answer'));
  await page.click('dialog .close');
  await page.click('[data-action=chat]');
  await page.click('button:text-is("Agents")');
  await page.click('[data-mention=astra]');
  check('mention stays in group', (await page.inputValue('#chat textarea')).startsWith('@astra'));
  await page.fill('#chat textarea','Crew follow-up 🔑');
  const synced = roomRead();
  await page.click('#compose button');
  await synced;
  await page.waitForFunction(()=>document.querySelector('#turns').innerText.includes('Crew follow-up'));
  check('chat order appears once', (await page.locator('#turns .mine').count()) === 2);
  check('chat mobile bounds',await page.evaluate(()=>{let r=document.querySelector('#compose button').getBoundingClientRect();return r.right<=innerWidth && r.bottom<=innerHeight}));
  await page.click('button:text-is("Feed")');
  check('feed visible',await page.locator('#activity').isVisible());
  await page.click('dialog .close');
  delete env.EXPERIENTIAL_API_KEY;
  const et = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York',
    dateStyle: 'short', timeStyle: 'short' }).format(new Date(Date.now() - 60000));
  gh.files.get('BOARD.md').text += '\n## Active claims\n- [astra] release · #174 checking <cards> · started ' + et + ' ET\n';
  let received = roomRead();
  await refresh.click();
  check('header refresh re-reads the authoritative snapshot', (await received).ok());
  await page.click('nav [data-action=Missions]');
  check('completed ticket updates Missions after refresh', (await page.innerText('#list')).includes('Completed'));
  await page.click('nav [data-action=Room]');

  check('owner refresh shows newer claim above old handoff as text',
    /Task claimed.*#174 checking <cards>.*Board claim/s.test(await astra.innerText()) &&
    await astra.locator('cards').count() === 0);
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
    /Task claimed.*stale record/s.test(await astra.innerText()));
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
  check('backgrounding clears private evidence', !/checking|Board claim|Board handoff archive/.test(await astra.innerText()));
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
  await page.waitForSelector('#chat');
  await page.click('dialog .close');
  await page.click('[data-action=lock]');
  check('lock clears feed, filters and tickets', !/private signal|Private test record|owner-test/.test(await page.content()));
  check('lock clears Crew results', !/Local panel answer|Discussion mode: local test|status mismatches/.test(await page.content()));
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
  if (process.env.COMS_ARCHIVE_CHECKOUT) {
    const checkout = process.env.COMS_ARCHIVE_CHECKOUT;
    archived = await readdir(join(checkout, 'handoffs'));
    for (const file of ['BOARD.md', 'TICKETS.md']) {
      gh.files.set(file, { text: await readFile(join(checkout, file), 'utf8'), sha: 'local-checkout' });
    }
    await page.goto(env.ORIGIN + '/#Room');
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
    await page.click('dialog .close');
    const archiveAudit = roomRead();
    await page.click('[data-action=audit]');
    await page.click('[data-action=confirm-audit]');
    const report = (await (await archiveAudit).json()).results[0];
    check('checkout status comparison returns to Room after worker exit',
      report.kind === 'audit' && report.cleanup === 'exited' && report.sources?.board === 'local-checkout',
      report.replies[0].content.split('\n')[0]);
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
