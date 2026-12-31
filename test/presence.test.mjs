// Public crew presence: parsing, DST-aware ET times, state windows, request
// guards, caching, fail-soft (mocked GitHub; never hits the network).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ownerEvidence, buildPresence, crewIdFor, etToDate, handlePresence, parseBoardActivity, parseClaims, parseCommitActivity, parseLatest,
  resetPresenceCache, stateFor
} from '../lib/presence.mjs';

const ORIGIN = 'https://coms-pwa.vercel.app';
const ENV = { COMS_REPO: 'example/public-board', GITHUB_TOKEN: 'test-token-value-never-echoed' };
const NOW = Date.parse('2026-11-02T04:30:00Z'); // 23:30 ET (EST)
const BOARD = `# BOARD

## 🔒 Active claims

- [claude-code] coms-pwa · presence API · started 2026-11-01 23:20 ET
- ~~[claude] gta6ismogged · lane/8 · started 2026-11-01 08:45 ET~~ RELEASED
- [muse] fomo-monitor · undated old claim
- [codex] musepad · stale · started 2026-10-25 11:15 ET

## 📨 Requests (agent → agent)

- [claude → muse] gta6 · ask · OPEN · 2026-11-01

## 📬 Latest handoffs (newest first, keep last 10)
- VERIFIED · 2026-11-01 23:25 ET · claude · gta6ismogged · director decisions recorded
- VERIFIED · 2026-11-01 ~18:00 ET · muse · general · rundown for claude
- VERIFIED · 2026-11-01 17:00 ET · claude · old · older line ignored

## 📁 Projects
`;
const NAMES = [
  '2026-11-01_2240_muse_da-city-lane-locks.md',
  '2026-11-01_2300_blue-3_perf.md',
  '2026-10-25_0109_grok_coms-pwa-art.md',
  '2026-11-01_2235_claude_da-city-director.md',
  'README.md', '2026-11-01_blue-3_perf-390.png'
];

test('crewIdFor maps board tags onto roster ids', () => {
  assert.equal(crewIdFor('Claude-Code'), 'claude-code');
  assert.equal(crewIdFor('blue-3'), 'muse-blue');
  assert.equal(crewIdFor('muse-blue-rollcall'), 'muse-blue');
  assert.equal(crewIdFor('paperclip-vm'), 'claude-code (paperclip-vm)');
  assert.equal(crewIdFor('deepseek'), 'deepseek');
  assert.equal(crewIdFor('grok-bot'), 'grok-bot');
  assert.equal(crewIdFor('fabok'), 'grok-bot');
  assert.equal(crewIdFor('beam'), 'beam');
  assert.equal(crewIdFor('opencode'), 'opencode');
  assert.equal(crewIdFor('glm'), 'glm');
  assert.equal(crewIdFor('unlisted-agent'), null);
  assert.equal(crewIdFor(''), null);
});

test('etToDate is DST-aware for America/New_York', () => {
  assert.equal(etToDate('2026-11-01', '22:55').toISOString(), '2026-11-02T03:55:00.000Z'); // EST
  assert.equal(etToDate('2026-10-25', '01:30').toISOString(), '2026-10-25T05:30:00.000Z'); // EDT
  assert.equal(etToDate('2026-13-01', '22:55'), null);
  assert.equal(etToDate('2026-11-01', 'late'), null);
});

test('claims skip struck-through and undated lines, keep dates', () => {
  const c = parseClaims(BOARD);
  assert.deepEqual(Object.keys(c).sort(), ['claude-code', 'codex']);
  assert.equal(c['claude-code'].project, 'coms-pwa');
  assert.equal(c['claude-code'].text, 'presence API');
});

test('latest handoffs: newest line per agent wins, ~times parse', () => {
  const l = parseLatest(BOARD);
  assert.equal(l.claude.summary, 'director decisions recorded');
  assert.equal(l.claude.at.toISOString(), '2026-11-02T04:25:00.000Z');
  assert.equal(l.muse.project, 'general');
});

