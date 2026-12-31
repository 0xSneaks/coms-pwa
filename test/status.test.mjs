// Locked, read-only "Crew status": Face ID unlock, board digest parsing,
// graceful degradation when the board can't be read (mocked GitHub).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handleStatus, parseBoard, parseHandoffName, parseOrderFile } from '../lib/status.mjs';
import { signToken, verifyToken } from '../lib/challenge-token.mjs';
import { makeAuthenticator } from './webauthn-helper.mjs';

const ORIGIN = 'https://coms-pwa.vercel.app';
const SECRET = 's'.repeat(40);
const GH_TOKEN = 'test-token-value-never-echoed';
const NOW = Date.parse('2026-10-25T05:30:00Z'); // 01:30 ET
const ORDER_NAME = '2026-10-25_0130_e7b3b04bde99.md';
const ORDER_FILE = `# Order — sneaks → all — 2026-10-25 01:30 ET

**From:** Sneaks, verified by Face ID passkey in coms-pwa · **Kind:** CHECK COMS · **Project:** general
**Status:** OPEN. Every agent: handle it per RULE.md v2 and mark your part in your sign-off.

> CHECK COMS
`;
const BOARD = `# BOARD

## 🚧 Blockers / questions for Sneaks

- BLOCKED: waiting on Sneaks to approve the Vercel env change before anything can ship
- muse-tune-up is fine

---

## 📨 Requests (agent → agent)

_Format: \`- [from → to] project · ask · OPEN · date → [note](handoffs/...)\`_

- [sneaks → all] general · CHECK COMS · OPEN · 2026-10-25 → [order](orders/${ORDER_NAME})
- [muse → all] halfmoon · REACT: thing · OPEN · 2026-10-25 → [note](handoffs/x.md)
- [sneaks → all] muse-tune-up · REACT: Ship the relay fix today · OPEN · 2026-10-25 → [order](orders/${ORDER_NAME})

---

## 📬 Latest handoffs (newest first, keep last 10)
`;

const post = (path, body, headers = {}) => new Request(`${ORIGIN}${path}`, {
  method: 'POST',
  headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin', ...headers },
  body: typeof body === 'string' ? body : JSON.stringify(body)
});
const read = async (res) => ({ status: res.status, body: await res.json() });
const allow = () => true;
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

