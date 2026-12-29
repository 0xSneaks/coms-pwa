import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { generateKeyPairSync } from 'node:crypto';
import { fakeGitHub, makeAuthenticator } from '../../test/webauthn-helper.mjs';
import { handleWorkerPilot } from '../../lib/worker-pilot.mjs';
import { cloudPilot } from './cloud-pilot.mjs';

const enabled = { account: 'team-a', policyId: 'deny-all', policyRevision: 'p1' };
const file = 'worker-receipts/worker-cloud-probe-v1-test.json';
const complete = async plan => ({
  account: plan.account, job: plan.id, maxAdditionalChargeCents: 0, enforcedUntilDeletion: true,
});

function setup(t, opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'worker-cloud-'));
  const databases = [];
  t.after(() => {
    for (const db of databases) if (db.isOpen) db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board: 'unchanged' });
  const { privateKey: key, publicKey } = generateKeyPairSync('ed25519');
  const receipts = { key, token: 'controller-only', fetchImpl: async (url, req) => {
    assert.equal(req.redirect, 'error');
    assert.equal(url, 'https://api.github.com/repos/0xSneaks/ai-coms/contents/' + file);
    const save = req.method === 'PUT';
    const replace = save && JSON.parse(req.body).sha;
    if (replace && opts.noPublish) throw Error('write unavailable');
    const response = await gh.fetchImpl(url, req);
    if (save && (replace ? opts.lostPublish : opts.lostClaim)) throw Error('lost response');
    if (!save && opts.noRead) throw Error('lost read');
    return response;
  } };
  const owner = JSON.parse(auth.ownerPasskey());
  owner.publicKey = new Uint8Array(Buffer.from(owner.publicKey, 'base64url'));
  const calls = [];
  let metadata, tokens = 0;
  const transport = async req => {
    const { pathname, origin } = new URL(req.url);
    const route = req.method + ' ' + pathname;
    const body = req.body ? await req.json() : null;
    calls.push({ route, origin, body, match: req.headers.get('if-match') });
    const json = Response.json;
    switch (route) {
      case 'GET /v0/features':
        return json({ actions: Object.fromEntries(['policy.get', 'operation.get', 'sandbox.create', 'sandbox.get', 'networkpolicy.get',
          'process.start', 'process.get', 'sandbox.delete'].filter(a => a !== opts.omit).map(action =>
          [action, { served: true, inputs: ['policy_ids', 'on_timeout'] }])) });
      case 'GET /v0/policies/deny-all':
        return json({ id: 'deny-all', etag: 'p1', enabled: true, managed_by: 'owner', approval: 'none',
          applies_to: 'attached_sandboxes', rules: [{ decision: 'deny', actions: ['connect_tcp', 'connect_udp'] }],
          ...opts.revision });
      case 'POST /v0/sandboxes':
        metadata = { id: 'box-1', display_name: body.display_name, status: 'running',
          labels: body.labels, on_timeout: body.on_timeout, etag: 'revision1' };
        if (opts.lost) throw Error('lost response');
        if (opts.asyncCreate) return json({ id: 'box-1' }, { status: 202,
          headers: opts.asyncCreate === 'missing' ? {} : { location: '/v0/operations/create-box' } });
        return json({ id: 'box-1' }, { status: 201 });
      case 'GET /v0/operations/create-box':
        return json({ id: 'create-box', status: opts.asyncCreate, kind: 'sandbox-create',
          resource: { id: 'box-1', type: 'sandbox' } });
      case 'GET /v0/sandboxes/box-1':
        if (!metadata) return json({ error: { code: 'not_found', message: 'absent' } }, { status: 404 });
        return json({ ...metadata, ...opts.info });
      case 'GET /v0/sandboxes/box-1/network-policy':
        return json({ effective: { mode: 'deny_all', allow_networks: [], deny_networks: [], ...opts.policy } });
      case 'POST /v0/sandboxes/box-1/processes':
        opts.cancel?.abort();
        return json({ id: 'proc-1', status: 'running' }, { status: 201 });
      case 'GET /v0/sandboxes/box-1/processes/proc-1':
        return json({ id: 'proc-1', status: 'exited', exit_code: opts.exit ?? 0 });
      case 'DELETE /v0/sandboxes/box-1':
        if (opts.failDelete) throw Error('cleanup failed');
        if (!opts.stillPresent) metadata = null;
        return new Response(null, { status: 204 });
      default: throw Error('Unexpected request');
    }
  };
  function open(overrides = {}, fileName = 'worker.sqlite') {
    const db = new DatabaseSync(join(root, fileName));
    databases.push(db);
    return cloudPilot({
      ...enabled, db, transport, owner, receipts, origin: 'https://coms-pwa.vercel.app', rpID: 'coms-pwa.vercel.app',
      secret: 'x'.repeat(40), budget: { reserve: complete },
      tokenSource: { account: enabled.account, getToken: async () => { tokens++; return { value: 'test-only' }; } },
      ...overrides,
    });
  }
  const pilot = open();
  async function proof(flags) {
    const { id, options, token } = await pilot.challenge();
    return { id, token, assertion: auth.assert(options.challenge, flags) };
  }
  return { pilot, calls, open, proof, gh, auth, receipts, publicKey, tokens: () => tokens,
    close: () => databases.filter(db => db.isOpen).forEach(db => db.close()) };
}