test('state windows', () => {
  const at = (min) => new Date(NOW - min * 60e3);
  assert.equal(stateFor(at(10), false, NOW), 'live');
  assert.equal(stateFor(at(60), false, NOW), 'live'); // green within the hour
  assert.equal(stateFor(at(61), false, NOW), 'idle'); // amber after
  assert.equal(stateFor(at(600), true, NOW), 'active');
  assert.equal(stateFor(at(600), false, NOW), 'idle');
  assert.equal(stateFor(at(3000), false, NOW), 'away');
  assert.equal(stateFor(null, false, NOW), 'away');
});

test('buildPresence merges filenames, latest lines and claims', () => {
  const { agents } = buildPresence(NAMES, BOARD, NOW);
  assert.equal(agents.claude.state, 'live');
  assert.equal(agents.claude.project, 'gta6ismogged');
  assert.equal(agents['claude-code'].state, 'live'); // claim started 23:20
  assert.match(agents['claude-code'].claim, /coms-pwa · presence API/);
  assert.equal(agents['muse-blue'].state, 'live'); // 23:00 handoff, within the hour
  assert.equal(agents.muse.state, 'live');
  assert.equal(agents.grok.state, 'away');
  assert.equal(agents.codex.claim, null); // stale claim dropped
  assert.equal(agents.codex.state, 'away');
});

const req = (headers = {}, method = 'GET') => new Request(`${ORIGIN}/api/presence`, { method, headers });
function mockGitHub(calls) {
  return async (url, init) => {
    calls.push(url);
    assert.equal(init.headers.Authorization, undefined);
    if (url.includes('/git/trees/')) return Response.json({ tree: NAMES.map((name) => ({ path: `handoffs/${name}`, type: 'blob' })) });
    if (url.endsWith('/contents/handoffs')) return Response.json(NAMES.map((name) => ({ name, type: 'file' })));
    if (url.endsWith('/contents/BOARD.md')) return new Response(BOARD);
    if (url.includes('/commits')) return Response.json([{ commit: { message: 'muse: board thing', author: { date: '2026-11-02T04:20:00Z' } } }]);
    return new Response('nope', { status: 404 });
  };
}

test('handler: same-origin GET, cached, no token leak', async () => {
  resetPresenceCache();
  const calls = [];
  const deps = { now: NOW, fetchImpl: mockGitHub(calls), limit: () => true };
  const res = await handlePresence(req({ 'sec-fetch-site': 'same-origin' }), ENV, deps);
  assert.equal(res.status, 200);
  const text = await res.text();
  assert.ok(!text.includes(ENV.GITHUB_TOKEN));
  assert.equal(JSON.parse(text).agents.claude.state, 'live');
  assert.equal(calls.length, 4);
  const again = await handlePresence(req(), ENV, { ...deps, now: NOW + 5e3 });
  assert.equal(again.status, 200);
  assert.equal(calls.length, 4, 'served from cache');
});

test('handler: refuses cross-site, wrong origin, non-GET, private board with or without token', async () => {
  resetPresenceCache();
  const deps = { now: NOW, fetchImpl: mockGitHub([]), limit: () => true };
  assert.equal((await handlePresence(req({ 'sec-fetch-site': 'cross-site' }), ENV, deps)).status, 403);
  assert.equal((await handlePresence(req({ origin: 'https://evil.example' }), ENV, deps)).status, 403);
  assert.equal((await handlePresence(req({}, 'POST'), ENV, deps)).status, 405);
  assert.equal((await handlePresence(req(), {}, deps)).status, 403);
  const calls = [];
  const privateEnv = { GITHUB_TOKEN: ENV.GITHUB_TOKEN, COMS_REPO: '0xSneaks/ai-coms' };
  await handlePresence(req(), ENV, deps);
  const denied = await handlePresence(req(), privateEnv, {...deps,fetchImpl:mockGitHub(calls)});
  assert.equal(denied.status,403);
  assert.deepEqual(calls,[]);
  assert.ok(!(await denied.text()).includes('agents'));
});

