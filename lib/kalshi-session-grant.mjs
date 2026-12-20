// Kalshi session/schedule grant: Face ID once -> Ed25519-signed grant the
// operator can't forge. Sneaks picks EVERY amount at grant time (per-order
// cap, session cap, start/end window, optional trailing-stop parameters);
// nothing about his limit is hard-coded. Code HARD_* ceilings mirror
// kalshi-trader config.py only as safety ceilings: the CLI enforces
// effective cap = min(grant, ceiling).
//
// POST /api/kalshi-session-grant
//   {action:"options", grant:{...params Sneaks picked...}}
//        -> {options, token, summary}
//   {action:"grant", grant, token, assertion}
//        -> owner Face ID verified, grant re-hashed and matched to the
//           token, then signs kalshi-session-grant:v1:<canonical grant>
//        -> {grant, signature_b64, dropPath}
// Drop: ai-coms approvals/kalshi/session-grant-<grant_id>.json
// Operator copies it to ~/.config/kalshi/session-grant.json. The grant is
// not a secret; the signature + window + caps are the authorisation, and
// the CLI's STOP kill switch still freezes everything instantly.
//
// Canonical JSON must match kalshi-trader gates.session_grant_message:
// json.dumps(grant, sort_keys=True, separators=(",", ":")) with decimal
// amounts as strings and unix times as integers.
import { createHash, sign as edSign, randomUUID } from 'node:crypto';
import {
  generateAuthenticationOptions, verifyAuthenticationResponse
} from '@simplewebauthn/server';
import { signToken, verifyToken } from './challenge-token.mjs';
import { config, json, makeLimiter } from './handlers.mjs';
import { GitHubError } from './order.mjs';
import { loadApproverKey } from './kalshi-approve.mjs';

const MAX_BODY = 8 * 1024;
const PURPOSE = 'kalshi-session-grant';
// Safety ceilings only (mirror kalshi-trader HARD_*). Grant values are
// Sneaks's parameters and may be anything at or below these.
export const HARD_MAX_ORDER_USD = 25;
export const HARD_MAX_SESSION_USD = 25; // F3 (second review 2026-12-20): session cap had NO ceiling here or in the Python verifier; mirrors HARD_MAX_SESSION_USD in kalshi-trader config.py
export const HARD_MAX_WINDOW_S = 24 * 3600; // a grant window, not a limit on Sneaks: re-grant for longer
const API = 'https://api.github.com';
const limits = { grant: makeLimiter(20, 10 * 60e3) };
const DEC = /^(?:0|[1-9][0-9]{0,6})(?:\.[0-9]{1,2})?$/;

export class GrantError extends Error {}

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

export function sessionGrantMessage(grant) {
  return `kalshi-session-grant:v1:${canonical(grant)}`;
}

export function grantHash(grant) {
  return createHash('sha256').update(sessionGrantMessage(grant), 'utf8').digest('hex');
}

