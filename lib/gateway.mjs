// Experiential gateway for Betty + ChatGPT — public serverless edition.
// JSON-RPC tools only: list_models, analyze, decide. No shell/wallet/http/secrets.
// Auth: per-agent bearer token, SHA-256 hashes in GATEWAY_TOKEN_HASHES env (JSON).
// Upstream: EXPERIENTIAL_GATEWAY_KEY env — a SEPARATE capped key, never Muse's vault key.
// Caps: $0.50/day/agent + 6 req/min + concurrency 1, in-memory per instance
// (best-effort across instances; the upstream key's own budget is the hard backstop).
// Kill switch: GATEWAY_KILL=1 env. Ledger: structured console line, no prompt content.
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';

const BASE = 'https://api.experientiallabs.ai/v1';
export const ALLOWLIST = {
  'deepseek-v4.1-flash-1017': { included_pool: true, zdr: true },
  'deepseek-v4.1-flash-1214-uncensored:free': { included_pool: false, zdr: true },
  'glm-5.3-flash-uncensored': { included_pool: false, zdr: true },
  'kimi-k3.1-pro': { included_pool: false, zdr: true },
  'minimax-m3.1-flash': { included_pool: false, zdr: true },
  'ling-3.0-flash': { included_pool: false, zdr: true },
  'beam-1p0-501b-a23b': { included_pool: false, zdr: true },
  'gemini-3.8-flash': { included_pool: false, zdr: true },
  'deepseek-v3.2': { included_pool: false, zdr: true },
  'gpt-6.1-terra': { included_pool: true, zdr: false },
  'gpt-6-luna': { included_pool: true, zdr: false },
  'claude-opus-5.5': { included_pool: false, zdr: false },
  'seed-2-1-turbo': { included_pool: false, zdr: false },
};
export const JUDGES = { clef: { zdr: true }, 'clef-flash': { zdr: true }, 'jev-latest': { zdr: false } };
export const AGENTS = { betty: { daily_cap_usd: 0.50, rate_per_min: 6 }, chatgpt: { daily_cap_usd: 0.50, rate_per_min: 6 } };
const MAX_INPUT = 8000, MAX_OUTPUT = 1024;
const rate = {}, spend = {}; let inFlight = 0;
const hash = t => createHash('sha256').update(t).digest('hex');
const today = () => new Date().toISOString().slice(0, 10);
const spent = a => (spend[a]?.day === today() ? spend[a].usd : 0);
function ledger(row) { console.log(JSON.stringify({ gw_ledger: true, ts: new Date().toISOString(), ...row })); }
class Denied extends Error {}

function authorize(agent, token, env) {
  if (!AGENTS[agent] || !token) throw new Denied('unknown identity');
  let hashes; try { hashes = JSON.parse(env.GATEWAY_TOKEN_HASHES || '{}'); } catch { hashes = {}; }
  const want = Buffer.from(hashes[agent] || ''), got = Buffer.from(hash(token));
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw new Denied('bad token');
  if (env.GATEWAY_KILL === '1') throw new Denied('kill switch on');
  const now = Date.now();
  rate[agent] = (rate[agent] || []).filter(t => now - t < 60000);
  if (rate[agent].length >= AGENTS[agent].rate_per_min) throw new Denied('rate limit');
  rate[agent].push(now);
  if (spent(agent) >= AGENTS[agent].daily_cap_usd) throw new Denied('daily cap reached');
  if (!env.EXPERIENTIAL_GATEWAY_KEY) throw new Denied('gateway key not configured');
}