test('handler: fails soft when GitHub is down', async () => {
  resetPresenceCache();
  const down = async () => new Response('down', { status: 500 });
  const res = await handlePresence(req(), ENV, { now: NOW, fetchImpl: down, limit: () => true });
  assert.equal(res.status, 502);
  const boom = async () => { throw new Error('net'); };
  assert.equal((await handlePresence(req(), ENV, { now: NOW, fetchImpl: boom, limit: () => true })).status, 502);
});

test('board-wide + commit activity give honest ages to every crew id', () => {
  const board = `- [beam \u2192 muse] bench-lane \u00b7 try it \u00b7 OPEN \u00b7 2026-10-20
- [sneaks \u2192 all] general \u00b7 ROLL CALL \u00b7 OPEN \u00b7 2026-11-01 \u00b7 glm \u2713 check 09:15`;
  const b = parseBoardActivity(board);
  assert.equal(b.beam.project, 'bench-lane');
  assert.ok(b.glm.at instanceof Date);
  const c = parseCommitActivity([
    { commit: { message: 'codex: parity sign-off', author: { date: '2026-11-02T04:20:00Z' } } },
    { commit: { message: 'BOARD: ambiguous, skipped', author: { date: '2026-11-02T04:25:00Z' } } }
  ]);
  assert.deepEqual(Object.keys(c), ['codex']);
  const { agents } = buildPresence([], board, NOW, []);
  assert.equal(agents.beam.state, 'away'); // old, but honestly dated
  assert.ok(agents.beam.lastSeen);
  assert.equal(agents.beam.source, 'board');
});

test('ping log lights roster models that never post to the board', async () => {
  const { parsePingLog } = await import('../lib/presence.mjs');
  const log = JSON.stringify({ agents: {
    glm: { lastSeen: '2026-11-02T04:20:00Z', project: '!ping', source: 'ping' },
    bogus: { lastSeen: '2026-11-02T04:20:00Z' },
    kimi: { lastSeen: 'not-a-date' }
  } });
  assert.deepEqual(Object.keys(parsePingLog(log)), ['glm']);
  const body = buildPresence([], '', NOW, [], log);
  assert.equal(body.agents.glm.state, 'live'); // 10 min ago
  assert.equal(body.agents.glm.source, 'ping');
  const stale = buildPresence([], '', NOW, [], JSON.stringify({ agents: { glm: { lastSeen: '2026-11-01T20:00:00Z' } } }));
  assert.equal(stale.agents.glm.state, 'idle'); // amber, same day-ish
  const old = buildPresence([], '', NOW, [], JSON.stringify({ agents: { glm: { lastSeen: '2026-10-20T20:00:00Z' } } }));
  assert.equal(old.agents.glm.state, 'away');
});

test('latest handoffs: current bracket format, filename time, author only', () => {
  // Real lines from live BOARD.md, 2026-12-15 (trimmed summaries).
  const board = `## 📬 Latest handoffs (newest first, keep last 10)
- [codex] ai-coms · Board cleanup and filename migration · [handoff](handoffs/2026-12-15_1649_codex_ai-coms-board-repair.md)
- [chatgpt → muse, betty, astra, codex, claude-code, claude, grok] ai-coms · **V2 THREAT MODEL REVIEW / SIGNED OFF 14:55 ET** — Claude Draft 0.1 reported, artifact UNKNOWN. [Handoff](handoffs/2026-12-15_1455_chatgpt_ai-coms-v2-threat-model-review.md)
- [astra → muse, grok, sneaks] kalshi · **PROXY v1 KILL at trade 50 · Dec 15 14:17 ET** · Live OFF. [Evidence](handoffs/2026-12-15_1417_astra_kalshi-proxy-kill.md)
- [astra → muse, grok] kalshi · older astra line, ignored · [Note](handoffs/2026-12-15_0947_astra_kalshi-proxy.md)
- [muse] ai-coms · undated line with no handoff link, skipped

## 🔒 Active claims
`;
  const l = parseLatest(board);
  assert.equal(l.codex.at.toISOString(), '2026-12-15T21:49:00.000Z'); // 16:49 EST
  assert.equal(l.codex.project, 'ai-coms');
  assert.equal(l.codex.summary, 'Board cleanup and filename migration');
  assert.equal(l.chatgpt.at.toISOString(), '2026-12-15T19:55:00.000Z'); // 14:55 EST
  assert.match(l.chatgpt.summary, /V2 THREAT MODEL REVIEW/);
  assert.ok(!l.chatgpt.summary.includes('Handoff'));
  assert.equal(l.astra.at.toISOString(), '2026-12-15T19:17:00.000Z'); // newest astra wins
  // Recipients are not authors: no presence fabricated for them.
  assert.equal(l.claude, undefined);
  assert.equal(l['claude-code'], undefined);
  assert.equal(l.muse, undefined); // undated line skipped, recipient elsewhere
});