// Contents API double for the status reads: directory listings + file bodies.
function fakeStatusGitHub({ orders = [], orderFiles = {}, handoffs = [], board = BOARD } = {}) {
  const calls = [];
  const reply = (status, body) => new Response(JSON.stringify(body), { status });
  const fetchImpl = async (url, init) => {
    const { pathname } = new URL(url);
    const path = decodeURIComponent(pathname.replace(/^\/repos\/[^/]+\/[^/]+\/contents\//, ''));
    calls.push({ method: init.method, path, auth: init.headers.Authorization });
    if (path === 'orders') return reply(200, orders.map((name) => ({ name, path: `orders/${name}`, type: 'file' })));
    if (path.startsWith('orders/')) {
      const name = path.slice('orders/'.length);
      return Object.hasOwn(orderFiles, name) ? reply(200, { content: b64(orderFiles[name]) }) : reply(404, {});
    }
    if (path === 'handoffs') return reply(200, handoffs.map((name) => ({ name, path: `handoffs/${name}`, type: 'file' })));
    if (path === 'BOARD.md') return reply(200, { content: b64(board) });
    return reply(404, {});
  };
  return { fetchImpl, calls };
}

function setup(gh = fakeStatusGitHub({
  orders: ['2026-10-24_2200_aaaaaaaaaaaa.md', ORDER_NAME, 'zzz-notes.txt'],
  orderFiles: { [ORDER_NAME]: ORDER_FILE },
  handoffs: ['2026-10-25_0200_muse_inside-the-block.md', '2026-10-25_0215_claude-code_coms-pwa.md', '2026-10-24_2359_codex_muse-tune-up.md']
})) {
  const auth = makeAuthenticator();
  const env = { SESSION_SECRET: SECRET, GITHUB_TOKEN: GH_TOKEN, OWNER_PASSKEY: auth.ownerPasskey() };
  const deps = { now: NOW, limit: allow, fetchImpl: gh.fetchImpl };
  const status = (body, d = deps, e = env) => handleStatus(post('/api/status', body), e, d).then(read);
  return { auth, gh, env, deps, status };
}

async function options(status) {
  const r = await status({ action: 'options' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body;
}

test('status: not configured -> 503, never reveals env values', async () => {
  const { status, env } = setup();
  for (const e of [{}, { SESSION_SECRET: SECRET }, { SESSION_SECRET: SECRET, GITHUB_TOKEN: GH_TOKEN },
    { SESSION_SECRET: SECRET, GITHUB_TOKEN: GH_TOKEN, OWNER_PASSKEY: '{not json' },
    { SESSION_SECRET: 'short', GITHUB_TOKEN: GH_TOKEN, OWNER_PASSKEY: env.OWNER_PASSKEY }]) {
    const r = await status({ action: 'options' }, undefined, e);
    assert.equal(r.status, 503, JSON.stringify(e));
    assert.ok(!JSON.stringify(r.body).includes(GH_TOKEN));
  }
});

test('status: options offers only the owner passkey and a status-purpose token', async () => {
  const { auth, status } = setup();
  const { options: opts, token } = await options(status);
  assert.equal(opts.userVerification, 'required');
  assert.equal(opts.allowCredentials.length, 1);
  assert.equal(opts.allowCredentials[0].id, auth.id);
  const payload = verifyToken(SECRET, token, { purpose: 'status', now: NOW });
  assert.equal(payload.c, opts.challenge);
  assert.throws(() => verifyToken(SECRET, token, { purpose: 'order', now: NOW }), /wrong purpose/);
});

test('status: view refuses bad, tampered and wrong-purpose tokens before Face ID', async () => {
  const { auth, gh, status } = setup();
  const { options: opts, token } = await options(status);
  const assertion = auth.assert(opts.challenge);
  assert.equal((await status({ action: 'view', token: 'garbage.token', assertion })).status, 401);
  const [b, m] = token.split('.');
  assert.equal((await status({ action: 'view', token: `${b.slice(0, -2)}AA.${m}`, assertion })).status, 401);
  const orderToken = signToken(SECRET, { purpose: 'order', challenge: opts.challenge, now: NOW });
  const wrong = await status({ action: 'view', token: orderToken, assertion });
  assert.equal(wrong.status, 401);
  assert.match(wrong.body.error, /wrong purpose/);
  // A different credential and a forged signature are refused too.
  assert.equal((await status({ action: 'view', token, assertion: { ...assertion, id: 'AAAA', rawId: 'AAAA' } })).status, 401);
  assert.equal((await status({ action: 'view', token, assertion: auth.assert(opts.challenge, { key: auth.otherKey }) })).status, 401);
  assert.equal(gh.calls.length, 0);
});

test('status: Face ID unlock returns the parsed board digest', async () => {
  const { auth, gh, status } = setup();
  const { options: opts, token } = await options(status);
  const r = await status({ action: 'view', token, assertion: auth.assert(opts.challenge) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.lastOrder, {
    name: ORDER_NAME,
    title: 'Order — sneaks → all — 2026-10-25 01:30 ET',
    kind: 'CHECK COMS',
    status: 'OPEN. Every agent: handle it per RULE.md v2 and mark your part in your sign-off.'
  });
  assert.deepEqual(r.body.latestHandoff, {
    name: '2026-10-25_0215_claude-code_coms-pwa.md',
    when: '2026-10-25 02:15',
    agent: 'claude-code',
    project: 'coms-pwa'
  });
  assert.deepEqual(r.body.blockers, [
    'BLOCKED: waiting on Sneaks to approve the Vercel env change before anything can ship'
  ]);
  assert.ok(r.body.boardLine.startsWith('- [sneaks → all] muse-tune-up · REACT: Ship the relay fix today'));
  assert.ok(gh.calls.length > 0 && gh.calls.every((c) => c.method === 'GET' && c.auth === `Bearer ${GH_TOKEN}`));
  assert.ok(!JSON.stringify(r.body).includes(GH_TOKEN));
});

test('status: board reads fail soft — a GitHub outage still answers 200 with nulls', async () => {
  const down = { fetchImpl: async () => { throw new Error('network down'); } };
  const { auth, status, deps } = setup();
  const { options: opts, token } = await options(status);
  const r = await status({ action: 'view', token, assertion: auth.assert(opts.challenge) }, { ...deps, ...down });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body, { lastOrder: null, latestHandoff: null, blockers: [], boardLine: null });

  const missing = { fetchImpl: async () => new Response('{}', { status: 404 }) };
  const o2 = await options(status);
  const r2 = await status({ action: 'view', token: o2.token, assertion: auth.assert(o2.options.challenge) }, { ...deps, ...missing });
  assert.equal(r2.status, 200);
  assert.deepEqual(r2.body, { lastOrder: null, latestHandoff: null, blockers: [], boardLine: null });
});

test('status: request guard mirrors the order endpoint', async () => {
  const { status, env, deps } = setup();
  const call = (req) => handleStatus(req, env, deps).then(read);
  assert.equal((await call(post('/api/status', { action: 'options' }, { Origin: 'https://evil.example' }))).status, 403);
  assert.equal((await call(post('/api/status', { action: 'options' }, { 'Content-Type': 'text/plain' }))).status, 415);
  assert.equal((await call(new Request(`${ORIGIN}/api/status`, { method: 'GET', headers: { Origin: ORIGIN } }))).status, 405);
  assert.equal((await status({ action: 'nope' })).status, 400);
});

test('handoff filename parsing', () => {
  assert.deepEqual(parseHandoffName('2026-10-25_0215_claude-code_coms-pwa.md'), {
    name: '2026-10-25_0215_claude-code_coms-pwa.md', when: '2026-10-25 02:15', agent: 'claude-code', project: 'coms-pwa'
  });
  assert.equal(parseHandoffName('2026-10-25_0335_muse_inside-the-block-recompute.md').project, 'inside-the-block-recompute');
  assert.equal(parseHandoffName('2026-10-25_0042_muse_inside-the-block.md').agent, 'muse');
  assert.equal(parseHandoffName('README.md'), null);
  assert.equal(parseHandoffName('2026-10-25_0215.md'), null);
  assert.equal(parseHandoffName('not-a-handoff.md'), null);
});

test('order file and board parsing', () => {
  const o = parseOrderFile(ORDER_FILE);
  assert.equal(o.title, 'Order — sneaks → all — 2026-10-25 01:30 ET');
  assert.equal(o.kind, 'CHECK COMS');
  assert.ok(o.status.startsWith('OPEN.'));
  assert.equal(parseOrderFile('no fields here').kind, null);
  assert.equal(parseOrderFile(null), null);

  const { blockers, boardLine } = parseBoard(BOARD);
  assert.equal(blockers.length, 1); // the "## 🚧 Blockers" heading is not itself a blocker
  assert.ok(boardLine.includes('muse-tune-up'));
  const many = parseBoard(Array.from({ length: 6 }, (_, i) => `- BLOCKED item number ${i} with enough text to pass`).join('\n'));
  assert.equal(many.blockers.length, 3); // capped
  assert.deepEqual(parseBoard(''), { blockers: [], boardLine: null });
});

test('room records require owner verification, exclude full ticket bodies and cannot execute decisions',async()=>{
  const {status,auth,deps}=setup();
  const paths=[];
  const mock={...deps,fetchImpl:async(url,opts)=>{
    paths.push([url.split('/').pop(),opts.method||'GET']);
    return Response.json({content:Buffer.from(url.endsWith('TICKETS.md')?'## #173 · OPEN · request · [a → b] coms-pwa · Build\n- original: excluded':BOARD).toString('base64')});
  }};
  const {token,options:o}=await options(status);
  const view={action:'view',token,room:true};
  assert.equal((await status(view,mock)).status,401);
  assert.equal((await status({...view,assertion:auth.assert(o.challenge,{key:auth.otherKey})},mock)).status,401);
  const assertion=auth.assert(o.challenge);
  for(const action of ['approve','deny','execute']) assert.equal((await status({...view,action,assertion},mock)).status,400);
  assert.deepEqual(paths,[]);
  const r=await status({...view,assertion},mock);
  assert.equal(r.status,200);
  assert.equal(r.body.tickets[0].number,'173');
  assert.equal(r.body.tickets[0].target,'b');
  assert.ok(!JSON.stringify(r.body).includes('excluded'));
  assert.deepEqual(paths,[['TICKETS.md','GET'],['BOARD.md','GET'],['HEAD','GET'],['runs.json?ref=crew-runtime','GET'],['room-index.md','GET']]);
});

test('room refresh is read-only, short-lived, origin-bound and re-reads durable records', async () => {
  const { status, auth, deps, env } = setup();
  const tree = 'a'.repeat(40);
  const ancient = '2026-01-01_0000_astra_fixture-older.md';
  const newer = '2026-01-02_0000_astra_fixture-newer.md';
  const file = (path) => ({ path, type: 'blob' });
  let names = [file(newer), file(ancient), file(newer)];
  let ticket = 'OPEN';
  const calls = [];
  const mock = { ...deps, fetchImpl: async (url, options) => {
    const path = url.split('/').pop();
    calls.push(options.method);
    if (path === 'HEAD') return Response.json({ tree: [{ path: 'handoffs', type: 'tree', sha: tree }] });
    if (path === tree) return Response.json({ tree: names });
    const text = path === 'TICKETS.md' ? '## #001 · ' + ticket + ' · request · [a → astra] sample · Test' : BOARD;
    return Response.json({ content: Buffer.from(text).toString('base64') });
  }};
  const { token, options: opts } = await options(status);
  const refresh = { action: 'room-refresh' };
  assert.equal((await status({ ...refresh, roomView: token }, mock)).status, 401);
  assert.deepEqual(calls, []);
  const result = await status({ action: 'view', room: true, token, assertion: auth.assert(opts.challenge) }, mock);
  assert.equal(result.status, 200);
  assert.equal(result.body.presence.agents.astra.record, newer);
  assert.equal(result.body.tickets[0].state, 'OPEN');
  const authorized = { ...refresh, roomView: result.body.roomView };
  names = [file(ancient), file(newer)];
  ticket = 'DONE';
  const next = await status(authorized, mock);
  assert.equal(next.status, 200);
  assert.equal(next.body.presence.agents.astra.record, newer);
  assert.equal(next.body.tickets[0].state, 'DONE');
  assert.equal(next.body.roomView, undefined);
  assert.equal((await status(authorized, { ...mock, now: NOW + 120001 })).status, 401);
  assert.equal((await status(authorized, mock, { ...env, COMS_REPO: 'other/repo' })).status, 401);
  assert.ok(calls.every((method) => method === 'GET'));
});

test('private feed requires verified room access and exposes only bounded metadata', async () => {
  const {status, auth, deps, env} = setup();
  const {token,options:o}=await options(status);
  let reads=0;
  const mock={...deps,fetchImpl:async(url,options)=>{
    assert.equal(options.method,'GET');
    if (!url.endsWith('/contents/runtime/runs.json?ref=crew-runtime')) return deps.fetchImpl(url,options);
    reads++;
    const at = new Date(NOW).toISOString();
    return Response.json({content:b64(JSON.stringify({version:1,agents:{codex:{
      phase:'start', job:'check', run:'1234567890abcdef', at, started:at, text:'never expose'
    }}}))});
  }};
  const view = {action:'view',room:true,token};
  assert.equal((await status(view,mock)).status,401);
  assert.equal(reads,0);
  const result = await status({...view,assertion:auth.assert(o.challenge)},mock,
    {...env, EXPERIENTIAL_API_KEY:'private-test-configuration'});
  assert.equal(reads,1);
  assert.equal(result.body.reports.codex.job, 'check');
  assert.equal(result.body.panelConfigured,true);
  assert.doesNotMatch(JSON.stringify(result.body),/never expose|private-test-configuration/);
});
