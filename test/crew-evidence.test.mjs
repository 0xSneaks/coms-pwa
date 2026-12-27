// Crew Room presence honesty (ported from Codex PR #14): source + age labels
// on every member, future lastSeen reads Unknown, and a failed / future /
// out-of-order snapshot marks presence STALE instead of silently keeping
// the last picture. Runs the real presence block of public/app.js in a vm
// with stub DOM + fetch — no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function harness() {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const element = () => ({
    dataset: {}, style: {}, children: [], hidden: false, textContent: '',
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute() {},
    querySelector() { return this._q ??= element(); },
    getBoundingClientRect() { return { left: 0, top: 0, width: 10, height: 10 }; }
  });
  const nodes = {};
  const $ = (sel) => (nodes[sel] ??= element());
  const crew = ['a', 'b', 'c'].map((agent) => ({ ...element(), dataset: { agent, name: agent } }));
  const docNodes = {};
  const document = {
    visibilityState: 'visible',
    querySelector: (sel) => (docNodes[sel] ??= element()),
    createElement: element,
    addEventListener() {}
  };
  const context = vm.createContext({
    $, members: () => crew, document, AbortController, setTimeout, clearTimeout
  });
  vm.runInContext(app.slice(app.indexOf('let crewSize'), app.indexOf('function startPresence')), context);
  vm.runInContext('crewSize = 3', context); // loadCrew does this in the real page
  return { context, crew, nodes };
}

const iso = (secondsAgo) => new Date(Date.now() - secondsAgo * 1000).toISOString();

test('fresh snapshot: source + age labels, future lastSeen is Unknown and not live', async () => {
  const { context, crew, nodes } = harness();
  const data = {
    generatedAt: iso(1),
    agents: {
      a: { state: 'live', source: 'board', lastSeen: iso(120), project: 'Review' },
      b: { state: 'away', source: 'exp', lastSeen: iso(86400) },
      c: { state: 'live', source: 'board', lastSeen: iso(-600) } // 10 min in the future
    }
  };
  context.fetch = async () => ({ ok: true, json: async () => data });
  await context.refreshPresence();
  assert.equal(context.presenceStale(), false);
  assert.equal(crew[0].dataset.presence, 'live');
  assert.match(crew[0].querySelector('.crew-detail').textContent, /board · 2m ago/);
  assert.match(crew[1].querySelector('.crew-detail').textContent, /exp · 24h ago/);
  assert.equal(crew[2].querySelector('.crew-detail').textContent, 'Unknown');
  assert.notEqual(crew[2].dataset.presence, 'live'); // future time proves nothing
  assert.match(nodes['#crew-count'].textContent, /3 crew · 1 with recent evidence/);
});

test('failed refresh marks presence STALE instead of keeping the last picture', async () => {
  const { context, crew, nodes } = harness();
  const data = { generatedAt: iso(1), agents: { a: { state: 'live', source: 'board', lastSeen: iso(60) } } };
  context.fetch = async () => ({ ok: true, json: async () => data });
  await context.refreshPresence();
  assert.equal(crew[0].dataset.presence, 'live');
  context.fetch = async () => ({ ok: false });
  await context.refreshPresence();
  assert.equal(context.presenceStale(), true);
  assert.equal(crew[0].dataset.presence, 'stale');
  assert.match(nodes['#crew-count'].textContent, /STALE/);
  assert.match(nodes['#roster-date'].textContent, /STALE/);
});

test('future or out-of-order snapshots are rejected, never shown as fresh', async () => {
  const { context, crew } = harness();
  const good = { generatedAt: iso(1), agents: { a: { state: 'live', source: 'board', lastSeen: iso(60) } } };
  context.fetch = async () => ({ ok: true, json: async () => good });
  await context.refreshPresence();
  assert.equal(context.presenceStale(), false);
  // Snapshot dated 10 minutes in the future: reject -> feed failed -> stale.
  context.fetch = async () => ({ ok: true, json: async () => ({ generatedAt: iso(-600), agents: {} }) });
  await context.refreshPresence();
  assert.equal(context.presenceStale(), true);
  assert.equal(crew[0].dataset.presence, 'stale');
  // Recover, then an older (out-of-order) snapshot: also rejected.
  context.fetch = async () => ({ ok: true, json: async () => good });
  await context.refreshPresence();
  assert.equal(context.presenceStale(), false);
  context.fetch = async () => ({ ok: true, json: async () => ({ generatedAt: iso(3600), agents: {} }) });
  await context.refreshPresence();
  assert.equal(context.presenceStale(), true);
});
