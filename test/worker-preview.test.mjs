import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { workerPreview } from '../lib/worker-preview.mjs';
import { workerDemo } from '../public/workers.js';

const origin = 'https://preview.invalid';
const url = origin + '/api/worker-fixture';
const headers = { origin, 'x-crew-job': randomUUID(), 'x-crew-thread': randomUUID() };
const request = (extra = {}, options = {}) =>
  new Request(url, { method: 'POST', headers: { ...headers, ...extra }, ...options });

test('production and missing environments stay closed', async () => {
  for (const env of ['production', 'development', undefined]) {
    assert.equal((await workerPreview(request(), env)).status, 404);
  }
});

test('preview refuses third-party requests, bodies and invalid or reused IDs', async () => {
  for (const [input, code] of [
    [request({}, { method: 'GET' }), 405],
    [request({ origin: 'https://other.invalid' }), 403],
    [request({ 'sec-fetch-site': 'cross-site' }), 403],
    [request({ 'x-crew-thread': headers['x-crew-job'] }), 400],
    [request({ 'x-crew-job': 'project' }), 400],
    [request({}, { body: 'command' }), 400],
    [request({}, { signal: AbortSignal.abort() }), 409],
  ]) assert.equal((await workerPreview(input, 'preview')).status, code);
});

test('SDK preview limits concurrent work and correlates the response', async () => {
  const first = workerPreview(request(), 'preview');
  const replay = workerPreview(request(), 'preview');
  const conflict = workerPreview(request({ 'x-crew-thread': randomUUID() }), 'preview');
  const more = Array.from({ length: 4 }, () =>
    workerPreview(request({ 'x-crew-job': randomUUID() }), 'preview'));
  const [a, b, c, ...other] = await Promise.all([first, replay, conflict, ...more]);
  assert.deepEqual(other.map(r => r.status), [200, 200, 200, 429]);
  assert.equal(c.status, 409);
  assert.equal(a.status, 200);
  assert.equal(a.headers.get('cache-control'), 'no-store');
  const receipt = await a.json();
  assert.deepEqual(await b.json(), receipt);
  assert.deepEqual(receipt, {
    source: 'docker-sdk-fixture', task: 'crew-receipt-v1', id: headers['x-crew-job'],
    thread: headers['x-crew-thread'], state: 'completed', cleanup: 'deleted',
  });
});

function simulatedRequest(t) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1000 });
  let deliver;
  const response = new Promise(resolve => { deliver = resolve; });
  let sent;
  t.mock.method(globalThis, 'fetch', (path, options) => {
    sent = options;
    return response;
  });
  const w = workerDemo({ btn: (_, text) => text, h: String, redraw() {}, sdkPreview: true });
  w.act('start', 'secret-project');
  for (let i = 0; i < 3; i++) t.mock.timers.tick(1500);
  assert.match(w.view(), /Verifying/);
  assert.doesNotMatch(JSON.stringify(sent), /secret-project/);
  return { w, sent, resolve: async overrides => {
    deliver(Response.json({
      id: sent.headers['X-Crew-Job'], thread: sent.headers['X-Crew-Thread'],
      source: 'docker-sdk-fixture', task: 'crew-receipt-v1', state: 'completed',
      cleanup: 'deleted', ...overrides,
    }));
    await new Promise(resolve => setImmediate(resolve));
  } };
}

for (const change of [{ thread: 'other' }, { id: 'other' }, { cleanup: 'unknown' }, { source: 'live' }]) {
  test('reject forged or incomplete receipt ' + Object.keys(change)[0], async t => {
    const { w, resolve } = simulatedRequest(t);
    await resolve(change);
    assert.match(w.thread('secret-project'), /Unverified/);
    assert.doesNotMatch(w.view(), /Completed/);
  });
}

for (const action of ['stop', 'lock', 'timeout']) {
  test(action + ' invalidates late success', async t => {
    const { w, sent, resolve } = simulatedRequest(t);
    if (action === 'lock') w.reset();
    else if (action === 'timeout') t.mock.timers.tick(60000);
    else w.act('stop');
    assert.ok(sent.signal.aborted);
    await resolve({});
    assert.doesNotMatch(w.view(), /Completed|Verifying/);
    if (action === 'lock') assert.doesNotMatch(w.view(), /secret-project/);
  });
}