test('separate approval → one Micro → verified deletion → restart without replay', async t => {
  const { pilot, proof, calls, open, close } = setup(t);
  const grant = await proof();
  const result = await pilot.run(grant);
  assert.equal(result.state, 'completed', JSON.stringify({ result, calls }));
  assert.equal(result.cleanup, 'absent');
  assert.ok(calls.every(c => c.origin === 'https://public-api.docker.com'));
  const mutations = calls.filter(c => !c.route.startsWith('GET'));
  assert.deepEqual(mutations.map(c => c.route), ['POST /v0/sandboxes',
    'POST /v0/sandboxes/box-1/processes', 'DELETE /v0/sandboxes/box-1']);
  assert.deepEqual(mutations[0].body, {
    display_name: 'crew-' + grant.id, resources: { cpus: 1, memory_mib: 2048 },
    labels: { 'job-id': grant.id }, policy_ids: ['deny-all'], timeout_seconds: 60, on_timeout: 'delete',
  });
  assert.deepEqual(mutations[1].body, { cmd: ['/bin/true'] });
  assert.equal(mutations[2].match, '"revision1"');
  close();
  const before = calls.length;
  const restarted = open();
  assert.deepEqual(await restarted.run(grant), result);
  assert.deepEqual(await restarted.recover(), result);
  assert.equal(calls.length, before);
});

test('default disabled, memory-only journal and unbound credentials refused', async t => {
  assert.equal((await cloudPilot().run()).state, 'disabled');
  const { open, tokens } = setup(t);
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  for (const config of [{ db }, { budget: undefined }, { tokenSource: {} }, { account: 'other' },
    { receipts: undefined }, { receipts: { token: 'test' } }])
    assert.equal((await open(config).run()).state, 'disabled');
  assert.equal(tokens(), 0);
});

test('a credit balance, soft limit, wrong job or payment cannot authorize a run', async t => {
  const { open, proof, calls, tokens } = setup(t);
  const grant = await proof();
  for (const diff of [{ maxAdditionalChargeCents: 1 }, { account: 'other' }, { job: 'other' },
    { enforcedUntilDeletion: false }, { maxAdditionalChargeCents: undefined, balance: 5000 }]) {
    const pilot = open({ budget: { reserve: async plan => ({ ...await complete(plan), ...diff }) } });
    assert.equal((await pilot.run(grant)).state, 'budget-blocked');
  }
  assert.equal(calls.length + tokens(), 0);
});

test('fresh user verification and immutable plan required before any provider access', async t => {
  const { pilot, proof, calls, open, tokens } = setup(t);
  const grant = await proof();
  for (const invalid of [await proof({ flags: 1 }), { ...grant, id: 'another' },
    { ...grant, cmd: 'other' }, { ...grant, token: 'invalid' }, await proof({ clientOrigin: 'https://other.invalid' })])
    assert.equal((await pilot.run(invalid)).state, 'denied');
  assert.equal((await open({ policyId: 'different' }).run(grant)).state, 'denied');
  assert.equal(calls.length + tokens(), 0);
});

test('concurrent controllers with different approvals share one claim', async t => {
  const { pilot, proof, calls, open } = setup(t);
  const other = open();
  const [a, b] = await Promise.all([proof(), proof()]);
  await Promise.all([pilot.run(a), other.run(b)]);
  assert.equal(calls.filter(c => c.route === 'POST /v0/sandboxes').length, 1);
  assert.equal(calls.filter(c => c.route.endsWith('/processes')).length, 1);
});

test('unavailable cleanup or operation polling prevents creation', async t => {
  for (const omit of ['sandbox.delete', 'operation.get']) {
    const { pilot, proof, calls } = setup(t, { omit });
    assert.equal((await pilot.run(await proof())).state, 'blocked');
    assert.ok(calls.every(c => c.route.startsWith('GET ')));
  }
});

