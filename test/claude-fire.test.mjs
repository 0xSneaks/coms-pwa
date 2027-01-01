import test from 'node:test';
import assert from 'node:assert/strict';
import { handleOrder } from '../lib/handlers.mjs';
import { fireClaude } from '../lib/claude-fire.mjs';
import { fakeGitHub, makeAuthenticator } from './webauthn-helper.mjs';

const origin = 'https://coms-pwa.vercel.app';
const endpoint = 'https://api.anthropic.com/v1/claude_code/routines/trig_01EXAMPLE/fire';
const config = { CLAUDE_FIRE_URL: endpoint, CLAUDE_FIRE_TOKEN: 'fixture-only' };

async function setup(options = {}, reply = () => Response.json({ private: 'session-url' })) {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board: '# BOARD\n## 📨 Requests\n---\n', ...options });
  const env = { ...config, SESSION_SECRET:'x'.repeat(40), OWNER_PASSKEY:auth.ownerPasskey(), GITHUB_TOKEN:'fixture' };
  const calls = [];
  const input = { kind:'message', text:'private test message', project:'general' };
  const post = body => handleOrder(new Request(origin + '/api/order', {
    method:'POST', headers:{ origin, 'Content-Type':'application/json' }, body:JSON.stringify(body)
  }), env, {
    fetch:gh.fetchImpl, limitPanel:()=>false, limitChallenge:()=>true, limitSend:()=>true,
    claudeFetch(url, init) {
      calls.push({ url, init, board:gh.files.get('BOARD.md').text, paths:[...gh.files.keys()] });
      return reply();
    }
  });
  const { options:challenge, token } = await (await post({ ...input, action:'challenge' })).json();
  const payload = { ...input, token, assertion:auth.assert(challenge.challenge), action:'send' };
  return { calls, send: changes => post({ ...payload, ...changes }) };
}

test('one ID-only wake after both writes, including stale board SHA recovery', async () => {
  const { calls, send } = await setup({ boardConflicts:1 });
  assert.equal(calls.length,0);
  assert.equal((await send({ text:'changed' })).status,401);
  assert.equal(calls.length,0);
  const saved = await (await send()).json();
  assert.equal(saved.boardUpdated,true);
  assert.doesNotMatch(JSON.stringify(saved),/fixture-only|session-url/);
  await send();
  assert.equal(calls.length,1);
  const { url, init, board, paths } = calls[0];
  assert.ok(paths.includes(saved.orderPath) && board.includes(saved.orderPath));
  const id = saved.orderPath.match(/([a-f0-9]{12})[.]md$/)[1];
  assert.equal(url,endpoint);
  assert.equal(init.method,'POST');
  assert.equal(init.redirect,'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual(JSON.parse(init.body),{ text:id });
  assert.deepEqual(init.headers,{
    Authorization:'Bearer fixture-only', 'anthropic-version':'2023-06-01',
    'anthropic-beta':'experimental-cc-routine-2026-04-01', 'Content-Type':'application/json'
  });
});

test('no wake on board failure, repair or replay', async () => {
  const { calls, send } = await setup({ boardFail:1 });
  assert.equal((await (await send()).json()).boardUpdated,false);
  assert.equal((await (await send()).json()).repaired,true);
  await send();
  assert.equal(calls.length,0);
});

test('missing configuration, malformed IDs and off-origin URLs never make a request', async () => {
  let count = 0;
  const mock = () => { count++; };
  for (const env of [{}, { CLAUDE_FIRE_URL:endpoint }, { CLAUDE_FIRE_TOKEN:'dummy' },
    { ...config, CLAUDE_FIRE_URL:endpoint.replace('.com/', '.com.example.org/') },
    { ...config, CLAUDE_FIRE_URL:endpoint+'?redirect=1' }])
    await fireClaude(env,'890f7b99a34d',mock);
  await fireClaude(config,'not an order',mock);
  assert.equal(count,0);
});

test('timeouts and upstream failures cannot fail an order or leak details', async () => {
  for (const fail of [() => { throw Error('fixture-only'); }, () => new Response('session-url',{status:429})]) {
    const { calls, send } = await setup({},fail);
    const res = await send();
    assert.equal(res.status,200);
    const saved = await res.json();
    assert.equal(saved.boardUpdated,true);
    assert.doesNotMatch(JSON.stringify(saved),/fixture-only|session-url/);
    assert.equal(calls.length,1);
  }
});
