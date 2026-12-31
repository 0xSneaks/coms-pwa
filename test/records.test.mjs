import test from 'node:test';
import assert from 'node:assert/strict';
import { signal, accept, missionState, receipt } from '../public/records.js';
import { missionRecords } from '../lib/mission-records.mjs';
const now = Date.now(),
  iso = (ms) => new Date(now - ms).toISOString();
const snapshot = {
  generatedAt: iso(10),
  agents: { a: { lastSeen: iso(1000), state: 'live', source: 'board' } },
};
test('handoff never establishes activity, missing data remains unknown', () => {
  assert.equal(signal(snapshot, 'a', false, now).state, 'Unknown');
  assert.equal(signal(snapshot, 'b', true, now).state, 'Unknown');
  assert.equal(signal(snapshot, 'a', true, now).state, 'Stale');
  assert.equal(signal(snapshot, 'a', false, now + 120001).state, 'Stale');
  assert.equal(signal({ ...snapshot, generatedAt: iso(2000) }, 'a', false, now).event, undefined);
});
test('a new assignment surfaces over stale history without creating a heartbeat or retiming the archive', () => {
  const a = { lastSeen: iso(7200000), source: 'Board handoff archive', project: 'previous',
    summary: 'Previous task', claimedAt: iso(60000), claim: 'room · publish', assignment: 'room' };
  const data = { generatedAt: iso(10), agents: { a } };
  const shown = signal(data, 'a', false, now);
  assert.equal(shown.state, 'Unknown');
  assert.equal(shown.event.summary, a.claim);
  assert.equal(shown.event.lastSeen, a.claimedAt);
  assert.equal(a.lastSeen, iso(7200000));
  assert.equal(signal(data, 'a', true, now).state, 'Stale');
  for (a.claimedAt of [iso(-1), iso(8000000), 'invalid', undefined])
    assert.equal(signal(data, 'a', false, now).event.summary, 'Previous task');
});
test('reject future and regressing sources', () => {
  assert.ok(accept(null, snapshot, now));
  for (const d of [-1, 20]) assert.ok(!accept(snapshot, { ...snapshot, generatedAt: iso(d) }, now));
});
test('mission classification uses registry markers, not prose', () => {
  const rows = missionRecords(
    '## #123 · OPEN · blocker · [a] foo · done?\n## #124 · UNKNOWN · request · unstructured',
  );
  assert.deepEqual(rows.map(missionState), ['Unknown', 'Blocked']);
  assert.equal(missionState({ state: 'OPEN' }), 'Open');
  assert.equal(missionState({ state: 'DONE' }), 'Completed');
});
test('no delivery claim with or without a board receipt', () => {
  assert.match(receipt({ boardUpdated: true }), /unverified/);
  for (const boardUpdated of [false, true])
    assert.match(receipt({ boardUpdated, orderPath: 'orders/a.md' }), /Delivery and ACK unknown/);
});
import { addressedTo, eventTime, milestone } from '../public/records.js';
test('ticket evidence accepts only owner issue, PR or handoff paths', () => {
  const [t] = missionRecords(
    '## #123 · OPEN · request · [a → b, c] foo · Test\n- original: [bad](javascript:alert) [external](https://example.org) [path](handoffs/../x.md) [note](handoffs/one.md) [PR](https://github.com/0xSneaks/foo/pull/42)',
  );
  assert.deepEqual(t.links, ['handoffs/one.md', 'https://github.com/0xSneaks/foo/pull/42']);
  assert.ok(addressedTo(t, 'c'));
  assert.ok(!addressedTo(t, 'cc'));
});
test('date-only releases do not invent a time and invalid measures are suppressed', () => {
  assert.equal(eventTime({ kind: 'released', what: 'RELEASED 2026-12-20', at: iso(1000) }), '2026-12-20');
  assert.equal(milestone({ done: 9, total: 4, label: 'tasks' }), null);
  assert.equal(milestone({ done: 3, total: 4, label: 'tasks' }), '3 of 4 · tasks');
});
