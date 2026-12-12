import test from 'node:test';
import assert from 'node:assert';
import { makeEnvelope, fanOut, claim } from '../lib/broadcast.mjs';
test('broadcast: fan-out receipts, stalled honest, spread measured', async () => {
  const env = makeEnvelope({ id:'e1', sender:'owner', body:'hi', recipients:['a','b','offline'], mode:'task' });
  const now = Date.now();
  const r = await fanOut(env, { a: async () => ({ deliveredAt: now+5, ackAt: now+9 }),
                                b: async () => ({ deliveredAt: now+40, ackAt: now+60 }) });
  assert.equal(r.acked, 2); assert.deepEqual(r.stalled, ['offline']);
  assert.ok(r.spreadMs >= 0 && r.p95Ms >= 0);
  assert.match(r.summary, /ACK 2\/3 · stalled: offline/);
});
test('broadcast: filter after — inform ack-only, task first claim wins', () => {
  const i = makeEnvelope({ id:'e2', sender:'o', body:'x', recipients:['a'], mode:'inform' });
  assert.equal(claim(i,'a').ok, false);
  const t = makeEnvelope({ id:'e3', sender:'o', body:'x', recipients:['a','b'], mode:'task' });
  assert.equal(claim(t,'a').ok, true); assert.equal(claim(t,'b').ok, false);
});
import { sweepStalled, retryStalled, serializeEnvelope, restoreEnvelope, saveReceipts, loadReceipts } from '../lib/broadcast.mjs';
test('stalled: ACK timeout marks stalled, retry only stalled idempotent', async () => {
  const t0 = 1_000_000;
  const env = makeEnvelope({ id:'e4', sender:'o', body:'x', recipients:['a','b'], mode:'task', now:t0 });
  const keys = [];
  await fanOut(env, { a: async () => ({ deliveredAt:t0+5, ackAt:t0+9 }),
                      b: async (e,{idempotencyKey}) => { keys.push(idempotencyKey); return null; } }, { now:t0 });
  assert.equal(env.receipts.a.state, 'ack');
  const tr = sweepStalled(env, { now:t0+61_000, ackTimeoutMs:60_000 });
  assert.deepEqual(tr, [{ recipient:'b', from:'queued', to:'stalled' }]);
  let aCalls = 0;
  const r = await retryStalled(env, {
    a: async () => { aCalls++; return { ackAt:t0+62_000 }; },
    b: async (e,{idempotencyKey}) => { keys.push(idempotencyKey); return { deliveredAt:t0+62_000, ackAt:t0+63_000 }; },
  }, { now:t0+61_000, ackTimeoutMs:60_000 });
  assert.equal(aCalls, 0, 'acked recipient never re-sent');
  assert.deepEqual(r.retried, ['b']);
  assert.equal(env.receipts.b.state, 'ack');
  assert.ok(keys.length >= 2 && keys.every(k => k === 'e4:b'), 'same idempotency key every attempt');
});
test('stalled: exhausted retries escalate/block, persisted state restores', async () => {
  const t0 = 2_000_000;
  const env = makeEnvelope({ id:'e5', sender:'o', body:'x', recipients:['ghost'], mode:'inform', now:t0 });
  await fanOut(env, {}, { now:t0 });
  for (let i=1;i<=4;i++) await retryStalled(env, {}, { now:t0+i*61_000, ackTimeoutMs:60_000, maxRetries:3 });
  assert.equal(env.receipts.ghost.state, 'escalated');
  const store = new Map();
  const adapter = { get: async k => store.get(k) ?? null, set: async (k,v) => store.set(k,v) };
  await saveReceipts(adapter, env);
  const back = await loadReceipts(adapter, 'e5');
  assert.equal(back.receipts.ghost.state, 'escalated');
  assert.equal(restoreEnvelope(serializeEnvelope(env)).id, 'e5');
  // terminal never resurrects on sweep/retry
  const r = await retryStalled(back, { ghost: async () => ({ ackAt: t0+999_000 }) }, { now:t0+999_000 });
  assert.deepEqual(r.retried, []); assert.equal(back.receipts.ghost.state, 'escalated');
});