async function upstream(env, path, body) {
  const r = await fetch(BASE + path, { method: 'POST', redirect: 'error',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.EXPERIENTIAL_GATEWAY_KEY}` },
    body: JSON.stringify(body), signal: AbortSignal.timeout(60000) });
  const payload = await r.json().catch(() => ({}));
  return { status: r.status, zdr: r.headers.get('x-gateway-zdr'), payload };
}

async function call(agent, env, model, path, body, zdrRequired) {
  if (inFlight >= 1) throw new Denied('busy: concurrency limit 1');
  inFlight++;
  const req = randomUUID().slice(0, 12), t0 = Date.now();
  try {
    const { status, zdr, payload } = await upstream(env, path, body);
    const usage = payload.usage || {}, cost = usage.cost ?? null;
    if (typeof cost === 'number') spend[agent] = { day: today(), usd: spent(agent) + cost };
    ledger({ agent, model, req, status, latency_s: (Date.now() - t0) / 1000,
             tokens: usage.total_tokens ?? null, cost_usd: cost, x_gateway_zdr: zdr });
    if (status >= 400) throw new Denied(`upstream HTTP ${status} (no retry)`);
    if (zdrRequired && zdr !== 'true') throw new Denied('upstream did not confirm ZDR; result withheld');
    return { req, payload, usage, zdr };
  } finally { inFlight--; }
}

export async function handleGateway(request, env) {
  const reply = (obj, code) => new Response(JSON.stringify(obj),
    { status: code, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  let body; try { body = await request.json(); } catch { return reply({ error: 'bad json' }, 400); }
  const agent = request.headers.get('x-agent') || '';
  const token = (request.headers.get('authorization') || '').replace(/^Bearer /, '').trim();
  try {
    authorize(agent, token, env);
    const p = body.params || {};
    if (body.method === 'list_models') return reply({ jsonrpc: '2.0', id: body.id, result: {
      models: Object.entries(ALLOWLIST).map(([id, v]) => ({ id, ...v })),
      judges: Object.entries(JUDGES).map(([id, v]) => ({ id, ...v })),
      agent, spent_today_usd: spent(agent), daily_cap_usd: AGENTS[agent].daily_cap_usd } }, 200);
    if (body.method === 'analyze') {
      if (!ALLOWLIST[p.model]) throw new Denied(`model not allowlisted: ${p.model}`);
      if (typeof p.prompt !== 'string' || !p.prompt || p.prompt.length > MAX_INPUT)
        throw new Denied(`prompt must be 1..${MAX_INPUT} chars`);
      const b = { model: p.model, messages: [{ role: 'user', content: p.prompt }],
                  max_tokens: Math.max(1, Math.min(p.max_tokens || 256, MAX_OUTPUT)) };
      if (ALLOWLIST[p.model].zdr) b.provider = { zdr: true };
      const { req, payload, usage, zdr } = await call(agent, env, p.model, '/chat/completions', b, ALLOWLIST[p.model].zdr);
      return reply({ jsonrpc: '2.0', id: body.id, result: { req, model: p.model,
        content: payload.choices?.[0]?.message?.content ?? null, usage,
        provider: payload.provider ?? null, x_gateway_zdr: zdr } }, 200);
    }
    if (body.method === 'decide') {
      if (!JUDGES[p.model]) throw new Denied(`judge not allowlisted: ${p.model}`);
      if (typeof p.state !== 'object' || typeof p.questions !== 'object' || !p.state || !p.questions)
        throw new Denied('state and questions must be objects');
      if (JSON.stringify(p.state).length + JSON.stringify(p.questions).length > MAX_INPUT)
        throw new Denied('input too large');
      const { req, payload, usage, zdr } = await call(agent, env, p.model, '/systemone',
        { model: p.model, state: p.state, questions: p.questions }, false);
      return reply({ jsonrpc: '2.0', id: body.id, result: { req, model: p.model,
        answers: payload.answers ?? null, usage, x_gateway_zdr: zdr } }, 200);
    }
    throw new Denied(`unknown tool: ${body.method}`);
  } catch (e) {
    if (e instanceof Denied) return reply({ jsonrpc: '2.0', error: { code: -32001, message: e.message } }, 403);
    return reply({ jsonrpc: '2.0', error: { code: -32603, message: e.name } }, 500);
  }
}
export async function handleHealth(env) {
  return new Response(JSON.stringify({ ok: true, service: 'experiential-gateway',
    key_configured: !!env.EXPERIENTIAL_GATEWAY_KEY,
    hashes_configured: !!env.GATEWAY_TOKEN_HASHES, kill: env.GATEWAY_KILL === '1' }),
    { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
}