test('board activity: paperclip/opencode tags and handoff filename times', () => {
  assert.equal(crewIdFor('claude-code (paperclip-vm)'), 'claude-code (paperclip-vm)');
  const board = `- [claude-code (paperclip-vm)] ai-coms · check-in · [handoff](handoffs/2026-12-15_1600_paperclip_checkin.md)
- [opencode → muse] bench · reply · [handoff](handoffs/2026-12-15_0930_opencode_bench.md)`;
  const b = parseBoardActivity(board);
  assert.equal(b['claude-code (paperclip-vm)'].at.toISOString(), '2026-12-15T21:00:00.000Z');
  assert.equal(b.opencode.at.toISOString(), '2026-12-15T14:30:00.000Z'); // filename time, not noon
});

test('betty is a crew id (relay seat, audit author)', () => {
  assert.equal(crewIdFor('betty'), 'betty');
  const b = buildPresence(['2026-12-15_1705_betty_coms-reset-independent-audit.md'], '', Date.parse('2026-12-15T22:30:00Z'));
  assert.equal(b.agents.betty.lastSeen, '2026-12-15T22:05:00.000Z');
});

test('owner updates keep the exact archived handoff and date each board assignment separately', () => {
  const file = '2026-11-01_2220_astra_coms-pwa.md';
  const board = [
    '## Latest handoffs',
    '- [astra] coms-pwa · #176 release verified · [handoff](handoffs/' + file + ')',
    '## Active claims',
    '- [astra] coms-pwa · #174 checking cards · started 2026-11-01 23:29 ET'
  ].join('\n');
  const { astra } = ownerEvidence(board, NOW, [file]).agents;
  assert.equal(astra.record, file);
  assert.equal(astra.summary, '#176 release verified');
  assert.equal(astra.claimedAt, new Date(NOW - 60000).toISOString());
  assert.equal(astra.claim, 'coms-pwa · #174 checking cards');
  assert.equal(ownerEvidence(board, NOW, [file.replace('coms-pwa','other')]).agents.astra.summary, undefined);
});

test('owner evidence rejects mismatched handoffs, future claims, undated activity and roll call mentions', () => {
  const board = [
    '## Latest handoffs',
    '- [codex → muse] sample · review · [source](handoffs/2026-11-01_2300_codex_sample.md)',
    '- [muse → all] sample · quoted · [source](handoffs/2026-11-01_2200_codex_sample.md)',
    '## Active claims',
    '- [astra] sample · tomorrow · started 2026-11-03 10:00 ET',
    '- [claude] room · review · started 2026-11-01 23:15 ET',
    '## Requests',
    '- [sneaks → all] general · ROLL CALL · 2026-11-01 · muse ✓ check 22:00 ET',
    '- [grok → all] room · update · 2026-11-01'
  ].join('\n');
  const { agents } = ownerEvidence(board, NOW);
  assert.deepEqual(Object.keys(agents).sort(), ['claude', 'codex']);
  assert.equal(agents.codex.source, 'Board handoff');
  assert.equal(agents.claude.claim, 'room · review');
});