// Validate + copy only known fields. Amounts stay decimal strings exactly
// as Sneaks entered them; times are integer unix seconds he picked
// (immediate session: not_before = now; schedule: a future window).
export function cleanGrant(raw, nowUnix) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new GrantError('grant must be an object');
  const want = 'expires_unix,max_open_orders,max_order_usd,not_before_unix,session_cap_usd,trailing';
  if (Object.keys(raw).sort().join(',') !== want) throw new GrantError(`grant must have exactly: ${want}`);
  const dec = (v, name) => {
    if (typeof v !== 'string' || !DEC.test(v) || Number(v) <= 0) throw new GrantError(`${name} must be a positive decimal string`);
    return v;
  };
  const maxOrder = dec(raw.max_order_usd, 'max_order_usd');
  const sessionCap = dec(raw.session_cap_usd, 'session_cap_usd');
  if (Number(maxOrder) > HARD_MAX_ORDER_USD) throw new GrantError(`max_order_usd is over the $${HARD_MAX_ORDER_USD} code ceiling; not signing`);
  if (Number(sessionCap) > HARD_MAX_SESSION_USD) throw new GrantError(`session_cap_usd is over the $${HARD_MAX_SESSION_USD} code ceiling; not signing`);
  if (!Number.isInteger(raw.not_before_unix) || !Number.isInteger(raw.expires_unix)) throw new GrantError('window times must be integer unix seconds');
  if (raw.expires_unix <= raw.not_before_unix) throw new GrantError('expires_unix must be after not_before_unix');
  if (raw.expires_unix - raw.not_before_unix > HARD_MAX_WINDOW_S) throw new GrantError('grant window over 24h; split it or re-grant');
  if (raw.expires_unix <= nowUnix) throw new GrantError('grant already expired');
  if (raw.max_open_orders !== null && (!Number.isInteger(raw.max_open_orders) || raw.max_open_orders <= 0)) {
    throw new GrantError('max_open_orders must be a positive integer or null');
  }
  let trailing = null;
  if (raw.trailing !== null) {
    const t = raw.trailing;
    if (!t || typeof t !== 'object' || Array.isArray(t)) throw new GrantError('trailing must be an object or null');
    const keys = Object.keys(t).sort().join(',');
    if (keys !== 'arm_profit_pct,pullback_cents' && keys !== 'arm_profit_pct,floor_profit_pct,pullback_cents') {
      throw new GrantError('trailing must have arm_profit_pct and pullback_cents (floor_profit_pct optional)');
    }
    trailing = {
      arm_profit_pct: dec(t.arm_profit_pct, 'trailing.arm_profit_pct'),
      pullback_cents: dec(t.pullback_cents, 'trailing.pullback_cents'),
      ...(t.floor_profit_pct !== undefined ? { floor_profit_pct: dec(t.floor_profit_pct, 'trailing.floor_profit_pct') } : {})
    };
  }
  return {
    version: 1,
    grant_id: randomUUID(),
    env: 'prod',
    issued_unix: nowUnix,
    not_before_unix: raw.not_before_unix,
    expires_unix: raw.expires_unix,
    max_order_usd: maxOrder,
    session_cap_usd: sessionCap,
    max_open_orders: raw.max_open_orders,
    trailing
  };
}

export function summaryOf(grant) {
  const when = (u) => new Date(u * 1000).toISOString();
  return {
    what: `SESSION GRANT $${grant.session_cap_usd} total, $${grant.max_order_usd} max per order`,
    window: `${when(grant.not_before_unix)} -> ${when(grant.expires_unix)}`,
    trailing: grant.trailing
      ? `arm +${grant.trailing.arm_profit_pct}%, trail ${grant.trailing.pullback_cents}c`
      : 'none',
    grant_id: grant.grant_id
  };
}

async function readJson(request, cfg) {
  if (request.method !== 'POST') return { error: json(405, { error: 'POST only' }) };
  if (request.headers.get('origin') !== cfg.origin) return { error: json(403, { error: 'wrong origin' }) };
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return { error: json(403, { error: 'cross-site request refused' }) };
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
    return { error: json(415, { error: 'send JSON' }) };
  }
  // F8: refuse an oversized declared body before buffering it whole.
  const declared = Number(request.headers.get('content-length') || 0);
  if (declared > MAX_BODY) return { error: json(413, { error: 'body too large' }) };
  const raw = await request.text();
  if (raw.length > MAX_BODY) return { error: json(413, { error: 'body too large' }) };
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return { body };
  } catch { return { error: json(400, { error: 'bad JSON' }) }; }
}

async function writeDrop(fetchImpl, token, repo, grant, drop) {
  const path = `approvals/kalshi/session-grant-${grant.grant_id}.json`;
  const res = await fetchImpl(`${API}/repos/${repo}/contents/${path}`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'coms-pwa', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: `kalshi: owner Face ID session grant ${grant.grant_id.slice(0, 8)}`,
      content: Buffer.from(JSON.stringify(drop, null, 2) + '\n').toString('base64')
    })
  });
  if (res.status === 201) return path;
  if (res.status === 422) throw new GitHubError(409, 'this grant already exists; make a fresh one');
  throw new GitHubError(502, 'could not save the grant to the board');
}

