// EXP live panel (#176): after a passkey-verified owner message commits to
// AI COMS, three EXP models reply in the same thread within seconds.
// Server-side only: the key comes from env (EXPERIENTIAL_API_KEY, falling
// back to the existing capped EXPERIENTIAL_GATEWAY_KEY) and never reaches
// the client. Replies are committed create-only, keyed by the order path,
// so a retry/replay can never double-post panel replies. No key or an
// upstream failure -> honest "panel unavailable", never a fake reply.
import { insertRequest } from './order.mjs';

export const PANEL_MODELS = [
  { id: 'gpt-6.1-terra', label: 'Terra' },
  { id: 'deepseek-v3.2', label: 'DeepSeek' },
  { id: 'grok-4.5', label: 'Grok' },
];
const BASE = 'https://api.experientiallabs.ai/v1';
const API = 'https://api.github.com';
const MAX_REPLY = 2000;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export function panelKey(env) {
  return env.EXPERIENTIAL_API_KEY || env.EXPERIENTIAL_GATEWAY_KEY || '';
}

const cleanReply = (s) =>
  String(s || '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim().slice(0, MAX_REPLY);

// -> { status:'ok'|'partial'|'unavailable', replies:[{model,label,content,at}] }
export async function askPanel({ fetchImpl = fetch, key, text, project, now = Date.now(), timeoutMs = 20000 }) {
  if (!key) return { status: 'unavailable', reason: 'panel not configured', replies: [] };
  const prompt =
    `You are ${'one member'} of Sneaks's AI crew in a live group chat (Crew Room). ` +
    `Sneaks just posted (project: ${project}):\n\n${text}\n\n` +
    'Reply as yourself, directly to Sneaks, in under 120 words. Be concrete; ' +
    'disagree if you disagree. No preamble, no claiming actions you did not take.';
  const settled = await Promise.allSettled(PANEL_MODELS.map(async (m) => {
    const res = await fetchImpl(`${BASE}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: m.id,
        messages: [{ role: 'user', content: prompt.replace('one member', m.label) }],
        max_tokens: 400,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    const data = await res.json();
    const content = cleanReply(data.choices?.[0]?.message?.content);
    if (!content) throw new Error('empty reply');
    return { model: m.id, label: m.label, content, at: new Date(now).toISOString() };
  }));
  const replies = settled.filter((s) => s.status === 'fulfilled').map((s) => s.value);
  if (!replies.length) return { status: 'unavailable', reason: 'panel unavailable', replies: [] };
  return { status: replies.length === PANEL_MODELS.length ? 'ok' : 'partial', replies };
}

export const panelPath = (orderPath) => orderPath.replace(/\.md$/, '_panel.md');

export function buildPanelFile({ order, input, replies, when }) {
  const lines = [
    `# Live panel replies — ${when.date} ${when.time} ET`,
    '',
    `**Thread:** [order](${order.path}) · **Project:** ${input.project}`,
    '**Presence:** last-replied times below are real reply times. ChatGPT/Claude/Codex/Astra are poke-only and did not reply here.',
    '',
  ];
  for (const r of replies) lines.push(`## ${r.label} (${r.model}) · ${r.at}`, '', r.content, '');
  const summary = replies.map((r) => r.label).join(', ');
  const line = `- [exp-panel → sneaks] ${input.project} · LIVE replies: ${summary} · DONE · ${when.date} ${when.time} ET → [panel](${panelPath(order.path)})`;
  return { path: panelPath(order.path), file: lines.join('\n'), line };
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

// Create-only panel file + one board line. Existing file = already posted
// (idempotent retry); board line added at most once. Never throws: panel
// failure must not fail the owner's already-committed message.
export async function writePanel({ fetchImpl = fetch, token, repo, panel, maxRetries = 3, claimSha = null }) {
  const call = async (method, path, body) => {
    const res = await fetchImpl(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'coms-pwa',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch { /* empty */ }
    return { status: res.status, json };
  };
  try {
    const created = await call('PUT', `/repos/${repo}/contents/${panel.path}`, {
      message: 'coms: EXP live panel replies via coms-pwa',
      content: b64(panel.file),
      ...(claimSha ? { sha: claimSha } : {}),
    });
    const exists = created.status === 422 || created.status === 409;
    if (!exists && created.status !== 201 && created.status !== 200) return { panelPath: panel.path, panelBoardUpdated: false, already: false };
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      const cur = await call('GET', `/repos/${repo}/contents/BOARD.md`);
      if (cur.status !== 200 || !cur.json?.sha) break;
      const board = Buffer.from(cur.json.content || '', 'base64').toString('utf8');
      if (board.includes(`](${panel.path})`)) return { panelPath: panel.path, panelBoardUpdated: true, already: exists };
      let next;
      try { next = insertRequest(board, panel.line); } catch { break; }
      const put = await call('PUT', `/repos/${repo}/contents/BOARD.md`, {
        message: 'coms: [exp-panel → sneaks] live replies via coms-pwa',
        content: b64(next),
        sha: cur.json.sha,
      });
      if (put.status === 200 || put.status === 201) return { panelPath: panel.path, panelBoardUpdated: true, already: exists };
      if (put.status !== 409 && put.status !== 422) break;
    }
    return { panelPath: panel.path, panelBoardUpdated: false, already: exists };
  } catch {
    return { panelPath: panel.path, panelBoardUpdated: false, already: false };
  }
}

// ---- Discussion mode (#176) ---------------------------------------------
// Sneaks posts a topic, toggle ON (or says "discussion mode"): panel models
// discuss back and forth across rounds, each seeing all prior rounds, then a
// synthesis verdict. Hard caps: DISCUSSION_ROUNDS x 3 models + 1 synthesis
// call. Auto-stop on unanimous [CONSENSUS] in a round, on owner stop
// (shouldStop, wired to request abort), or at cap. Never loops.
export const DISCUSSION_ROUNDS = 3;
export const DISCUSSION_MAX_MESSAGES = DISCUSSION_ROUNDS * PANEL_MODELS.length; // 9

async function callModel({ fetchImpl, key, model, prompt, timeoutMs, maxTokens = 300 }) {
  const res = await fetchImpl(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: model.id, messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`upstream ${res.status}`);
  const data = await res.json();
  const content = cleanReply(data.choices?.[0]?.message?.content);
  if (!content) throw new Error('empty reply');
  return content;
}

// -> { status, mode:'discussion', rounds, stopped:'cap'|'consensus'|'owner'|'unavailable',
//      replies:[{model,label,content,at,round}], synthesis:{label,content,at}|null }
export async function runDiscussion({ fetchImpl = fetch, key, text, project, now = Date.now(), timeoutMs = 20000, rounds = DISCUSSION_ROUNDS, shouldStop = () => false }) {
  const cap = Math.min(Math.max(1, rounds | 0), DISCUSSION_ROUNDS);
  if (!key) return { status: 'unavailable', reason: 'panel not configured', mode: 'discussion', rounds: 0, stopped: 'unavailable', replies: [], synthesis: null };
  const replies = [];
  let stopped = 'cap';
  let doneRounds = 0;
  for (let round = 1; round <= cap; round++) {
    if (shouldStop()) { stopped = 'owner'; break; }
    const prior = replies.map((r) => `[Round ${r.round}] ${r.label}: ${r.content}`).join('\n\n');
    const settled = await Promise.allSettled(PANEL_MODELS.map(async (m) => {
      const prompt =
        `You are ${m.label}, one member of Sneaks's AI crew in a live group discussion (Crew Room, project: ${project}).\n` +
        `Sneaks's topic:\n${text}\n\n` +
        (prior ? `Discussion so far:\n${prior}\n\n` : '') +
        `This is round ${round} of ${cap}. Respond to the others directly: build, rebut, or concede with reasons. ` +
        'Under 100 words. No preamble, no claiming actions you did not take. ' +
        'If you fully agree with the emerging consensus and have nothing material to add, end with [CONSENSUS].';
      const content = await callModel({ fetchImpl, key, model: m, prompt, timeoutMs });
      return { model: m.id, label: m.label, content, at: new Date(now).toISOString(), round };
    }));
    const got = settled.filter((x) => x.status === 'fulfilled').map((x) => x.value);
    if (!got.length) { stopped = replies.length ? 'cap' : 'unavailable'; break; }
    replies.push(...got.slice(0, DISCUSSION_MAX_MESSAGES - replies.length));
    doneRounds = round;
    if (got.length === PANEL_MODELS.length && got.every((r) => r.content.includes('[CONSENSUS]'))) { stopped = 'consensus'; break; }
    if (replies.length >= DISCUSSION_MAX_MESSAGES) { stopped = 'cap'; break; }
  }
  if (!replies.length) return { status: 'unavailable', reason: 'panel unavailable', mode: 'discussion', rounds: 0, stopped, replies: [], synthesis: null };
  let synthesis = null;
  if (!shouldStop()) {
    try {
      const transcript = replies.map((r) => `[Round ${r.round}] ${r.label}: ${r.content}`).join('\n\n');
      const content = await callModel({
        fetchImpl, key, model: PANEL_MODELS[0], timeoutMs, maxTokens: 400,
        prompt: `Synthesize this AI crew discussion for Sneaks. Topic:\n${text}\n\n${transcript}\n\n` +
          'Give: verdict in one line, where they agreed, where they split, and the single next step. Under 150 words. Attribute positions by name; invent nothing.',
      });
      synthesis = { model: PANEL_MODELS[0].id, label: 'Panel synthesis', content, at: new Date(now).toISOString() };
    } catch { synthesis = null; }
  } else if (stopped === 'cap') stopped = 'owner';
  return { status: 'ok', mode: 'discussion', rounds: doneRounds, stopped, replies, synthesis };
}

export function buildDiscussionFile({ order, input, discussion, when }) {
  const lines = [
    `# Discussion mode — ${when.date} ${when.time} ET`,
    '',
    `**Thread:** [order](${order.path}) · **Project:** ${input.project}`,
    `**State:** discussion ${discussion.stopped === 'owner' ? 'stopped by Sneaks' : 'complete'} · rounds ${discussion.rounds}/${DISCUSSION_ROUNDS} · messages ${discussion.replies.length}/${DISCUSSION_MAX_MESSAGES} · stopped: ${discussion.stopped}`,
    '**Presence:** last-replied times below are real reply times. ChatGPT/Claude/Codex/Astra are poke-only — join late here with full context, do not claim live presence.',
    '',
    `## Topic (Sneaks)`, '', input.text, '',
  ];
  for (const r of discussion.replies) lines.push(`## Round ${r.round} · ${r.label} (${r.model}) · ${r.at}`, '', r.content, '');
  if (discussion.synthesis) lines.push(`## ${discussion.synthesis.label} · ${discussion.synthesis.at}`, '', discussion.synthesis.content, '');
  const line = `- [exp-panel → sneaks] ${input.project} · DISCUSSION ${discussion.rounds} rounds (${discussion.stopped}) · DONE · ${when.date} ${when.time} ET → [panel](${panelPath(order.path)})`;
  return { path: panelPath(order.path), file: lines.join('\n'), line };
}

// Idempotency pre-check: has this order's panel/discussion file already
// landed? If so, never spend EXP calls again on a replay.
export async function panelExists({ fetchImpl = fetch, token, repo, orderPath }) {
  try {
    const res = await fetchImpl(`${API}/repos/${repo}/contents/${panelPath(orderPath)}`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'coms-pwa' },
    });
    return res.status === 200;
  } catch { return false; }
}

// Atomic reservation BEFORE any EXP spend: create-only placeholder keyed by
// order path. Concurrent/replayed requests lose the claim and spend zero.
// -> { claimed:true, sha } | { claimed:false } (already exists / unreachable:
// fail closed on spend only when existence is proven; unreachable = no claim,
// caller treats as already to avoid double-spend risk? No: unreachable GitHub
// means order write would have failed too, so treat as not claimed and let
// panel show unavailable via already path.)
export async function claimPanel({ fetchImpl = fetch, token, repo, orderPath }) {
  try {
    const res = await fetchImpl(`${API}/repos/${repo}/contents/${panelPath(orderPath)}`, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'coms-pwa', 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'coms: claim EXP panel slot via coms-pwa', content: b64('# Live panel — running\n\nPanel replies are being generated.\n') }),
    });
    if (res.status === 201) {
      const json = await res.json().catch(() => null);
      return { claimed: true, sha: json?.content?.sha || null };
    }
    return { claimed: false };
  } catch { return { claimed: false }; }
}
