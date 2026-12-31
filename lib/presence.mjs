// Anonymous presence may only use anonymously accessible GitHub data.
// Private AI COMS evidence is derived from an existing verified owner read in status.mjs.
import { config, json, makeLimiter } from './handlers.mjs';
import { parseHandoffName } from './handoff-name.mjs';

const API = 'https://api.github.com';
const CACHE_MS = 20e3;
const limitPresence = makeLimiter(120, 60e3);
let cache = null; // { at, body }

// Presence windows (ms). "live" is the green ring.
export const LIVE_MS = 3600e3; // green: responded within the hour
export const ACTIVE_MS = 3600e3;
export const IDLE_MS = 24 * 3600e3;

// Handoff/board agent tag -> crew.json id. Unknown tags are ignored.
export function crewIdFor(tag) {
  const t = String(tag || '').trim().toLowerCase();
  if (!t) return null;
  if (/^(muse-)?blue/.test(t)) return 'muse-blue';
  if (t.startsWith('paperclip') || t.includes('paperclip-vm')) return 'claude-code (paperclip-vm)';
  if (t === 'fabok' || t.startsWith('grok-bot')) return 'grok-bot';
  if (['claude', 'claude-code', 'codex', 'astra', 'deepseek', 'chatgpt', 'muse', 'grok', 'beam', 'opencode', 'glm', 'kimi', 'minimax', 'ling', 'gemini', 'gpt-terra', 'gpt-luna', 'seed', 'clef', 'clef-flash', 'jev', 'betty'].includes(t)) return t;
  return null;
}

const etFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit'
});

// 'YYYY-MM-DD', 'HH:MM' wall clock in America/New_York -> Date (DST-aware).
export function etToDate(day, hhmm) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  const h = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!m || !h) return null;
  const want = `${m[2]}/${m[3]}/${m[1]}, ${h[1].padStart(2, '0')}:${h[2]}`;
  for (const offset of [4, 5]) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +h[1] + offset, +h[2]));
    if (etFormat.format(d) === want) return d;
  }
  return null;
}

const clean = (s, max) => {
  const out = String(s || '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
};

// Section body of BOARD.md under a "## ... <title>" heading.
function section(board, title) {
  const lines = board.split('\n');
  const start = lines.findIndex((l) => l.startsWith('## ') && l.includes(title));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) { if (l.startsWith('## ')) break; out.push(l); }
  return out;
}

// Active claims: "- [agent] project · what · started YYYY-MM-DD HH:MM ET".
// Struck-through (released) and undated claims are skipped. Newest per agent wins.
export function parseClaims(board) {
  const claims = {};
  for (const raw of section(String(board || ''), 'Active claims')) {
    const m = /^- \[([^\]→>]+)\]\s*([^·]+)·(.*)$/.exec(raw.trim());
    if (!m) continue;
    const id = crewIdFor(m[1]);
    if (!id) continue;
    const started = /started (\d{4}-\d{2}-\d{2}) (\d{1,2}:\d{2}) ET/.exec(raw);
    const at = started ? etToDate(started[1], started[2]) : null;
    if (!at) continue; // undated claims can't be judged fresh or stale
    const prev = claims[id];
    if (prev && prev.at >= at) continue;
    claims[id] = { project: clean(m[2], 40), text: clean(m[3].replace(/·\s*started.*$/, ''), 120), at };
  }
  return claims;
}

