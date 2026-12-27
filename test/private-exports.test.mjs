import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildFeed } from '../lib/board-feed.mjs';

test('legacy URLs hold empty records and public clients never fetch or cache them', () => {
  const read = (path) => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8');
  assert.deepEqual(JSON.parse(read('feed.json')), { locked: true, events: [] });
  assert.deepEqual(JSON.parse(read('progress.json')), { locked: true, tasks: [] });
  for (const client of ['app.js', 'console.js', 'sw.js'])
    assert.doesNotMatch(read(client), /(feed|progress)\.json/);
});
test('server-side event parser preserves private board timestamps and excludes unrelated sections', () => {
  const events = buildFeed(
    '## Latest handoffs\n- [codex → muse] example · test · [handoff](handoffs/2026-12-20_1200_codex_example.md)\n## Other\n- unrelated',
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].at, '2026-12-20T17:00:00.000Z');
  assert.equal(events[0].who, 'codex');
});
test('date-only board entries cannot produce invented times', () => {
  assert.deepEqual(
    buildFeed('## Requests\n- 2026-12-20 · DONE\n## Active claims\n- RELEASED 2026-12-20'),
    [],
  );
});
