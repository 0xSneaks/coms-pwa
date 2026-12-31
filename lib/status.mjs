import { readReports } from './run-reports.mjs';
import { panelKey } from './exp-panel.mjs';
import { roomResults } from './room-results.mjs';
import { buildFeed } from './board-feed.mjs';
import { ownerEvidence } from './presence.mjs';
import { parseHandoffName } from './handoff-name.mjs';
export { parseHandoffName };
import { rollCallHistory } from './rollcall.mjs';
import { missionRecords } from "./mission-records.mjs";
// Read-only "Crew status" for the owner. Web-standard Request -> Response,
// mirroring lib/handlers.mjs (its exported config/json/makeLimiter are reused;
// the request guard below mirrors the private one there).
//
// POST /api/status  {action:"options"}            -> {options, token}
//                   {action:"view", token, ...}   -> board digest (below)
//
// The unlock is the same owner passkey as "Send to crew" (Face ID), but this
// endpoint only ever READS the board repo (default 0xSneaks/ai-coms): the
// latest order file, the latest handoff filename, and BOARD.md blocker /
// [sneaks → all] lines. Individual GitHub reads fail soft (null / []) so a
// partial board still answers; only config and Face ID failures are hard.
//
// Digest: { lastOrder: {name, title, kind, status} | null,
//           latestHandoff: {name, when, agent, project} | null,
//           blockers: [string], boardLine: string | null }
//
// Bodies are never logged. Errors never include env values.
import {
  generateAuthenticationOptions, verifyAuthenticationResponse
} from '@simplewebauthn/server';
import { signToken, verifyToken } from './challenge-token.mjs';
import { config, json, makeLimiter } from './handlers.mjs';

const MAX_BODY = 16 * 1024;
const API = 'https://api.github.com';
const limitStatus = makeLimiter(10, 10 * 60e3);
const limitBoard = makeLimiter(30, 60e3);
const BOARD_WATCH_MS = 20 * 60e3;
const ROOM_VIEW_MS = 2 * 60e3;
const limitRoom = makeLimiter(60, 60e3);
const roomScope = (cfg) => cfg.origin + '\n' + cfg.repo;

export function parseBoardConversation(board) {
  const section = board?.split(/^## 📨 Requests[^\n]*$/m)[1]?.split(/^## |^---\s*$/m)[0] ?? '';
  return section.split('\n')
    .filter((line) => /^- .*\[[^\]]+ → [^\]]+\]/.test(line) && !line.includes('[from → to]'))
    .slice(-35).reverse().map((line) => stripMd(line).slice(0, 800));
}

// Same-origin JSON POST only; no CORS is ever answered. (Mirror of the
// private guard in lib/handlers.mjs — keep the two in step.)
async function readJson(request, cfg) {
  if (request.method !== 'POST') return { error: json(405, { error: 'POST only' }) };
  if (request.headers.get('origin') !== cfg.origin) return { error: json(403, { error: 'wrong origin' }) };
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return { error: json(403, { error: 'cross-site request refused' }) };
  if (!(request.headers.get('content-type') || '').toLowerCase().startsWith('application/json')) {
    return { error: json(415, { error: 'send JSON' }) };
  }
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_BODY) return { error: json(413, { error: 'body too large' }) };
  const raw = await readBounded(request, MAX_BODY);
  if (raw === null) return { error: json(413, { error: 'body too large' }) };
  try {
    const body = JSON.parse(raw);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error();
    return { body };
  } catch { return { error: json(400, { error: 'bad JSON' }) }; }
}

// Read at most `max` bytes; null if the body is longer (stops reading early).
async function readBounded(request, max) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

// One GitHub contents GET, same headers as lib/order.mjs. -> {status, json}
async function ghGet(fetchImpl, token, path) {
  const res = await fetchImpl(`${API}${path}`, {
    method: 'GET',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'coms-pwa'
    }
  });
  let body = null;
  try { body = await res.json(); } catch { /* empty body */ }
  return { status: res.status, json: body };
}

// Lexicographically greatest .md filename in a contents directory, or null.
async function latestName(fetchImpl, token, repo, dir) {
  const { status, json: list } = await ghGet(fetchImpl, token, `/repos/${repo}/contents/${dir}`);
  if (status !== 200 || !Array.isArray(list)) return null;
  const names = list
    .filter((e) => e && typeof e.name === 'string' && e.name.endsWith('.md'))
    .map((e) => e.name)
    .sort();
  return names.length ? names[names.length - 1] : null;
}

