// #176 EXP live panel: mocked EXP + GitHub, no live calls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { askPanel, buildPanelFile, panelKey, panelPath, writePanel, OPENAI_MODELS } from '../lib/exp-panel.mjs';
import { handleOrder } from '../lib/handlers.mjs';
import { fakeGitHub, makeAuthenticator } from './webauthn-helper.mjs';

const ORIGIN = 'https://coms-pwa.vercel.app';
const NOW = Date.parse('2026-12-29T18:00:00Z');
const BOARD = '# BOARD\n\n## 📨 Requests\n\n- [muse → all] p · a · OPEN · 2026-12-29 → [note](handoffs/x.md)\n\n---\n\n## 📬 Latest handoffs\n';

const expFetch = (failModel) => async (url, init) => {
  const body = JSON.parse(init.body);
  assert.equal(init.headers.Authorization, 'Bearer test-exp-key');
  assert.equal(body.max_tokens, 400);
  if (body.model === failModel) return new Response('{}', { status: 500 });
  return new Response(JSON.stringify({ choices: [{ message: { content: `reply from ${body.model}` } }] }), { status: 200 });
};

test('panel: no key -> unavailable, no fake replies', async () => {
  const r = await askPanel({ key: '', text: 'hi', project: 'general' });
  assert.equal(r.status, 'unavailable');
  assert.deepEqual(r.replies, []);
  assert.equal(panelKey({}), '');
  assert.equal(panelKey({ EXPERIENTIAL_GATEWAY_KEY: 'g' }), 'g');
  assert.equal(panelKey({ EXPERIENTIAL_API_KEY: 'a', EXPERIENTIAL_GATEWAY_KEY: 'g' }), 'a');
});

test('panel: eleven models in parallel, partial failure tolerated', async () => {
  const ok = await askPanel({ fetchImpl: expFetch(), key: 'test-exp-key', text: 'hi crew', project: 'general', now: NOW });
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.replies.map((r) => r.label), ['Terra', 'DeepSeek', 'Grok', 'Kimi', 'Opus', 'Luna', 'Gemini', 'MiniMax', 'Ling', 'Seed', 'Ember']);
  const partial = await askPanel({ fetchImpl: expFetch('grok-4.5'), key: 'test-exp-key', text: 'hi', project: 'general', now: NOW });
  assert.equal(partial.status, 'partial');
  assert.equal(partial.replies.length, 10);
  const down = await askPanel({ fetchImpl: async () => { throw new Error('down'); }, key: 'k', text: 'hi', project: 'general' });
  assert.equal(down.status, 'unavailable');
  assert.deepEqual(down.replies, []);
});

test('panel write: create-only file + one board line, idempotent', async () => {
  const gh = fakeGitHub({ board: BOARD });
  const order = { path: 'orders/2026-12-29_1300_abcdef123456.md' };
  const panel = buildPanelFile({
    order, input: { project: 'general' },
    replies: [{ model: 'gpt-6.1-terra', label: 'Terra', content: 'hello', at: new Date(NOW).toISOString() }],
    when: { date: '2026-12-29', time: '13:00' },
  });
  assert.equal(panel.path, panelPath(order.path));
  const first = await writePanel({ fetchImpl: gh.fetchImpl, token: 't', repo: '0xSneaks/ai-coms', panel });
  assert.equal(first.panelBoardUpdated, true);
  const second = await writePanel({ fetchImpl: gh.fetchImpl, token: 't', repo: '0xSneaks/ai-coms', panel });
  assert.equal(second.already, true);
  const board = gh.files.get('BOARD.md').text;
  assert.equal(board.split(panel.path).length - 1, 1);
  assert.match(board, /\[exp-panel → sneaks\] general · LIVE replies: Terra · DONE · 2026-12-29 13:00 ET/);
  assert.match(gh.files.get(panel.path).text, /poke-only/);
});

