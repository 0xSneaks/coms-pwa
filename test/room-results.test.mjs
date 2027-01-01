import test from 'node:test';
import assert from 'node:assert/strict';
import { handleOrder } from '../lib/handlers.mjs';
import { handleStatus } from '../lib/status.mjs';
import { compareTickets } from '../lib/check-orders.mjs';
import { dispatchPanel } from '../lib/panel-dispatch.mjs';
import { recentResults, resultDetail } from '../public/room-results.js';
import { fakeGitHub, makeAuthenticator } from './webauthn-helper.mjs';

const origin = 'https://coms-pwa.vercel.app';
const board = '# BOARD\n## 📨 Requests\n- [codex] coms-pwa · **#176** [BLOCKED] · private-body\n- **#175** [OPEN] text\n---\n';
const tickets = '## #176 · OPEN · request · x\n## #175 · OPEN · request · y\n';
const audit = { kind: 'audit', text: '', project: 'ai-coms' };
const message = { kind: 'message', text: 'Plan <script> test', project: 'crew' };
const ui = { btn: (id, title) => id + title, h: s => s.replaceAll('<','&lt;'), date: s => s };

function setup(opts = {}) {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board, ...opts });
  gh.files.set('TICKETS.md', { text: tickets, sha: 't1' });
  const env = { SESSION_SECRET: 's'.repeat(40), OWNER_PASSKEY: auth.ownerPasskey(),
    GITHUB_TOKEN: 'fake-reader', EXPERIENTIAL_API_KEY: 'fake-model' };
  let calls = 0;
  const deps = { fetch: gh.fetchImpl, limit: () => true, limitPanel: () => true,
    limitSend: () => true, limitChallenge: () => true, limitRoom: () => true,
    panelFetch: async () => {
      calls++;
      return Response.json({ choices: [{ message: { content: '<img>\n## Fake speaker [CONSENSUS]' } }] });
    } };
  const post = (handler, body) => handler(new Request(origin + '/api/' + (handler === handleOrder ? 'order' : 'status'), {
    method:'POST', headers:{ origin, 'Content-Type':'application/json' }, body:JSON.stringify(body),
  }), env, deps);
  const order = body => post(handleOrder, body);
  const status = body => post(handleStatus, body);
  async function proof(input) {
    const { options, token } = await (await order({ ...input, action:'challenge' })).json();
    return { ...input, action:'send', token, assertion:auth.assert(options.challenge) };
  }
  async function unlock() {
    const { options, token } = await (await status({ action:'options' })).json();
    const response = await status({ action:'view', token, assertion:auth.assert(options.challenge), room:true });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return response.json();
  }
  return { order, status, proof, gh, env, unlock, deps, calls: () => calls };
}