test('failed asynchronous creation cannot trigger unconditional SDK deletion', async t => {
  for (const asyncCreate of ['failed', 'missing']) {
    const { pilot, proof, calls } = setup(t, { asyncCreate, info: { labels: {} } });
    assert.equal((await pilot.run(await proof())).state, 'reconcile');
    assert.ok(!calls.some(c => c.route.endsWith('/processes') || c.route.startsWith('DELETE')));
  }
});

test('failed asynchronous creation of the matching sandbox permits only guarded cleanup', async t => {
  const { pilot, proof, calls } = setup(t, { asyncCreate: 'failed' });
  const result = await pilot.run(await proof());
  assert.equal(result.state, 'reconcile');
  assert.equal(result.cleanup, 'absent');
  assert.deepEqual(calls.filter(c => c.route.startsWith('DELETE')).map(c => c.match), ['"revision1"']);
  assert.ok(!calls.some(c => c.route.endsWith('/processes')));
});

test('asynchronous ready followed by a nonzero exit never reports success', async t => {
  const { pilot, proof } = setup(t, { asyncCreate: 'succeeded', exit: 1 });
  const result = await pilot.run(await proof());
  assert.equal(result.state, 'failed');
  assert.equal(result.cleanup, 'absent');
});

test('ambiguous creation never repeats or deletes by guess', async t => {
  const { pilot, proof, calls, close, open } = setup(t, { lost: true });
  const grant = await proof();
  assert.equal((await pilot.run(grant)).state, 'reconcile');
  close();
  const next = open();
  await next.run(grant);
  await next.recover();
  assert.equal(calls.filter(c => c.route === 'POST /v0/sandboxes').length, 1);
  assert.ok(!calls.some(c => c.route.startsWith('DELETE')));
});

for (const info of [{ labels: {} }, { display_name: 'not-ours' }, { etag: '' }]) {
  test('no command or deletion on metadata mismatch: ' + Object.keys(info)[0], async t => {
    const { pilot, proof, calls } = setup(t, { info });
    assert.equal((await pilot.run(await proof())).state, 'reconcile');
    assert.ok(!calls.some(c => c.route.endsWith('/processes') || c.route.startsWith('DELETE')));
  });
}

for (const opts of [{ policy: { mode: 'allow_all' } }, { policy: { allow_networks: [{ network: 'example.invalid' }] } },
  { info: { kits: [{ id: 'unexpected' }] } },
  { info: { environment: { EXAMPLE: 'unsafe' } } }]) {
  test('unexpected configuration blocks execution, verifies cleanup: ' + JSON.stringify(opts), async t => {
    const { pilot, proof, calls } = setup(t, opts);
    const result = await pilot.run(await proof());
    assert.equal(result.state, 'blocked');
    assert.equal(result.cleanup, 'absent');
    assert.ok(!calls.some(c => c.route.endsWith('/processes')));
  });
}

for (const failure of ['failDelete', 'stillPresent']) {
  test('cleanup resumes after restart without a second run: ' + failure, async t => {
    const opts = { [failure]: true };
    const { pilot, proof, calls, close, open } = setup(t, opts);
    const grant = await proof();
    assert.equal((await pilot.run(grant)).state, 'reconcile');
    close();
    opts[failure] = false;
    const restarted = open();
    assert.equal((await restarted.recover()).state, 'completed');
    assert.equal(calls.filter(c => c.route.endsWith('/processes')).length, 1);
  });
}

test('cancelling during the command leaves an uncertain result and a separate cleanup deadline', async t => {
  const opts = { cancel: new AbortController() };
  const { pilot, proof } = setup(t, opts);
  const result = await pilot.run(await proof(), opts.cancel.signal);
  assert.equal(result.state, 'reconcile');
  assert.equal(result.cleanup, 'absent');
});

test('an offline approval cannot authorize the production transport', async t => {
  const { open, proof, tokens, receipts } = setup(t);
  const live = open({ transport: undefined, receipts: { ...receipts, fetchImpl: undefined },
    budget: { reserve: async () => { throw Error('No budget'); } } });
  assert.equal((await live.run(await proof())).state, 'denied');
  assert.equal(tokens(), 0);
});

test('changed policy revision, disabled policy or allow rule prevents provisioning', async t => {
  for (const revision of [{ etag: 'p2' }, { enabled: false }, { rules: [{ decision: 'allow' }] }]) {
    const { pilot, proof, calls } = setup(t, { revision });
    const r = await pilot.run(await proof());
    assert.equal(r.state, 'blocked');
    assert.equal(r.cleanup, 'never-created');
    assert.ok(calls.every(c => c.route.startsWith('GET ')));
  }
});

