import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { privateConsole } from '../lib/private-console.mjs';
import { reviewStore } from '../lib/review-store.mjs';
import { makeAuthenticator } from './webauthn-helper.mjs';
import { sample } from './review-fixture.mjs';

function lab(path = ':memory:') {
  const pass = makeAuthenticator(),
    origin = 'https://coms-pwa.vercel.app';
  const env = { SESSION_SECRET: 't'.repeat(40), OWNER_PASSKEY: pass.ownerPasskey() };
  let now = Date.now();
  const db = new DatabaseSync(path),
    store = reviewStore(db, new Set(['fixture', 'other']), () => now);
  const handler = privateConsole(store, () => now);
  const post = (body, o = origin) =>
    handler(
      new Request(origin + '/api/private-console', {
        method: 'POST',
        headers: { origin: o, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      env,
    );
  async function sign(intent = { kind: 'inbox' }, opts) {
    const { options, token } = await (await post({ action: 'options', intent })).json();
    return { action: 'confirm', intent, token, assertion: pass.assert(options.challenge, opts) };
  }
  const agent = store.adapter('fixture');
  const submit = (x = sample()) => {
    const id = agent.submit(x);
    return {
      kind: 'review',
      id,
      choice: 'Approve',
      note: '',
      hash: store.list().find((r) => r.id === id).hash,
    };
  };
  return { store, db, sign, submit, post, agent, pass, advance: (n) => (now += n) };
}
test('inbox and pairing reject anonymous, cross-origin, unverified, forged and replayed assertions', async () => {
  const { post, pass, sign, submit } = lab();
  submit();
  for (const body of [
    { action: 'confirm', intent: { kind: 'inbox' } },
    { action: 'signal', op: 'poll' },
    await sign(undefined, { flags: 1 }),
    await sign(undefined, { key: pass.otherKey }),
    await sign(undefined, { clientOrigin: 'https://other.example' }),
  ]) {
    const r = await post(body);
    assert.equal(r.status, 403);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await r.text(), /sample/i);
  }
  const b = await sign();
  assert.equal((await post(b, 'https://other.example')).status, 403);
  assert.equal((await (await post(b)).json()).items.length, 1);
  assert.equal((await post(b)).status, 403);
});
test('identity, source, schema, duplicates, immutable scope and isolated receipt access', () => {
  const { store, agent, submit } = lab();
  assert.throws(() => store.adapter('unknown'));
  const item = sample(),
    i = submit(item);
  for (const change of [
    { agent: 'fake' },
    { risk: 'Bad' },
    { source: 'javascript:void(0)' },
    { expires: 1 },
    { scope: 'new' },
    { action: ' ' },
    { action: 'bad\u202e' },
  ])
    assert.throws(() => agent.submit({ ...item, ...change }));
  assert.equal(agent.submit(item), i.id);
  assert.throws(() => store.adapter('other').receipt(i.id));
  assert.throws(() => agent.acknowledge(i.id, 'fake'));
});
test('step-up binds decision, id, note, digest and purpose. Race commits once', async () => {
  const { post, sign, submit, agent } = lab();
  const i = submit(),
    b = await sign(i);
  for (const edit of [
    { choice: 'Deny' },
    { id: 'x' },
    { note: 'new' },
    { hash: 'wrong' },
    { kind: 'inbox' },
    { scope: 'extra' },
  ])
    assert.equal((await post({ ...b, intent: { ...i, ...edit } })).status, 403);
  assert.equal((await post(await sign({ ...i, hash: 'wrong' }))).status, 403);
  const rival = await sign({ ...i, choice: 'Deny' });
  assert.deepEqual((await Promise.all([post(b), post(rival)])).map((r) => r.status).sort(), [200, 403]);
  const r = agent.receipt(i.id);
  assert.equal(r.advisory, true);
  assert.equal((await post(b)).status, 403);
  agent.acknowledge(i.id, r.id);
  assert.throws(() => agent.acknowledge(i.id, 'fake'));
});
test('expiry during confirmation and stale challenges cannot record decisions', async () => {
  const { post, sign, submit, advance, store } = lab();
  const b = await sign(submit({ ...sample(), expires: Date.now() + 10000 }));
  advance(11000);
  assert.equal((await post(b)).status, 403);
  assert.equal(store.list()[0].state, 'Expired');
  const read = await sign();
  advance(61000);
  assert.equal((await post(read)).status, 403);
});
test('changes require a new revision, denial survives restart and cannot be overwritten', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'test-review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'queue.db');
  const { db, post, sign, submit } = lab(path);
  const item = sample(),
    first = submit(item);
  assert.equal((await post(await sign({ ...first, choice: 'Request changes' }))).status, 200);
  assert.throws(() => submit({ ...item, scope: 'different' }));
  const next = submit({ ...item, revision: 'v2', scope: 'different' });
  assert.equal((await post(await sign({ ...next, choice: 'Deny' }))).status, 200);
  db.close();
  const second = lab(path);
  assert.deepEqual(
    second.store.list().map((x) => x.state),
    ['Deny', 'Request changes'],
  );
  assert.equal((await second.post(await second.sign(next))).status, 403);
  second.db.close();
});
test('view requires fresh consent, matching invite and host consent. Stop invalidates both keys', async () => {
  const { post, sign, advance } = lab();
  const host = async () => (await post(await sign({ kind: 'share' }))).json();
  const { key, code } = await host();
  const op = (op, sdp) => post({ action: 'signal', op, key, sdp });
  const join = async () => post(await sign({ kind: 'view', code }));
  assert.equal((await join()).status, 403);
  assert.equal((await op('ready')).status, 200);
  const v = await (await join()).json();
  assert.ok(v.key);
  const frame = 'data:image/jpeg;base64,/9j/AA==';
  assert.equal((await post({ action: 'signal', op: 'frame', key: v.key, frame })).status, 403);
  assert.equal((await post({ action: 'signal', op: 'frame', key, frame })).status, 200);
  const poll = async () => (await post({ action: 'signal', op: 'poll', key: v.key })).json();
  assert.equal((await poll()).frame, frame);
  advance(3000);
  assert.equal((await poll()).frame, null);
  assert.equal((await op('pause')).status, 200);
  assert.equal((await poll()).paused, true);
  assert.equal((await join()).status, 403);
  assert.equal((await post({ action: 'signal', op: 'stop', key: v.key })).status, 200);
  assert.equal((await op('poll')).status, 403);
  const newHost = await host();
  advance(90001);
  assert.equal((await post({ action: 'signal', op: 'poll', key: newHost.key })).status, 403);
});
import { privateService } from '../lib/private-service.mjs';
import { randomBytes, createHash } from 'node:crypto';
test('private agent adapter cannot decide or access another agent receipt, including during a genuine owner ACK flow', async () => {
  const a = randomBytes(32).toString('hex'),
    b = randomBytes(32).toString('hex');
  const hash = (k) => createHash('sha256').update(k).digest('hex');
  const service = privateService(new DatabaseSync(':memory:'), [
    { agent: 'first', sha256: hash(a) },
    { agent: 'second', sha256: hash(b) },
  ]);
  const pass = makeAuthenticator(),
    env = { SESSION_SECRET: 't'.repeat(40), OWNER_PASSKEY: pass.ownerPasskey() };
  const origin = 'https://coms-pwa.vercel.app';
  const post = (key, body) =>
    service(
      new Request(origin + (key ? '/api/private-requests' : '/api/private-console'), {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(key ? { authorization: 'Bearer ' + key } : { origin }),
        },
        body: JSON.stringify(body),
      }),
      env,
    );
  const request = sample();
  const { id } = await (await post(a, { op: 'submit', request })).json();
  assert.ok(id);
  assert.equal((await post(b, { op: 'receipt', id })).status, 403);
  assert.equal((await post(a, { op: 'approve', id })).status, 403);
  assert.equal((await post('a'.repeat(64), { op: 'submit', request })).status, 403);
  const confirm = async (intent) => {
    const { options, token } = await (await post(null, { intent, action: 'options' })).json();
    return (
      await post(null, { intent, action: 'confirm', token, assertion: pass.assert(options.challenge) })
    ).json();
  };
  const [item] = (await confirm({ kind: 'inbox' })).items;
  assert.equal(item.agent, 'first');
  await confirm({ kind: 'review', choice: 'Approve', hash: item.hash, note: '', id });
  const { receipt } = await (await post(a, { op: 'receipt', id })).json();
  assert.equal(receipt.choice, 'Approve');
  assert.equal((await post(b, { op: 'ack', id, receiptId: receipt.id })).status, 403);
  assert.equal((await post(a, { op: 'ack', id, receiptId: receipt.id })).status, 200);
  assert.ok((await confirm({ kind: 'inbox' })).items[0].ack);
});