test('handler: message post returns panel replies; replay does not double-post', async () => {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board: BOARD });
  const env = {
    SESSION_SECRET: 's'.repeat(40), GITHUB_TOKEN: 'gh-test', OWNER_PASSKEY: auth.ownerPasskey(),
    EXPERIENTIAL_API_KEY: 'test-exp-key',
  };
  const deps = { fetch: gh.fetchImpl, panelFetch: expFetch(), now: NOW, limitChallenge: () => true, limitSend: () => true, limitPanel: () => true };
  const post = (body) => handleOrder(new Request(`${ORIGIN}/api/order`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(body),
  }), env, deps).then(async (r) => ({ status: r.status, body: await r.json() }));
  const input = { kind: 'message', text: 'crew, live test', project: 'general' };
  const c = await post({ action: 'challenge', ...input });
  const sendBody = { action: 'send', token: c.body.token, assertion: auth.assert(c.body.options.challenge), ...input };
  const r = await post(sendBody);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.panel.status, 'ok');
  assert.equal(r.body.panel.replies.length, 11);
  assert.ok(!JSON.stringify(r.body).includes('test-exp-key'));
  const replay = await post(sendBody);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.panel.already, true);
  const board = gh.files.get('BOARD.md').text;
  assert.equal(board.split('_panel.md').length - 1, 1);
  assert.equal([...gh.files.keys()].filter((k) => k.endsWith('_panel.md')).length, 1);
});

test('handler: panel rate limit -> unavailable, message still posts', async () => {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board: BOARD });
  const env = { SESSION_SECRET: 's'.repeat(40), GITHUB_TOKEN: 'gh-test', OWNER_PASSKEY: auth.ownerPasskey(), EXPERIENTIAL_API_KEY: 'test-exp-key' };
  const deps = { fetch: gh.fetchImpl, panelFetch: expFetch(), now: NOW, limitChallenge: () => true, limitSend: () => true, limitPanel: () => false };
  const post = (body) => handleOrder(new Request(`${ORIGIN}/api/order`, {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(body),
  }), env, deps).then(async (r) => ({ status: r.status, body: await r.json() }));
  const input = { kind: 'message', text: 'hi', project: 'general' };
  const c = await post({ action: 'challenge', ...input });
  const r = await post({ action: 'send', token: c.body.token, assertion: auth.assert(c.body.options.challenge), ...input });
  assert.equal(r.status, 200);
  assert.equal(r.body.panel.status, 'unavailable');
  assert.deepEqual(r.body.panel.replies, []);
});

// ---- Discussion mode ----
import { buildDiscussionFile, DISCUSSION_MAX_MESSAGES, runDiscussion } from '../lib/exp-panel.mjs';
import { cleanInput, orderHash } from '../lib/order.mjs';

const discFetch = (reply) => {
  const calls = [];
  const fn = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(body);
    const content = typeof reply === 'function' ? reply(body, calls.length) : reply;
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  };
  fn.calls = calls;
  return fn;
};

test('discussion toggle parsing: checkbox, phrase, hash-bound', () => {
  assert.equal(cleanInput({ kind: 'message', text: 'topic', discussion: true }).discussion, true);
  assert.equal(cleanInput({ kind: 'message', text: 'discussion mode: rain?' }).discussion, true);
  assert.equal(cleanInput({ kind: 'message', text: 'plain' }).discussion, false);
  assert.throws(() => cleanInput({ kind: 'message', text: 'x', discussion: 'yes' }));
  assert.notEqual(
    orderHash({ kind: 'message', text: 'x', project: 'general', discussion: true }),
    orderHash({ kind: 'message', text: 'x', project: 'general', discussion: false }));
});