// Latest handoffs, two board formats (section is newest first; first line
// per agent wins):
//   old: "- VERIFIED · 2026-11-01 22:55 ET · agent · project · summary"
//   new: "- [agent] project · summary · [handoff](handoffs/YYYY-MM-DD_HHMM_agent_slug.md)"
//        "- [agent → recipients] project · summary · [Handoff](handoffs/...)"
// In the new format the bracket tag is the author (recipients after → are
// NOT present just for being addressed) and the handoff filename carries
// the date/time. Lines with no dated handoff link are skipped, never guessed.
export function parseLatest(board) {
  const out = {};
  for (const raw of section(String(board || ''), 'Latest handoffs')) {
    const line = raw.trim();
    if (!line.startsWith('- ')) continue;
    const bracket = /^- \[([^\]→>]+)(?:→[^\]]*)?\]\s*([^·]+)·\s*(.*)$/.exec(line);
    if (bracket) {
      const file = /handoffs\/(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})_([^_/]+)_/.exec(line);
      if (!file) continue;
      const id = crewIdFor(bracket[1]) || crewIdFor(file[4]);
      const at = etToDate(file[1], `${file[2]}:${file[3]}`);
      if (!id || !at || out[id]) continue;
      const summary = clean(bracket[3].replace(/\[[^\]]*\]\([^)]*\)/g, '').replace(/·\s*$/, ''), 160);
      out[id] = { at, project: clean(bracket[2], 40), summary };
      continue;
    }
    const parts = line.replace(/^-\s*/, '').split(' · ');
    if (parts.length < 4) continue;
    const when = /(\d{4}-\d{2}-\d{2}) ~?(\d{1,2}:\d{2}) ET/.exec(parts[1] || '');
    const id = crewIdFor(parts[2]);
    if (!when || !id || out[id]) continue;
    out[id] = { at: etToDate(when[1], when[2]), project: clean(parts[3], 40), summary: clean(parts.slice(4).join(' · '), 160) };
  }
  return out;
}

// Any dated board line naming an agent: requests "[agent -> x] project ... date",
// roll-call check marks, and dated mentions. Honest ages for crew who never
// appear in Latest handoffs (beam/opencode/glm/grok-bot were grey forever).
export function parseBoardActivity(board) {
  const out = {};
  const keep = (id, at, project) => {
    if (!id || !at) return;
    if (!out[id] || at > out[id].at) out[id] = { at, project: clean(project, 40) || null };
  };
  for (const raw of String(board || '').split('\n')) {
    const line = raw.trim();
    if (!line.startsWith('- ')) continue;
    const date = /(\d{4}-\d{2}-\d{2})(?:\s+~?(\d{1,2}:\d{2})\s*ET)?/.exec(line);
    // A linked handoff filename carries the real time; without it a bare
    // date would be read as noon and could mask a same-day morning post.
    const file = /handoffs\/(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})_/.exec(line);
    const at = file ? etToDate(file[1], `${file[2]}:${file[3]}`)
      : date ? etToDate(date[1], date[2] || '12:00') : null;
    const bracket = /^- \[([^\]→>]+)(?:→[^\]]*)?\]\s*([^·]+)/.exec(line);
    if (bracket) keep(crewIdFor(bracket[1]), at, bracket[2]);
    for (const m of line.matchAll(/·\s*([a-z0-9][a-z0-9 ()_.-]{0,30}?)\s*✓\s*check\b(?:\s*(\d{1,2}:\d{2}))?/gi)) {
      keep(crewIdFor(m[1]), date ? etToDate(date[1], m[2] || '12:00') : null, 'roll call');
    }
  }
  return out;
}

// Recent commits whose message is signed by an agent ("muse: ...").
// Ambiguous authors/messages (BOARD:, coms:) are skipped: no fabricated presence.
export function parseCommitActivity(commits) {
  const out = {};
  for (const c of Array.isArray(commits) ? commits : []) {
    const msg = String(c?.commit?.message || '').split('\n')[0];
    const m = /^([a-z][a-z0-9-]{1,20})\s*:/i.exec(msg);
    const id = m && crewIdFor(m[1]);
    const at = c?.commit?.author?.date ? new Date(c.commit.author.date) : null;
    if (!id || !at || Number.isNaN(at.getTime())) continue;
    if (!out[id] || at > out[id].at) out[id] = { at, project: clean(msg.slice(m[0].length), 40) || null };
  }
  return out;
}

export function stateFor(lastSeen, hasClaim, now) {
  if (!lastSeen) return hasClaim ? 'active' : 'away';
  const age = now - lastSeen.getTime();
  if (age <= LIVE_MS) return 'live';
  if (age <= ACTIVE_MS || (hasClaim && age <= IDLE_MS)) return 'active';
  if (age <= IDLE_MS) return 'idle';
  return 'away';
}

