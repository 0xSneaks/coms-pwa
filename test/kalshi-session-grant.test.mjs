// Session/schedule grant: Face ID -> Ed25519 signature over the exact grant
// the kalshi-trader CLI verifies. Amounts are Sneaks's parameters.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import {
  cleanGrant, handleKalshiSessionGrant, sessionGrantMessage
} from '../lib/kalshi-session-grant.mjs';
import { loadApproverKey } from '../lib/kalshi-approve.mjs';
import { fakeGitHub, makeAuthenticator } from './webauthn-helper.mjs';

const ORIGIN = 'https://coms-pwa.vercel.app';
const NOW = Date.parse('2026-12-12T11:00:00Z');
const NOW_S = Math.floor(NOW / 1000);
const allow = () => true;

function testSeed() {
  const { privateKey } = generateKeyPairSync('ed25519');
  const der = privateKey.export({ format: 'der', type: 'pkcs8' });
  return der.subarray(der.length - 32).toString('base64');
}
const post = (body) => new Request(`${ORIGIN}/api/kalshi-session-grant`, {
  method: 'POST',
  headers: { Origin: ORIGIN, 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
  body: JSON.stringify(body)
});
function setup() {
  const auth = makeAuthenticator();
  const gh = fakeGitHub({ board: '# BOARD\n' });
  const seed = testSeed();
  const env = { SESSION_SECRET: 's'.repeat(40), GITHUB_TOKEN: 'gh-test-value',
    OWNER_PASSKEY: auth.ownerPasskey(), KALSHI_APPROVER_PRIVATE_KEY_B64: seed };
  const deps = { fetch: gh.fetchImpl, now: NOW, limitGrant: allow };
  const call = async (body) => {
    const r = await handleKalshiSessionGrant(post(body), env, deps);
    return { status: r.status, body: await r.json() };
  };
  return { auth, gh, call, seed };
}
const PARAMS = {
  not_before_unix: NOW_S, expires_unix: NOW_S + 7200,
  max_order_usd: '7.50', session_cap_usd: '13.00', max_open_orders: null,
  trailing: { arm_profit_pct: '50', pullback_cents: '10' }
};

test('canonical message matches Python json.dumps shape', () => {
  const grant = {
    version: 1, grant_id: 'g1', env: 'prod', issued_unix: 1,
    not_before_unix: 2, expires_unix: 3, max_order_usd: '7.50',
    session_cap_usd: '13.00', max_open_orders: null,
    trailing: { arm_profit_pct: '50', pullback_cents: '10' }
  };
  assert.equal(sessionGrantMessage(grant),
    'kalshi-session-grant:v1:{"env":"prod","expires_unix":3,"grant_id":"g1","issued_unix":1,"max_open_orders":null,"max_order_usd":"7.50","not_before_unix":2,"session_cap_usd":"13.00","trailing":{"arm_profit_pct":"50","pullback_cents":"10"},"version":1}');
});

test('scheduled future window is accepted as parameters', () => {
  const g = cleanGrant({ ...PARAMS, not_before_unix: NOW_S + 86400 - 7200, expires_unix: NOW_S + 86400 }, NOW_S);
  assert.equal(g.not_before_unix, NOW_S + 79200);
});

test('Face ID -> signed grant drop that verifies', async () => {
  const s = setup();
  const o = await s.call({ action: 'options', grant: PARAMS });
  assert.equal(o.status, 200, JSON.stringify(o.body));
  const r = await s.call({
    action: 'grant', grant: o.body.grant, token: o.body.token,
    assertion: s.auth.assert(o.body.options.challenge)
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const pub = createPublicKey(loadApproverKey(s.seed));
  assert.ok(verify(null, Buffer.from(sessionGrantMessage(r.body.grant)), pub,
    Buffer.from(r.body.signature_b64, 'base64')));
  assert.equal(r.body.grant.session_cap_usd, '13.00');
  assert.ok(s.gh.files.get(r.body.dropPath));
});

test('tampered amounts after Face ID request are refused', async () => {
  const s = setup();
  const o = await s.call({ action: 'options', grant: PARAMS });
  const tampered = { ...o.body.grant, session_cap_usd: '999.00' };
  const r = await s.call({
    action: 'grant', grant: tampered, token: o.body.token,
    assertion: s.auth.assert(o.body.options.challenge)
  });
  assert.equal(r.status, 409);
});

test('over-ceiling per-order amount is not signed', async () => {
  const s = setup();
  const r = await s.call({ action: 'options', grant: { ...PARAMS, max_order_usd: '99.00' } });
  assert.equal(r.status, 400);
});

test('over-ceiling session cap is not signed (F3)', async () => {
  const s = setup();
  const r = await s.call({ action: 'options', grant: { ...PARAMS, session_cap_usd: '99.00' } });
  assert.equal(r.status, 400);
});