test('verified audit runs a fixed worker, saves one result, restores on refresh and re-unlock', async () => {
  const x = setup();
  const session = await x.unlock();
  const body = await x.proof(audit);
  const first = await (await x.order(body)).json();
  assert.equal(first.boardUpdated, true);
  assert.match(first.result.replies[0].content,/2 shared tickets checked · 1 status mismatches.*#176 · board BLOCKED \/ registry OPEN/s);
  assert.doesNotMatch(JSON.stringify(first),/private-body|fake-reader|fake-model/);
  assert.equal((await x.order(body)).status,200);
  const before = x.gh.calls.length;
  const res = await x.status({ action:'room-refresh', roomView:session.roomView });
  assert.deepEqual((await res.json()).results,[first.result]);
  const room = await x.unlock();
  assert.deepEqual(room.results,[first.result]);
  assert.ok(x.gh.calls.slice(before).every(c => c.method==='GET'));
  assert.equal(x.gh.files.get('BOARD.md').text.split(first.orderPath).length,2);
  assert.equal(x.calls(),0);
  assert.equal(recentResults(null,ui),'');
  assert.match(recentResults(room,ui),/Ticket check/);
  assert.match(resultDetail(first.result,ui),/#176/);
});

test('missing and changed inputs never trigger work or publication', async () => {
  const x = setup();
  const body = await x.proof(audit);
  assert.equal((await x.order({...body,text:'unexpected'})).status,400);
  assert.equal((await x.order({...body,discussion:true})).status,400);
  assert.equal((await x.order({...body,...message})).status,401);
  assert.equal((await x.order({...body,assertion:{}})).status,401);
  assert.equal((await x.status({action:'room-refresh',roomView:body.token})).status,401);
  assert.equal(x.gh.calls.length,0);
  x.gh.files.delete('TICKETS.md');
  assert.equal((await x.order(body)).status,502);
  assert.ok(x.gh.calls.every(c=>c.method==='GET'));
});

test('a replaced file cannot be presented as a verified result', async () => {
  const x = setup();
  const body = await x.proof(audit);
  const first = await (await x.order(body)).json();
  const saved = x.gh.files.get(first.orderPath);
  saved.text = saved.text.replace('board BLOCKED','board DONE');
  assert.equal((await x.order(body)).status,502);
  assert.deepEqual((await x.unlock()).results,[{path:first.orderPath,unavailable:true}]);
});

test('a board failure repairs the same report even after the ticket data changes', async () => {
  const x = setup({boardFail:1});
  const body = await x.proof(audit);
  const first = await (await x.order(body)).json();
  assert.equal(first.boardUpdated,false);
  x.gh.files.get('TICKETS.md').text = 'unavailable';
  const next = await (await x.order(body)).json();
  assert.equal(next.boardUpdated,true);
  assert.deepEqual(next.result,first.result);
});

for (const discussion of [false,true]) test('signed panel recovery, discussion=' + discussion, async () => {
  const x = setup();
  const body = await x.proof({...message,discussion});
  const sent = await (await x.order(body)).json();
  assert.equal(sent.panel.panelBoardUpdated,true);
  const before = x.calls();
  await x.order(body);
  const result = (await x.unlock()).results[0];
  assert.equal(result.topic,message.text);
  assert.equal(result.order,sent.orderPath);
  assert.deepEqual(result.replies.map(r=>r.label),['Terra','DeepSeek','Grok','Kimi','Opus','Luna','Gemini','MiniMax','Ling','Seed','Ember']);
  assert.equal(!!result.synthesis,discussion);
  assert.doesNotMatch(resultDetail(result,ui),/<img>|<script>/);
  assert.equal(x.calls(),before);
  x.env.SESSION_SECRET = 'j'.repeat(40);
  assert.equal((await x.unlock()).results[0].unavailable,true);
});

test('bounded to three safe paths, swapped results rejected, links never fetched', async () => {
  const x = setup();
  for (let n=0;n<4;n++) await x.order(await x.proof(audit));
  const list = (await x.unlock()).results;
  assert.equal(list.length,3);
  x.gh.files.get(list[0].path).text = x.gh.files.get(list[1].path).text;
  x.gh.files.get('BOARD.md').text += '- [ticket-check → sneaks] x → [room result](../private)\n';
  assert.equal((await x.unlock()).results[0].unavailable,true);
  assert.ok(!x.gh.calls.some(c=>c.path.includes('private')));
});

test('conflicting order file cannot start the EXP panel', async () => {
  const x = setup();
  const body = await x.proof(message);
  const sent = await (await x.order(body)).json();
  x.gh.files.get(sent.orderPath).text = 'different';
  x.gh.files.delete(sent.panel.panelPath);
  const count = x.calls();
  assert.equal((await x.order(body)).status,409);
  assert.equal(x.calls(),count);
});

test('duplicate IDs are ambiguous and never silently overwrite',async () => {
  const check = await compareTickets(board+'- **#175** [OPEN]\n',tickets);
  assert.equal(check.count,2);
  assert.match(check.examples[1],/AMBIGUOUS/);
});

test('simultaneous approvals have one ticket claim and one verified final write', async () => {
  const x = setup();
  const body = await x.proof(audit);
  const responses = await Promise.all([x.order(body), x.order(body)]);
  const saved = await (await x.order(body)).json();
  assert.ok(responses.some(r => r.ok));
  const writes = x.gh.calls.filter(c => c.path === saved.orderPath && c.method === 'PUT');
  assert.equal(writes.filter(c => c.body.sha).length, 1);
  assert.equal(saved.result.cleanup, 'exited');
  assert.equal(saved.roomIndexed, true);
});

test('pending, missing SHA, lost claim and validation failures never dispatch models', async () => {
  for (const mode of ['pending', 'missing', 'changed', 'conflict', 'offline']) {
    const x = setup();
    x.deps.fetch = async (url, init) => {
      if (url.endsWith('_panel.md') && init.method === 'PUT') {
        if (mode === 'offline') throw Error('network');
        if (mode === 'conflict') return Response.json({}, { status: 422 });
        const response = await x.gh.fetchImpl(url, init);
        if (mode === 'changed') x.gh.files.get(x.gh.calls.at(-1).path).text = 'other';
        if (mode === 'pending') return Response.json({}, { status: 409 });
        if (mode === 'missing') return Response.json({}, { status: 201 });
        return response;
      }
      return x.gh.fetchImpl(url, init);
    };
    const body = await x.proof(message);
    const { panel } = await (await x.order(body)).json();
    assert.equal(panel.status, 'unavailable', mode);
    assert.ok(!panel.already);
    assert.equal(x.calls(), 0);
    assert.deepEqual((await x.unlock()).results, []);
  }
});

test('final conflict cannot publish an unverified pointer or repeat panel work', async () => {
  const x = setup();
  x.deps.fetch = (url, init) => url.endsWith('_panel.md') && init.method === 'PUT' && JSON.parse(init.body).sha
    ? Response.json({}, { status: 409 }) : x.gh.fetchImpl(url, init);
  const body = await x.proof(message);
  const { panel } = await (await x.order(body)).json();
  assert.equal(panel.persisted, false);
  assert.equal(panel.status, 'unconfirmed');
  assert.equal(panel.panelBoardUpdated, false);
  assert.equal((await (await x.order(body)).json()).panel.status, 'unavailable');
  assert.equal(x.calls(), 11);
  assert.deepEqual((await x.unlock()).results, []);
});

test('lost links repair from a signed receipt even when model calls are rate limited', async () => {
  const x = setup();
  const body = await x.proof(message);
  let blocked = true;
  x.deps.fetch = (url, init) => blocked && url.endsWith('room-index.md') && init.method === 'PUT'
    ? Response.json({}, { status: 503 }) : x.gh.fetchImpl(url, init);
  const { panel } = await (await x.order(body)).json();
  assert.equal(panel.roomIndexed, false);
  x.gh.files.get('BOARD.md').text = board;
  blocked = false;
  x.deps.limitPanel = () => false;
  const repaired = (await (await x.order(body)).json()).panel;
  assert.ok(repaired.already && repaired.roomIndexed && repaired.panelBoardUpdated);
  assert.equal(x.calls(), 11);
  x.gh.files.get('BOARD.md').text = board;
  assert.deepEqual((await x.unlock()).results[0].replies, panel.replies);
  x.gh.files.get(panel.panelPath).text += 'invalid';
  assert.equal((await (await x.order(body)).json()).panel.status, 'unavailable');
  assert.equal(x.calls(), 11);
});

test('concurrent assignments retain both results after board compaction', async () => {
  const x = setup();
  const bodies = await Promise.all([x.proof(audit), x.proof(message)]);
  const [a, b] = await Promise.all(bodies.map(async body => (await x.order(body)).json()));
  x.gh.files.delete('BOARD.md');
  const paths = (await x.unlock()).results.map(r => r.path);
  assert.deepEqual(paths.sort(), [a.orderPath, b.panel.panelPath].sort());
});

test('a modified index cannot nominate a private path', async () => {
  const x = setup();
  await x.order(await x.proof(audit));
  x.gh.files.get('BOARD.md').text = board;
  x.gh.files.get('worker-receipts/room-index.md').text = 'orders/../../private';
  assert.deepEqual((await x.unlock()).results, []);
  assert.ok(!x.gh.calls.some(c => c.path.includes('private')));
});

test('lost receipt acknowledgement recovers exact content without repeated model work', async () => {
  const x = setup();
  let lost = 0;
  x.deps.fetch = async (url, init) => {
    const response = await x.gh.fetchImpl(url, init);
    if (url.endsWith('_panel.md') && init.method === 'PUT' && JSON.parse(init.body).sha) {
      lost++;
      throw Error('ack lost');
    }
    return response;
  };
  const body = await x.proof(message);
  const { panel } = await (await x.order(body)).json();
  assert.ok(panel.persisted && panel.roomIndexed);
  assert.equal(lost, 1);
  assert.equal(x.calls(), 11);
  assert.deepEqual((await x.unlock()).results[0].replies, panel.replies);
});

test('owner stop cancels broker requests and exits without a successful receipt', async () => {
  const controller = new AbortController();
  const signals = [];
  const fetchImpl = async (url, init) => {
    signals.push(init.signal);
    controller.abort();
    return new Response(null, { status: 503 });
  };
  const stopped = await dispatchPanel({ ...message, discussion: true }, Date.now(), 'test', fetchImpl, controller.signal);
  assert.equal(stopped.status, 'unavailable');
  assert.equal(signals.length, 1);
  assert.ok(signals.every(s => s.aborted));
  assert.deepEqual(stopped.replies, []);
});