test('discussion: hard cap 3 rounds x 11 + synthesis, prior rounds visible', async () => {
  const f = discFetch((b) => `take from ${b.model}`);
  const r = await runDiscussion({ fetchImpl: f, key: 'k', text: 'rain?', project: 'general', now: NOW, rounds: 99 });
  assert.equal(r.status, 'ok');
  assert.equal(r.rounds, 3);
  assert.equal(r.replies.length, 33); // 3 rounds x 11 seats; the 36 ceiling only fills with the OpenAI seat
  assert.equal(r.stopped, 'cap');
  assert.ok(r.synthesis?.content);
  assert.equal(f.calls.length, 34); // 33 + synthesis, never more
  assert.match(f.calls[11].messages[0].content, /Discussion so far/);
  assert.match(f.calls[11].messages[0].content, /round 2 of 3/);
});

test('discussion: consensus auto-stops after round 1', async () => {
  const f = discFetch('agreed [CONSENSUS]');
  const r = await runDiscussion({ fetchImpl: f, key: 'k', text: 'x', project: 'general', now: NOW });
  assert.equal(r.stopped, 'consensus');
  assert.equal(r.rounds, 1);
  assert.equal(r.replies.length, 11);
});

test('discussion: owner stop halts before next round, no synthesis spend', async () => {
  const f = discFetch('take');
  let checks = 0;
  const r = await runDiscussion({ fetchImpl: f, key: 'k', text: 'x', project: 'general', now: NOW, shouldStop: () => ++checks > 1 });
  assert.equal(r.stopped, 'owner');
  assert.equal(r.rounds, 1);
  assert.equal(r.synthesis, null);
});

test('discussion: no key -> unavailable, zero calls', async () => {
  const f = discFetch('x');
  const r = await runDiscussion({ fetchImpl: f, key: '', text: 'x', project: 'general' });
  assert.equal(r.status, 'unavailable');
  assert.equal(f.calls.length, 0);
});

test('handler: discussion post persists state; replay spends zero EXP', async () => {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board: BOARD });
  const f = discFetch('discussing');
  const env = { SESSION_SECRET: 's'.repeat(40), GITHUB_TOKEN: 'gh-test', OWNER_PASSKEY: auth.ownerPasskey(), EXPERIENTIAL_API_KEY: 'test-exp-key' };
  const deps = { fetch: gh.fetchImpl, panelFetch: f, now: NOW, limitChallenge: () => true, limitSend: () => true, limitPanel: () => true, limitDiscussion: () => true };
  const post = (body) => handleOrder(new Request(`${ORIGIN}/api/order`, {
    method: 'POST', headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
    body: JSON.stringify(body),
  }), env, deps).then(async (r) => ({ status: r.status, body: await r.json() }));
  const input = { kind: 'message', text: 'discussion mode: best rain leg?', project: 'general', discussion: true };
  const c = await post({ action: 'challenge', ...input });
  const sendBody = { action: 'send', token: c.body.token, assertion: auth.assert(c.body.options.challenge), ...input };
  const r = await post(sendBody);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.panel.mode, 'discussion');
  assert.equal(r.body.panel.replies.length, 33);
  assert.ok(r.body.panel.synthesis);
  const panelFile = [...gh.files.entries()].find(([k]) => k.endsWith('_panel.md'))[1].text;
  assert.match(panelFile, /Discussion mode/);
  assert.match(panelFile, /rounds 3\/3/);
  assert.match(panelFile, /poke-only/);
  assert.match(gh.files.get('BOARD.md').text, /DISCUSSION 3 rounds/);
  const callsAfterFirst = f.calls.length;
  const replay = await post(sendBody);
  assert.equal(replay.status, 200);
  assert.equal(replay.body.panel.already, true);
  assert.equal(f.calls.length, callsAfterFirst); // zero new EXP spend
});

test('panel: OpenAI seat joins when passed as extraModels', async () => {
  const f = expFetch();
  const r = await askPanel({ fetchImpl: f, key: 'test-exp-key', text: 'hi', project: 'p', now: 0, extraModels: OPENAI_MODELS });
  assert.equal(r.status, 'ok');
  assert.equal(r.replies.length, 12);
  assert.equal(r.replies.at(-1).label, 'ChatGPT');
  assert.equal(r.replies.at(-1).model, 'gpt-5.5');
});