// Pure: handoff filenames + BOARD.md text -> presence map.
// Ping log: presence.json in ai-coms, written by Muse when a model actually
// responds (!ping roll call, panel runs, judge calls). Roster models reached
// via API never post to the board, so without this they read grey forever.
// Shape: { agents: { <crew id>: { lastSeen: ISO, project, source } } }
export function parsePingLog(text) {
  const out = {};
  let data; try { data = JSON.parse(text || ''); } catch { return out; }
  for (const [tag, v] of Object.entries(data?.agents || {})) {
    const id = crewIdFor(tag);
    const at = v?.lastSeen ? new Date(v.lastSeen) : null;
    if (!id || !at || Number.isNaN(at.getTime())) continue;
    out[id] = { at, project: clean(v.project, 40) || '!ping', source: clean(v.source, 20) || 'ping' };
  }
  return out;
}

export function buildPresence(names, board, now, commits = [], pingLog = '') {
  const agents = {};
  const seen = (id) => (agents[id] ||= { lastSeen: null, project: null, summary: null, claim: null, source: null });
  for (const name of names || []) {
    const h = parseHandoffName(name);
    const id = h && crewIdFor(h.agent);
    if (!id) continue;
    const [day, time] = h.when.split(' ');
    const at = etToDate(day, time);
    if (!at || at.getTime() > now + 5 * 60e3) continue;
    const a = seen(id);
    if (!a.lastSeen || at > a.lastSeen) { a.lastSeen = at; a.project = clean(h.project, 40); a.source = 'handoff'; }
  }
  for (const [id, l] of Object.entries(parseLatest(board))) {
    const a = seen(id);
    if (l.at && (!a.lastSeen || l.at >= a.lastSeen)) { a.lastSeen = l.at; a.project = l.project; a.source = 'board'; }
    if (!a.summary) a.summary = l.summary;
  }
  for (const [id, b] of [...Object.entries(parseBoardActivity(board)), ...Object.entries(parseCommitActivity(commits))]) {
    const a = seen(id);
    if (b.at && b.at.getTime() <= now + 5 * 60e3 && (!a.lastSeen || b.at > a.lastSeen)) {
      a.lastSeen = b.at; if (b.project) a.project = b.project; a.source = 'board';
    }
  }
  for (const [id, p] of Object.entries(parsePingLog(pingLog))) {
    const a = seen(id);
    if (p.at.getTime() <= now + 5 * 60e3 && (!a.lastSeen || p.at > a.lastSeen)) {
      a.lastSeen = p.at; a.project = p.project; a.source = p.source;
    }
  }
  for (const [id, c] of Object.entries(parseClaims(board))) {
    const a = seen(id);
    if (now - c.at.getTime() > IDLE_MS) continue; // stale claim
    a.claim = `${c.project} · ${c.text}`;
    if (!a.lastSeen || c.at > a.lastSeen) { a.lastSeen = c.at; a.project = c.project; a.source = 'claim'; }
  }
  for (const a of Object.values(agents)) {
    a.state = stateFor(a.lastSeen, Boolean(a.claim), now);
    a.lastSeen = a.lastSeen ? a.lastSeen.toISOString() : null;
  }
  return { generatedAt: new Date(now).toISOString(), agents };
}

async function ghGet(fetchImpl, path, accept = 'application/vnd.github+json') {
  const res = await fetchImpl(`${API}${path}`, {
    headers: { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'coms-pwa' }
  });
  if (!res.ok) return null;
  return accept.endsWith('raw') ? res.text() : res.json();
}

export function resetPresenceCache() { cache = null; }

