import test from 'node:test';
import assert from 'node:assert/strict';
import { handleWorkerPilot } from '../lib/worker-pilot.mjs';
import { config } from '../lib/handlers.mjs';
import { workerLedger } from '../lib/worker-ledger.mjs';
import { ownerWorker } from '../public/worker-pilot.js';
import { fakeGitHub, makeAuthenticator } from './webauthn-helper.mjs';

const endpoint = 'https://coms-pwa.vercel.app/api/worker-pilot';
const file = 'worker-receipts/crew-receipt-v1.json';
const now = 1800000000000;
function setup() {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board: 'untouched' });
  const env = {
    OWNER_PASSKEY: auth.ownerPasskey(), SESSION_SECRET: 'x'.repeat(40), GITHUB_TOKEN: 'test-only',
    WORKER_PILOT_MODE: 'signed-fixture-v1', VERCEL_ENV: 'development',
  };
  async function call(body, { headers, overrides, time, fetch } = {}) {
    const request = new Request(endpoint, {
      method: 'POST', headers: { origin: new URL(endpoint).origin, 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });
    return handleWorkerPilot(request, { ...env, ...overrides }, {
      fetch: fetch ?? gh.fetchImpl, limit: () => true, now: time ?? now,
    });
  }
  async function grant(intent = 'run', flags = {}) {
    const options = await call({ action: 'options', intent });
    const { options: challenge, token } = await options.json();
    assert.equal(challenge.userVerification, 'required');
    return { action: 'verify', intent, token, assertion: auth.assert(challenge.challenge, flags) };
  }
  return { auth, gh, env, call, grant };
}

test('off by default and never enabled on a hosted preview', async () => {
  const { call, gh } = setup();
  for (const overrides of [
    { WORKER_PILOT_MODE: undefined }, { WORKER_PILOT_MODE: 'live' },
    { VERCEL_ENV: 'preview' }, { VERCEL_ENV: undefined }, { COMS_REPO: 'other/repo' },
  ]) assert.equal((await call({ action: 'options', intent: 'run' }, { overrides })).status, 404);
  assert.equal(gh.calls.length, 0);
});

