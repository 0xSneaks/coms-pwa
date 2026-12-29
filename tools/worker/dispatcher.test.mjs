import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatch, readReceipt } from './dispatcher.mjs';

const job = { id: 'job-1', thread: 'thread-a', task: 'crew-receipt-v1' };
async function setup(t, opts = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'crew-worker-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const calls = [];
  const transport = async (input, init) => {
    const req = new Request(input, init);
    const { pathname, origin } = new URL(req.url);
    const route = req.method + ' ' + pathname;
    const body = req.body ? await req.json() : null;
    calls.push({ route, origin, body, key: req.headers.get('idempotency-key') });
    const json = Response.json;
    switch (route) {
      case 'GET /v0/features':
        return json({ actions: Object.fromEntries(['sandbox.create', 'sandbox.get', 'networkpolicy.get',
          'process.start', 'process.get', 'sandbox.delete'].map(action =>
          [action, { served: true, inputs: ['policy_ids', 'on_timeout'] }])) });
      case 'POST /v0/sandboxes':
        if (opts.createFail) throw Error('private error');
        return json({ id: 'box-1' }, { status: 201 });
      case 'GET /v0/sandboxes/box-1':
        return json({ id: 'box-1', status: 'running', labels: { 'job-id': job.id },
          on_timeout: 'delete', ...opts.info });
      case 'GET /v0/sandboxes/box-1/network-policy':
        return json({ effective: { mode: 'deny_all', allow_networks: [], deny_networks: [], ...opts.policy } });
      case 'POST /v0/sandboxes/box-1/processes':
        opts.cancel?.abort();
        return json({ id: 'proc-1', status: 'running' }, { status: 201 });
      case 'GET /v0/sandboxes/box-1/processes/proc-1':
        return json({ id: 'proc-1', status: 'exited', exit_code: opts.code ?? 0 });
      case 'DELETE /v0/sandboxes/box-1':
        if (opts.cleanupFail) throw Error('private error');
        return new Response(null, { status: 204 });
      default: throw Error('Unexpected SDK request');
    }
  };
  return { calls, directory, run: (overrides = {}) => dispatch({
    directory, job, mode: 'fixture', transport, cancel: opts.cancel?.signal, ...overrides,
  }) };
}

test('fixed command, Micro, no bindings or mounts, durable single receipt', async t => {
  const { run, calls, directory } = await setup(t);
  const r = await run();
  assert.equal(r.state, 'completed', JSON.stringify(calls));
  assert.equal(r.cleanup, 'deleted');
  assert.equal(r.source, 'docker-sdk-fixture');
  assert.ok(calls.every(c => c.origin === 'https://fixture.invalid'));
  const mutations = calls.filter(c => !c.route.startsWith('GET'));
  assert.deepEqual(mutations.map(c => c.key), ['job-1:create', 'job-1:run', 'job-1:delete']);
  assert.deepEqual(mutations[0].body, {
    resources: { cpus: 1, memory_mib: 2048 }, labels: { 'job-id': job.id },
    timeout_seconds: 60, on_timeout: 'delete', policy_ids: ['fixture-deny-all'],
  });
  assert.deepEqual(mutations[1].body, { cmd: ['/bin/true'] });
  assert.deepEqual(JSON.parse(await readFile(join(directory, job.task, 'receipt.json'))), r);
  const count = calls.length;
  assert.deepEqual(await run(), r);
  assert.equal((await run({ job: { ...job, thread: 'other' } })).state, 'blocked');
  assert.equal(calls.length, count);
});

test('default off, no live mode or caller-controlled commands', async t => {
  const { run, calls } = await setup(t);
  assert.equal((await dispatch()).state, 'disabled');
  assert.equal((await run({ mode: 'cloud' })).state, 'disabled');
  for (const invalid of [{ cmd: 'anything' }, { id: '../oops' }, { task: 'deploy' },
    { thread: '' }, { token: 'private' }, { project: 'extra' }]) {
    assert.equal((await run({ job: { ...job, ...invalid } })).state, 'rejected');
  }
  assert.equal(calls.length, 0);
});

