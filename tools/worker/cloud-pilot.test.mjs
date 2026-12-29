import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { makeAuthenticator } from '../../test/webauthn-helper.mjs';
import { cloudPilot } from './cloud-pilot.mjs';

const enabled = { account: 'team-a', policyId: 'deny-all', policyRevision: 'p1' };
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
  function open(overrides = {}) {
    const db = new DatabaseSync(join(root, 'worker.sqlite'));
    databases.push(db);
    return cloudPilot({
      ...enabled, db, transport, owner, origin: 'https://coms-pwa.vercel.app', rpID: 'coms-pwa.vercel.app',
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
  return { pilot, calls, open, proof, tokens: () => tokens,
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
  for (const config of [{ db }, { budget: undefined }, { tokenSource: {} }, { account: 'other' }])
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
  const { open, proof, tokens } = setup(t);
  const live = open({ transport: undefined, budget: { reserve: async () => { throw Error('No budget'); } } });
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