async function readFile(fetchImpl, token, repo, path) {
  const { status, json: file } = await ghGet(fetchImpl, token, `/repos/${repo}/contents/${path}`);
  if (status !== 200 || typeof file?.content !== 'string') return null;
  return Buffer.from(file.content.replace(/\s/g, ''), 'base64').toString('utf8');
}

// Order file -> { title, kind, status }. Title is the "# ..." heading;
// kind/status come from the "**Kind:**" / "**Status:**" fields buildOrder
// writes. Missing fields come back null, never a throw.
export function parseOrderFile(text) {
  if (typeof text !== 'string') return null;
  const lines = text.split('\n');
  const heading = lines.find((l) => l.startsWith('# ')) ?? '';
  const field = (label) => {
    const m = text.match(new RegExp(`\\*\\*${label}:\\*\\*\\s*([^\\n·]+)`));
    return m ? m[1].trim() || null : null;
  };
  const status = field('Status');
  return {
    title: heading.replace(/^#\s*/, '').trim() || null,
    kind: field('Kind'),
    status: status ? status.slice(0, 80) : null
  };
}

const stripMd = (s) => s
  .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[*_`]/g, '')
  .replace(/^\s*[-*+]\s*(\[[ xX]\]\s*)?/, '')
  .trim();

// BOARD.md -> { blockers, boardLine }. Blocker lines mention BLOCKED /
// blocker, are markdown-stripped to 20-140 chars, max 3; headings and the
// Requests format example are not blockers. boardLine is the newest
// [sneaks → all] request line, trimmed, capped at 160 chars.
export function parseBoard(text) {
  const blockers = [];
  let boardLine = null;
  if (typeof text !== 'string') return { blockers, boardLine };
  for (const raw of text.split('\n')) {
    if (raw.includes('[sneaks → all]')) boardLine = raw.trim().slice(0, 160);
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('_Format')) continue;
    if (!/blocked|blocker/i.test(raw)) continue;
    const clean = stripMd(raw);
    if (clean.length < 20) continue;
    blockers.push(clean.length > 140 ? clean.slice(0, 140) : clean);
    if (blockers.length >= 3) break;
  }
  return { blockers, boardLine };
}

// Each read degrades on its own: a missing orders dir must not hide the
// blockers, and a GitHub outage answers with nulls, not a 500.
async function boardDigest(fetchImpl, token, repo) {
  let lastOrder = null;
  let latestHandoff = null;
  let blockers = [];
  let boardLine = null;
  try {
    const name = await latestName(fetchImpl, token, repo, 'orders');
    const parsed = name ? parseOrderFile(await readFile(fetchImpl, token, repo, `orders/${name}`)) : null;
    if (name && parsed) lastOrder = { name, ...parsed };
  } catch { /* keep null */ }
  try {
    const name = await latestName(fetchImpl, token, repo, 'handoffs');
    if (name) latestHandoff = parseHandoffName(name);
  } catch { /* keep null */ }
  try {
    const board = await readFile(fetchImpl, token, repo, 'BOARD.md');
    if (board) ({ blockers, boardLine } = parseBoard(board));
  } catch { /* keep [] / null */ }
  return { lastOrder, latestHandoff, blockers, boardLine };
}

// GitHub Contents limits directory listings to 1,000 entries. Read the handoff
// tree by SHA so newer authored records remain visible after board compaction.
async function handoffNames(fetchImpl, cfg) {
  const root = await ghGet(fetchImpl, cfg.token, `/repos/${cfg.repo}/git/trees/HEAD`);
  const folder = root.json?.tree?.find?.((entry) => entry.path === 'handoffs' && entry.type === 'tree');
  if (root.status !== 200 || root.json?.truncated || !/^[a-f0-9]{40}$/.test(folder?.sha)) return null;
  const result = await ghGet(fetchImpl, cfg.token, `/repos/${cfg.repo}/git/trees/${folder.sha}`);
  if (result.status !== 200 || result.json?.truncated || !Array.isArray(result.json?.tree)) return null;
  return result.json.tree.filter((entry) => entry.type === 'blob' && typeof entry.path === 'string')
    .map((entry) => entry.path);
}

async function roomRecords(fetchImpl, cfg, env, now) {
  const read = (path) => readFile(fetchImpl, cfg.token, cfg.repo, path).catch(() => null);
  const [tickets, board, names, rawRuns] = await Promise.all([
    read('TICKETS.md'),
    read('BOARD.md'),
    handoffNames(fetchImpl, cfg).catch(() => null),
    read('runtime/runs.json?ref=crew-runtime')
  ]);
  if (board === null && tickets === null && names === null) return null;
  const presence = ownerEvidence(board, now, names ?? []);
  return {
    reports: readReports(rawRuns, now),
    panelConfigured: Boolean(panelKey(env).trim()),
    results: await roomResults(cfg, board, read),
    events: board === null ? null : buildFeed(board),
    calls: rollCallHistory(board, now),
    tickets: missionRecords(tickets),
    messages: board === null ? null : parseBoardConversation(board),
    presence,
    sources: {
      board: board !== null,
      tickets: tickets !== null,
      handoffs: names !== null
    },
    environment: ['production', 'preview', 'development'].includes(env.VERCEL_ENV) ? env.VERCEL_ENV : null,
    observed: new Date(now).toISOString()
  };
}

export async function handleStatus(request, env, deps = {}) {
  const cfg = config(env);
  const now = deps.now ?? Date.now();
  const { body, error } = await readJson(request, cfg);
  if (error) return error;
  if (!cfg.owner || cfg.secret.length < 32 || !cfg.token) {
    return json(503, { error: 'Crew status is not set up yet (passkey, SESSION_SECRET, GITHUB_TOKEN)' });
  }
  if (body.action === 'board') {
    if (!(deps.limitBoard ?? limitBoard)(now)) return json(429, { error: 'Board refresh paused. Try again shortly.' });
    try {
      verifyToken(cfg.secret, body.watch, { purpose: 'board-watch', now });
    } catch {
      return json(401, { error: 'Unlock the board to refresh.' });
    }
    try {
      const board = await readFile(deps.fetchImpl ?? deps.fetch ?? fetch, cfg.token, cfg.repo, 'BOARD.md');
      if (board === null) return json(502, { error: 'Board is unavailable.' });
      return json(200, { messages: parseBoardConversation(board) });
    } catch {
      return json(502, { error: 'Board is unavailable.' });
    }
  }
  if (body.action === 'room-refresh') {
    try {
      const session = verifyToken(cfg.secret, body.roomView, { purpose: 'room-view', now });
      if (session.b !== roomScope(cfg)) throw new Error();
    } catch {
      return json(401, { error: 'Unlock the owner board to refresh.' });
    }
    if (!(deps.limitRoom ?? limitRoom)(now)) return json(429, { error: 'Room refresh paused. Try again shortly.' });
    const data = await roomRecords(deps.fetchImpl ?? deps.fetch ?? fetch, cfg, env, now);
    return data ? json(200, data) : json(502, { error: 'Sources unavailable' });
  }
  if (!(deps.limit ?? limitStatus)(now)) return json(429, { error: 'too many tries; wait 10 minutes' });

  if (body.action === 'options') {
    const options = await generateAuthenticationOptions({
      rpID: cfg.rpID, userVerification: 'required', timeout: 120000,
      allowCredentials: [{ id: cfg.owner.id, transports: cfg.owner.transports }]
    });
    return json(200, { options, token: signToken(cfg.secret, { purpose: 'status', challenge: options.challenge, now }) });
  }
  if (body.action !== 'view') return json(400, { error: 'unknown action' });

  let t;
  try { t = verifyToken(cfg.secret, body.token, { purpose: 'status', now }); } catch (e) { return json(401, { error: `challenge ${e.message}` }); }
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

  if (body.room === true) {
    const data = await roomRecords(deps.fetchImpl ?? deps.fetch ?? fetch, cfg, env, now);
    if (!data) return json(502, { error: 'Sources unavailable' });
    const roomView = signToken(cfg.secret, {
      purpose: 'room-view', challenge: t.c, bind: roomScope(cfg), now, ttl: ROOM_VIEW_MS
    });
    return json(200, { ...data, roomView, expiresAt: new Date(now + ROOM_VIEW_MS).toISOString() });
  }
  if (body.watch === true) {
    const watch = signToken(cfg.secret, {
      purpose: 'board-watch', challenge: t.c, now, ttl: BOARD_WATCH_MS
    });
    return json(200, { watch });
  }

  const digest = await boardDigest(deps.fetchImpl ?? deps.fetch ?? fetch, cfg.token, cfg.repo);
  return json(200, digest);
}