test('run is tied to one action and owner, with no task, amount or provider override', async () => {
  const { call, grant, gh } = setup();
  const approval = await grant();
  const read = await grant('status');
  for (const body of [
    { ...read, intent: 'run' }, { ...approval, intent: 'status' },
    { ...approval, assertion: read.assertion }, { ...approval, token: 'bad' },
    await grant('run', { flags: 1 }), await grant('run', { clientOrigin: 'https://wrong.invalid' }),
  ]) assert.equal((await call(body)).status, 401);
  for (const extra of [{ cmd: '/bin/true' }, { amount: 1 }, { provider: 'live' }, { job: {} }])
    assert.equal((await call({ ...approval, ...extra })).status, 400);
  assert.equal((await call(approval, { headers: { origin: 'https://wrong.invalid' } })).status, 403);
  assert.equal((await call(approval, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await call(approval, { time: now + 120001 })).status, 401);
  assert.equal((await call(approval, { overrides: { SESSION_SECRET: 'z'.repeat(40) } })).status, 401);
  assert.equal(gh.calls.length, 0);
});

test('read-only approval never writes, saved receipt survives a fresh request and replay', async () => {
  const { call, grant, gh, env } = setup();
  assert.equal((await (await call(await grant('status'))).json()).state, 'empty');
  assert.ok(gh.calls.every(c => c.method === 'GET'));
  const approval = await grant();
  const response = await call(approval);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const receipt = await response.json();
  assert.equal(receipt.state, 'completed');
  assert.deepEqual(await (await call(await grant('status'))).json(), receipt);
  assert.deepEqual(await (await call(approval)).json(), receipt);
  assert.deepEqual(await (await call(await grant())).json(), receipt);
  assert.deepEqual(gh.calls.filter(c => c.method === 'PUT').map(c => c.path), [file, file]);
  assert.equal(gh.files.get('BOARD.md').text, 'untouched');
  const saved = gh.files.get(file).text;
  for (const value of [env.SESSION_SECRET, env.GITHUB_TOKEN, approval.token, approval.assertion.id])
    assert.ok(!saved.includes(value));
  assert.ok(!('mac' in receipt));
});

test('two independent handlers sharing the same store execute once', async () => {
  const { env, gh } = setup();
  const create = () => workerLedger(config(env), gh.fetchImpl);
  let count = 0;
  const exec = async job => {
    count++;
    return { ...job, state: 'completed', source: 'docker-sdk-fixture', cleanup: 'deleted' };
  };
  const results = await Promise.all([create().run('a'.repeat(12), exec), create().run('b'.repeat(12), exec)]);
  assert.equal(count, 1);
  assert.ok(results.some(r => r.state === 'completed'));
  assert.equal((await create().status()).state, 'completed');
});

test('lost claim response, interrupted run or deleted cleanup proof never starts twice', async () => {
  for (const failure of ['claim', 'execution', 'cleanup', 'final-write']) {
    const { env, gh } = setup();
    const fetchImpl = async (url, req) => {
      const final = req.method === 'PUT' && JSON.parse(req.body).sha;
      if (failure === 'final-write' && final) throw Error('failed commit');
      const res = await gh.fetchImpl(url, req);
      if (failure === 'claim' && req.method === 'PUT' && !final) throw Error('lost reply');
      return res;
    };
    let count = 0;
    const exec = async job => {
      count++;
      if (failure === 'execution') throw Error('unknown');
      return { ...job, state: 'completed', source: 'docker-sdk-fixture',
        cleanup: failure === 'cleanup' ? 'unconfirmed' : 'deleted' };
    };
    const run = workerLedger(config(env), fetchImpl).run('a'.repeat(12), exec);
    if (failure === 'final-write') await assert.rejects(run);
    else await run;
    const retry = await workerLedger(config(env), gh.fetchImpl).run('b'.repeat(12), exec);
    assert.equal(retry.state, ['execution', 'cleanup'].includes(failure) ? 'reconcile' : 'claimed');
    assert.equal(count, failure === 'claim' ? 0 : 1);
  }
});

test('lost final write response recovers by reading back, changed records fail closed', async () => {
  const { env, gh, grant, call } = setup();
  const response = await call(await grant(), { fetch: async (url, req) => {
    const res = await gh.fetchImpl(url, req);
    if (req.method === 'PUT' && JSON.parse(req.body).sha) throw Error('lost final reply');
    return res;
  } });
  assert.equal((await response.json()).state, 'completed');
  const row = gh.files.get(file);
  row.text = row.text.replace('completed', 'failed');
  const result = await call(await grant());
  assert.equal(result.status, 503);
  assert.ok(!(await result.text()).includes(env.GITHUB_TOKEN));
  assert.equal(gh.calls.filter(c => c.method === 'PUT').length, 2);
});

test('lock invalidates late delivery and discards the private receipt', async () => {
  let resolve;
  const verify = () => new Promise(done => { resolve = done; });
  const pilot = ownerWorker({ btn: () => '', redraw() {}, verify });
  const request = pilot.act('run');
  pilot.reset();
  resolve({ task: 'crew-receipt-v1', thread: 'crew-room', source: 'docker-sdk-fixture',
    state: 'completed', id: 'a'.repeat(12) });
  await request;
  assert.equal(pilot.view('Room'), '');
});

test('rotated owner and altered ledger metadata cannot unlock another run', async () => {
  const { gh, call, grant, env } = setup();
  const approval = await grant();
  assert.equal((await call(approval, { overrides: { OWNER_PASSKEY: makeAuthenticator().ownerPasskey() } })).status, 401);
  assert.equal(gh.calls.length, 0);
  const current = workerLedger(config(env), gh.fetchImpl);
  await current.run('a'.repeat(12), async () => null);
  const changedOwner = config({ ...env, OWNER_PASSKEY: makeAuthenticator().ownerPasskey() });
  await assert.rejects(workerLedger(changedOwner, gh.fetchImpl).status(), /Unverified/);
  const saved = gh.files.get(file);
  saved.text = JSON.stringify({ ...JSON.parse(saved.text), extra: 'unexpected' });
  await assert.rejects(current.status(), /Unverified/);
  assert.equal(gh.calls.filter(c => c.method === 'PUT').length, 2);
});

test('cloud reader is isolated from simulation, execution, preview and other repositories', async () => {
  const { call, gh, grant, auth } = setup();
  const overrides = { WORKER_PILOT_MODE: 'cloud-receipt-v1', WORKER_RECEIPT_PUBLIC_KEY: 'test-key' };
  const options = { action: 'options', intent: 'cloud-status' };
  for (const extra of [{ VERCEL_ENV: 'preview' }, { VERCEL_ENV: undefined },
    { WORKER_RECEIPT_PUBLIC_KEY: '' }, { COMS_REPO: 'other/repo' }])
    assert.equal((await call(options, { overrides: { ...overrides, ...extra } })).status, 404);
  assert.equal((await call(options)).status, 400);
  for (const intent of ['run', 'status'])
    assert.equal((await call({ ...options, intent }, { overrides })).status, 400);
  const fixture = await grant('status');
  assert.equal((await call({ ...fixture, intent: options.intent }, { overrides })).status, 401);
  const res = await (await call(options, { overrides })).json();
  const proof = { action: 'verify', intent: options.intent, token: res.token, assertion: auth.assert(res.options.challenge) };
  for (const extra of [{ VERCEL_ENV: 'production' }, { WORKER_RECEIPT_PUBLIC_KEY: 'changed' }])
    assert.equal((await call(proof, { overrides: { ...overrides, ...extra } })).status, 401);
  assert.equal((await call({ ...proof, assertion: auth.assert(res.options.challenge, { flags: 1 }) }, { overrides })).status, 401);
  assert.equal((await call({ ...proof, intent: 'run' })).status, 401);
  assert.equal((await call({ ...proof, path: 'other' }, { overrides })).status, 400);
  assert.equal(gh.calls.length, 0);
});

test('Room rejects the wrong source, pending cleanup and stale responses after lock', async () => {
  const data = { thread: 'crew-room', task: 'worker-cloud-probe-v1', source: 'docker-cloud-test',
    id: '00000000-0000-4000-8000-000000000000', state: 'completed', cleanup: 'absent' };
  const cloud = 'docker-cloud';
  let verify = async () => data;
  const view = ownerWorker({ btn: action => action, redraw() {}, verify: (...args) => verify(...args) });
  assert.doesNotMatch(view.view('Workers', cloud), /pilot:run/);
  await view.act('cloud-status', cloud);
  assert.match(view.view('Room', cloud), /unverified/);
  verify = async () => ({ ...data, source: cloud, cleanup: 'pending' });
  await view.act('cloud-status', cloud);
  assert.match(view.view('Room', cloud), /unverified/);
  let finish;
  verify = () => new Promise(resolve => { finish = resolve; });
  const request = view.act('cloud-status', cloud);
  view.reset();
  finish({ ...data, source: cloud });
  await request;
  assert.equal(view.view('Room', cloud), '');
});
