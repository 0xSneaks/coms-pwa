import test from 'node:test';
import assert from 'node:assert/strict';
import { boardChats } from '../public/room-results.js';
import { parseBoardConversation } from '../lib/status.mjs';
import { handleOrder } from '../lib/handlers.mjs';
import { fakeGitHub, makeAuthenticator } from './webauthn-helper.mjs';

const board = '# BOARD\n## 📨 Requests\n- [muse → all] general · CHAT abcdef123456 2026-12-31T19:00:00Z · Received\n---\n';
test('board chat keeps project scope and self-reported identity', () => {
  const messages = parseBoardConversation(board);
  assert.equal(boardChats(messages, 'general')[0].boardAuthor, 'muse');
  assert.deepEqual(boardChats(messages, 'other'), []);
  assert.deepEqual(boardChats(['[muse → all] general · DONE'], 'general'), []);
});

for (const discussion of [false,true]) test('verified stream before completion, discussion=' + discussion, async () => {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({board});
  const env = {SESSION_SECRET:'x'.repeat(40),OWNER_PASSKEY:auth.ownerPasskey(),GITHUB_TOKEN:'fake',EXPERIENTIAL_API_KEY:'test'};
  const origin = 'https://coms-pwa.vercel.app';
  const input = {kind:'message',text:'hello',project:'general',discussion};
  let release, calls=0;
  const hold = new Promise(resolve => {release=resolve});
  function send(body) {
    return handleOrder(new Request(origin+'/api/order',{method:'POST',headers:{origin,'Content-Type':'application/json',accept:'application/x-ndjson'},body:JSON.stringify(body)}),env,{
      fetch:gh.fetchImpl, panelFetch:async () => {
        if (++calls > 1) await hold;
        return Response.json({choices:[{message:{content:'hello [CONSENSUS]'}}]});
      }
    });
  }
  const {options,token}=await (await send({...input,action:'challenge'})).json();
  const payload={...input,action:'send',token,assertion:auth.assert(options.challenge)};
  assert.equal((await send({...payload,text:'changed'})).status,401);
  assert.equal(calls,0);
  const response=await send(payload);
  assert.match(response.headers.get('cache-control'),/no-store/);
  const reader=response.body.getReader();
  const next=async()=>JSON.parse(new TextDecoder().decode((await reader.read()).value));
  assert.ok((await next()).saved.orderPath);
  try { assert.match((await next()).reply.content,/hello/); } finally { release(); }
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  assert.ok((await next()).reply);
  const {result}=await next();
  assert.equal(result.panel.persisted,true);
  assert.equal(result.panel.replies.length,11);
  assert.equal((await reader.read()).done,true);
});