export async function handlePresence(request, env, deps = {}) {
  const cfg = config(env);
  const now = deps.now ?? Date.now();
  if (request.method !== 'GET') return json(405, { error: 'GET only' });
  const origin = request.headers.get('origin');
  if (origin && origin !== cfg.origin) return json(403, { error: 'wrong origin' });
  const site = request.headers.get('sec-fetch-site');
  if (site && site !== 'same-origin') return json(403, { error: 'cross-site request refused' });
  if (cfg.repo.toLowerCase() === '0xsneaks/ai-coms') {
    return json(403, { error: 'Unlock the owner board to view presence.' });
  }
  if (cache?.repo === cfg.repo && now >= cache.at && now - cache.at < CACHE_MS) return json(200, cache.body);
  if (!(deps.limit ?? limitPresence)(now)) return json(429, { error: 'busy; try again in a minute' });
  const fetchImpl = deps.fetchImpl ?? fetch;
  let names = [];
  let board = '';
  try {
    // Contents API caps a directory at 1000 entries (alphabetical), which
    // truncates handoffs/ before the newest files. Recursive tree instead.
    const tree = await ghGet(fetchImpl, `/repos/${cfg.repo}/git/trees/HEAD?recursive=1`);
    if (Array.isArray(tree?.tree)) {
      names = tree.tree.filter((e) => e && e.type === 'blob' && /^handoffs\/[^/]+\.md$/.test(e.path)).map((e) => e.path.slice(9));
    }
    if (!names.length) {
      const list = await ghGet(fetchImpl, `/repos/${cfg.repo}/contents/handoffs`);
      if (Array.isArray(list)) names = list.filter((e) => e && e.type === 'file').map((e) => e.name);
    }
  } catch { /* fail soft */ }
  try {
    board = (await ghGet(fetchImpl, `/repos/${cfg.repo}/contents/BOARD.md`, 'application/vnd.github.raw')) || '';
  } catch { /* fail soft */ }
  let commits = [];
  try {
    const list = await ghGet(fetchImpl, `/repos/${cfg.repo}/commits?per_page=30`);
    if (Array.isArray(list)) commits = list;
  } catch { /* fail soft */ }
  let pingLog = '';
  try {
    pingLog = (await ghGet(fetchImpl, `/repos/${cfg.repo}/contents/presence.json`, 'application/vnd.github.raw')) || '';
  } catch { /* fail soft: board presence still works */ }
  if (!names.length && !board && !commits.length && !pingLog) return json(502, { error: 'board unreachable' });
  const body = buildPresence(names, board, now, commits, pingLog);
  cache = { repo: cfg.repo, at: now, body };
  return json(200, body);
}

// Only timestamped claims and handoffs with matching authors qualify here.
// A board mention, a roll call mark or a date alone cannot establish an agent signal.
export function ownerEvidence(board, now, names = []) {
  const agents = {};
  const generatedAt = new Date(now).toISOString();
  for (const name of names) {
    const handoff = parseHandoffName(name);
    if (!handoff || !/^\d{4}-\d\d-\d\d_\d{4}_[a-z0-9-]+_[a-z0-9_-]+\.md$/.test(name)) continue;
    const id = crewIdFor(handoff.agent);
    if (!id) continue;
    const [day, time] = handoff.when.split(' ');
    const at = etToDate(day, time);
    if (!at || at.getTime() > now) continue;
    const lastSeen = at.toISOString();
    const previous = agents[id];
    if (!previous || lastSeen > previous.lastSeen || (lastSeen === previous.lastSeen && name > previous.record)) {
      agents[id] = { source: 'Board handoff archive', project: handoff.project, lastSeen, record: name };
    }
  }
  for (const raw of section(String(board ?? ''), 'Latest handoffs')) {
    const author = /^- \[([^→\]]+)/.exec(raw)?.[1]?.trim().toLowerCase();
    const fileAuthor = /handoffs\/\d{4}-\d\d-\d\d_\d{4}_([^_/]+)_/.exec(raw)?.[1];
    if (!author || author !== fileAuthor || crewIdFor(author) !== author) continue;
    const entry = parseLatest('## Latest handoffs\n' + raw)[author];
    if (!entry?.at || entry.at.getTime() > now) continue;
    const lastSeen = entry.at.toISOString();
    if (!agents[author] || lastSeen > agents[author].lastSeen) {
      agents[author] = { source: 'Board handoff', project: entry.project, lastSeen, summary: entry.summary };
    } else if (lastSeen === agents[author].lastSeen && agents[author].record &&
               raw.includes('handoffs/' + agents[author].record + ')')) {
      agents[author].summary = entry.summary;
    }
  }
  for (const [id, entry] of Object.entries(parseClaims(board))) {
    if (entry.at.getTime() > now || now - entry.at.getTime() > IDLE_MS) continue;
    const lastSeen = entry.at.toISOString();
    if (!agents[id]) agents[id] = { source: 'Board claim', project: entry.project, lastSeen };
    agents[id].assignment = entry.project;
    agents[id].claimedAt = lastSeen;
    agents[id].claim = entry.project + ' · ' + entry.text;
  }
  return { generatedAt, agents };
}