test('a lost claim response or failed read-back prevents all provider access', async t => {
  for (const opts of [{ lostClaim: true }, { noRead: true }]) {
    const { pilot, proof, calls, tokens, gh } = setup(t, opts);
    const grant = await proof();
    assert.equal((await pilot.run(grant)).state, 'reconcile');
    assert.equal(JSON.parse(gh.files.get(file).text).state, 'claimed');
    await pilot.recover();
    await pilot.run(grant);
    assert.equal(calls.length + tokens(), 0);
  }
});

test('separate disks and a replaced ledger cannot reuse the claim, even with identical approval', async t => {
  const { pilot, open, proof, calls, gh, tokens } = setup(t);
  const a = await proof(), b = await proof();
  const other = open({}, 'other.sqlite');
  await Promise.all([pilot.run(a), other.run(b)]);
  assert.equal(calls.filter(c => c.route === 'POST /v0/sandboxes').length, 1);
  const saved = gh.files.get(file).text;
  const before = tokens();
  const restored = open({}, 'replaced.sqlite');
  assert.equal((await restored.run(JSON.parse(saved).id === a.id ? a : b)).state, 'reconcile');
  await restored.recover();
  assert.equal(tokens(), before);
  assert.equal(gh.files.get(file).text, saved);
});

test('receipt delivery resumes after restart without another Docker call', async t => {
  const opts = { noPublish: true };
  const { pilot, open, proof, gh, close, calls } = setup(t, opts);
  const grant = await proof();
  const result = await pilot.run(grant);
  assert.equal(result.state, 'reconcile');
  assert.equal(result.delivery, 'unconfirmed');
  assert.equal(JSON.parse(gh.files.get(file).text).state, 'claimed');
  const before = calls.length;
  close();
  opts.noPublish = false;
  const restarted = open();
  assert.equal((await restarted.run(grant)).state, 'reconcile');
  assert.equal((await restarted.status()).delivery, 'unconfirmed');
  assert.equal((await restarted.challenge()).state, 'reconcile');
  assert.equal((await restarted.recover()).state, 'completed');
  assert.equal((await restarted.status()).state, 'completed');
  assert.equal(JSON.parse(gh.files.get(file).text).state, 'completed');
  assert.equal(calls.length, before);
});

test('lost completion acknowledgment is verified and a conflicting record is never replaced', async t => {
  const { pilot, proof, gh, calls } = setup(t, { lostPublish: true });
  assert.equal((await pilot.run(await proof())).state, 'completed');
  const count = calls.length;
  const saved = gh.files.get(file);
  saved.text = saved.text.replace('completed', 'failed');
  assert.equal((await pilot.recover()).delivery, 'unconfirmed');
  assert.equal(gh.calls.filter(c => c.method === 'PUT').length, 2);
  assert.equal(calls.length, count);
});

test('a saved result reaches the passkey reader with no secret, raw provider metadata or extra write', async t => {
  const { pilot, proof, gh, auth, publicKey, receipts } = setup(t);
  const result = await pilot.run(await proof());
  const saved = gh.files.get(file).text;
  const env = { OWNER_PASSKEY: auth.ownerPasskey(), SESSION_SECRET: 'y'.repeat(40),
    GITHUB_TOKEN: 'owner-read', WORKER_PILOT_MODE: 'cloud-receipt-v1', VERCEL_ENV: 'development',
    WORKER_RECEIPT_PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const origin = 'https://coms-pwa.vercel.app';
  const call = body => handleWorkerPilot(new Request(origin + '/api/worker-pilot', {
    method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env, { fetch: gh.fetchImpl, limit: () => true });
  const intent = 'cloud-status';
  const { options, token } = await (await call({ action: 'options', intent })).json();
  const signed = { action: 'verify', intent, token, assertion: auth.assert(options.challenge) };
  const res = await call(signed);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), result);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(gh.calls.at(-1).auth, 'Bearer owner-read');
  for (const secret of [receipts.token, auth.id, env.GITHUB_TOKEN, 'box-1', 'team-a', 'deny-all', 'test-only', '/bin/true'])
    assert.ok(!saved.includes(secret));
  assert.equal(gh.files.get('BOARD.md').text, 'unchanged');
  for (const bad of [saved.replace('completed', 'failed'), saved.replace('absent', 'pending'),
    saved.replace('crew-room', 'other'), saved.replace('docker-cloud-test', 'docker-cloud'),
    JSON.stringify({ ...JSON.parse(saved), extra: 'other' })]) {
    gh.files.get(file).text = bad;
    assert.equal((await call(signed)).status, 503);
  }
  gh.files.delete(file);
  assert.equal((await call(signed)).status, 503);
  assert.equal(gh.calls.filter(c => c.method === 'PUT').length, 2);
});