for (const [name, opts] of [
  ['allow all', { policy: { mode: 'allow_all' } }],
  ['network exception', { policy: { allow_networks: [{ network: 'example.org', layer: 'owner' }] } }],
  ['credential', { info: { bindings: { credentials: [{ service: 'fixture' }] } } }],
  ['volume', { info: { bindings: { volumes: [{ path: '/fixture' }] } } }],
  ['published port', { info: { ports: [{ sandbox_port: 8080 }] } }],
  ['wrong job', { info: { labels: {} } }],
  ['wrong timeout action', { info: { on_timeout: 'stop' } }],
]) {
  test(name + ' blocks execution and still deletes', async t => {
    const { run, calls } = await setup(t, opts);
    const result = await run();
    assert.equal(result.state, 'blocked');
    assert.equal(result.cleanup, 'deleted');
    assert.ok(!calls.some(c => c.route.includes('/processes')));
    assert.equal(calls.at(-1).route, 'DELETE /v0/sandboxes/box-1');
  });
}

for (const [name, opts, state, cleanup] of [
  ['unknown create outcome', { createFail: true }, 'reconcile', 'unknown'],
  ['cleanup failure', { cleanupFail: true }, 'reconcile', 'unconfirmed'],
  ['nonzero exit', { code: 1 }, 'failed', 'deleted'],
  ['cancel during process', { cancel: new AbortController() }, 'cancelled', 'deleted'],
]) {
  test(name + ' is never success or silently retried', async t => {
    const { run, calls } = await setup(t, opts);
    const result = await run();
    assert.equal(result.state, state);
    assert.equal(result.cleanup, cleanup);
    assert.doesNotMatch(JSON.stringify(result), /private error/);
    const count = calls.length;
    assert.deepEqual(await run({ cancel: undefined }), result);
    assert.equal(calls.length, count);
  });
}

test('concurrent submissions create once', async t => {
  const { run, calls } = await setup(t);
  const results = await Promise.all([run(), run()]);
  assert.ok(results.some(r => r.state === 'completed'));
  assert.equal(calls.filter(c => c.route === 'POST /v0/sandboxes').length, 1);
});

test('aborted before claim sends nothing', async t => {
  const { run, calls } = await setup(t);
  assert.equal((await run({ cancel: AbortSignal.abort() })).state, 'cancelled');
  assert.equal(calls.length, 0);
});

test('work deadline cannot cancel the independent cleanup deadline', async t => {
  const deadline = new AbortController();
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal, 'timeout', ms => ms === 45000 ? deadline.signal : timeout(ms));
  const { run, calls } = await setup(t, { cancel: deadline });
  const result = await run({ cancel: undefined });
  assert.equal(result.state, 'timed-out');
  assert.equal(result.cleanup, 'deleted');
  assert.equal(calls.at(-1).route, 'DELETE /v0/sandboxes/box-1');
});

test('incomplete claim after a restart cannot create another sandbox', async t => {
  const { run, directory, calls } = await setup(t);
  await mkdir(join(directory, job.task));
  assert.equal((await run()).state, 'reconcile');
  assert.equal(calls.length, 0);
});

test('receipts stay in the issuing thread and exclude arbitrary stored fields', async t => {
  const { run, directory } = await setup(t);
  const result = await run();
  const path = join(directory, job.task, 'receipt.json');
  await writeFile(path, JSON.stringify({ ...result, stdout: 'private data' }));
  assert.equal(await readReceipt(directory, job.id, 'thread-b'), null);
  assert.equal(await readReceipt(directory, 'another-job', job.thread), null);
  assert.deepEqual(await readReceipt(directory, job.id, job.thread), result);
  assert.deepEqual(await run(), result);
  await writeFile(path, JSON.stringify({ ...result, cleanup: 'unconfirmed' }));
  assert.equal(await readReceipt(directory, job.id, job.thread), null);
  assert.equal((await run()).state, 'reconcile');
});
