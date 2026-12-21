import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

test('Crew Room distinguishes history, missing records and failed refreshes', async () => {
  const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
  const element = () => ({
    dataset: {}, children: [], append(...items) { this.children.push(...items); },
    replaceChildren() { this.children = []; }, setAttribute() {}, querySelector() { return this; }
  });
  const nodes = {};
  const $ = id => nodes[id] ??= element();
  const crew = ['a','b','c'].map(agent => ({ ...element(), dataset: { agent, name: agent } }));
  const context = vm.createContext({ $, members: () => crew, AbortSignal, document: { createElement: element } });
  vm.runInContext(app.slice(app.indexOf('let crewSize'), app.indexOf('function startPresence')), context);
  const iso = seconds => new Date(Date.now() - seconds * 1000).toISOString();
  const data = { generatedAt: iso(1), agents: {
    a: { source: 'board', lastSeen: iso(120), claim: 'Review' },
    b: { source: 'claim', lastSeen: iso(86400), state: 'active' }
  }};
  context.fetch = async () => ({ ok: true, json: async () => data });
  await context.refreshPresence();
  assert.match($('#activity').textContent, /1 with records in 1h · 1 with claims · 1 unknown/);
  assert.equal(crew[1].dataset.presence, 'history');
  assert.equal(crew[2].textContent, 'Unknown');
  assert.equal($('#mission').children[0].children[1].children[0].textContent, 'a · Review');
  context.fetch = async () => ({ ok: false });
  await context.refreshPresence();
  assert.match($('#activity').textContent, /^Stale snapshot/);
  assert.equal(crew[0].dataset.presence, 'unknown');
  assert.match(crew[0].textContent, /board/);
});
