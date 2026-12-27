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