export async function handleKalshiSessionGrant(request, env, deps = {}) {
  const cfg = config(env);
  const now = deps.now ?? Date.now();
  const nowUnix = Math.floor(now / 1000);
  const fetchImpl = deps.fetch ?? fetch;
  const { body, error } = await readJson(request, cfg);
  if (error) return error;
  if (!cfg.owner || cfg.secret.length < 32 || !cfg.token || !env.KALSHI_APPROVER_PRIVATE_KEY_B64) {
    return json(503, { error: 'Kalshi grants are not set up yet (passkey, SESSION_SECRET, GITHUB_TOKEN, approver key)' });
  }
  let grant;
  let revalidationError = null;
  try {
    // On grant action, the exact grant from options comes back (with its
    // grant_id/issued_unix); validate shape without minting a new id.
    grant = body.action === 'grant' && body.grant && body.grant.grant_id
      ? body.grant
      : cleanGrant(body.grant, nowUnix);
    if (body.action === 'grant') {
      // F9: re-validate EVERY user-picked field, not only max_order_usd.
      // Errors are deferred, not thrown: a tampered grant must reach the
      // challenge token's hash check below and refuse 409 (changed since
      // Face ID), while a grant the options step genuinely issued that
      // no longer validates (e.g. window lapsed) refuses 400 after the
      // token check.
      try {
        const check = cleanGrant({
          not_before_unix: grant.not_before_unix, expires_unix: grant.expires_unix,
          max_order_usd: grant.max_order_usd, session_cap_usd: grant.session_cap_usd,
          max_open_orders: grant.max_open_orders, trailing: grant.trailing
        }, nowUnix);
        for (const f of ['not_before_unix', 'expires_unix', 'max_order_usd', 'session_cap_usd', 'max_open_orders']) {
          if (check[f] !== grant[f]) throw new GrantError('grant changed');
        }
        if (canonical(check.trailing) !== canonical(grant.trailing ?? null)) throw new GrantError('grant changed');
      } catch (e) { revalidationError = e; }
    }
  } catch (e) {
    return json(400, { error: e instanceof GrantError ? e.message : 'bad grant' });
  }
  const hash = grantHash(grant);
  if (!(deps.limitGrant ?? limits.grant)(now)) return json(429, { error: 'too many tries; wait a few minutes' });

  if (body.action === 'options') {
    const options = await generateAuthenticationOptions({
      rpID: cfg.rpID, userVerification: 'required', timeout: 120000,
      allowCredentials: [{ id: cfg.owner.id, transports: cfg.owner.transports }]
    });
    return json(200, {
      options, grant, summary: summaryOf(grant),
      token: signToken(cfg.secret, { purpose: PURPOSE, challenge: options.challenge, bind: hash, now })
    });
  }
  if (body.action !== 'grant') return json(400, { error: 'unknown action' });

  let t;
  try { t = verifyToken(cfg.secret, body.token, { purpose: PURPOSE, now }); } catch (e) { return json(401, { error: `challenge ${e.message}` }); }
  if (t.b !== hash) return json(409, { error: 'grant changed since Face ID was requested' });
  if (revalidationError) return json(400, { error: revalidationError instanceof GrantError ? revalidationError.message : 'bad grant' });
  const assertion = body.assertion;
  if (!assertion || assertion.id !== cfg.owner.id) return json(401, { error: 'not the owner passkey' });
  let result;
  try {
    result = await verifyAuthenticationResponse({
      response: assertion, expectedChallenge: t.c, expectedOrigin: cfg.origin,
      expectedRPID: cfg.rpID, credential: cfg.owner, requireUserVerification: true
    });
  } catch { return json(401, { error: 'Face ID check did not verify' }); }
  if (!result.verified) return json(401, { error: 'Face ID check did not verify' });

  let key;
  try { key = loadApproverKey(env.KALSHI_APPROVER_PRIVATE_KEY_B64); } catch {
    return json(503, { error: 'approver key is not a valid Ed25519 seed' });
  }
  const signature = edSign(null, Buffer.from(sessionGrantMessage(grant), 'utf8'), key);
  const drop = { grant, signature_b64: signature.toString('base64') };
  try {
    const dropPath = await writeDrop(fetchImpl, cfg.token, cfg.repo, grant, drop);
    return json(200, { ...drop, dropPath });
  } catch (e) {
    if (e instanceof GitHubError) return json(e.status, { error: e.message });
    return json(502, { error: 'could not reach GitHub' });
  }
}
