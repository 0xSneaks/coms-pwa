// EXP live panel (#176): after a passkey-verified owner message commits to
// AI COMS, eleven EXP models reply in the same thread within seconds.
// Server-side only: the key comes from env (EXPERIENTIAL_API_KEY, falling
// back to the existing capped EXPERIENTIAL_GATEWAY_KEY) and never reaches
// the client. Replies are committed create-only, keyed by the order path,
// so a retry/replay can never double-post panel replies. No key or an
// upstream failure -> honest "panel unavailable", never a fake reply.
import { resultStore } from './result-store.mjs';
import { openResult } from './room-results.mjs';

export const PANEL_MODELS = [
  { id: 'gpt-6.1-terra', label: 'Terra' },
  { id: 'deepseek-v3.2', label: 'DeepSeek' },
  { id: 'grok-4.5', label: 'Grok' },
  { id: 'kimi-k3.1-pro', label: 'Kimi' },
  { id: 'claude-opus-4.6', label: 'Opus' },
  { id: 'gpt-6-luna', label: 'Luna' },
  { id: 'gemini-pro-latest', label: 'Gemini' },
  { id: 'minimax-m3.1-flash', label: 'MiniMax' },
  { id: 'ling-3.1-flash', label: 'Ling' },
  { id: 'seed-2-1-turbo', label: 'Seed' },
  { id: 'muse-ember-1.1', label: 'Ember' },
];
const BASE = 'https://api.experientiallabs.ai/v1';

// Optional second provider seat: ChatGPT through the owner's own OpenAI API
// key (OPENAI_API_KEY), brokered by panel-dispatch to api.openai.com. It is
// only included when dispatch passes it in via extraModels, so every other
// caller keeps the eleven EXP seats exactly as before.
export const OPENAI_MODELS = [
  { id: 'gpt-5.5', label: 'ChatGPT' },
];
export const ALL_PANEL_MODELS = [...PANEL_MODELS, ...OPENAI_MODELS];

const MAX_REPLY = 2000;
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

export function panelKey(env) {
  return env.EXPERIENTIAL_API_KEY || env.EXPERIENTIAL_GATEWAY_KEY || '';
}

export const cleanReply = (s) =>
  String(s || '').replace(/\r\n?/g, '\n').replace(CONTROL, '').trim().slice(0, MAX_REPLY);

// -> { status:'ok'|'partial'|'unavailable', replies:[{model,label,content,at}] }
export async function askPanel({ fetchImpl = fetch, key, text, project, now = Date.now(), timeoutMs = 20000, extraModels = [] }) {
  if (!key) return { status: 'unavailable', reason: 'panel not configured', replies: [] };
  const prompt =
    `You are ${'one member'} of Sneaks's AI crew in a live group chat (Crew Room). ` +
    `Sneaks just posted (project: ${project}):\n\n${text}\n\n` +
    'Reply as yourself, directly to Sneaks, in under 120 words. Be concrete; ' +
    'disagree if you disagree. No preamble, no claiming actions you did not take.';
  const models = [...PANEL_MODELS, ...extraModels];
  const settled = await Promise.allSettled(models.map(async (m) => {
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
  return { status: replies.length === models.length ? 'ok' : 'partial', replies };
}

export const panelPath = (orderPath) => orderPath.replace(/\.md$/, '_panel.md');

export function buildPanelFile({ order, input, replies, when }) {
  const lines = [
    `# Live panel replies — ${when.date} ${when.time} ET`,
    '',
    `**Thread:** [order](${order.path}) · **Project:** ${input.project}`,
    replies.some((r) => r.model === 'gpt-5.5')
      ? '**Presence:** last-replied times below are real reply times. Codex/Astra are poke-only and did not reply here. ChatGPT replied here through the OpenAI API \u2014 an API seat, not a ChatGPT subscription session. Opus is Claude Opus served through the Experiential API \u2014 an API seat, not a Claude subscription session.'
      : '**Presence:** last-replied times below are real reply times. ChatGPT/Codex/Astra are poke-only and did not reply here. Opus is Claude Opus served through the Experiential API \u2014 an API seat, not a Claude subscription session.',
    '',
  ];
  for (const r of replies) lines.push(`## ${r.label} (${r.model}) · ${r.at}`, '', r.content, '');
  const summary = replies.map((r) => r.label).join(', ');
  const line = `- [exp-panel → sneaks] ${input.project} · LIVE replies: ${summary} · DONE · ${when.date} ${when.time} ET → [panel](${panelPath(order.path)})`;
  return { path: panelPath(order.path), file: lines.join('\n'), line };
}

export async function writePanel({ fetchImpl = fetch, token, repo, panel, maxRetries = 3, claimSha, cfg }) {
  const store = resultStore({ repo, token }, fetchImpl);
  try {
    const saved = await store.finish(panel.path, panel.file, claimSha);
    return await publishPanel(store, cfg, panel, !saved, maxRetries);
  } catch {
    return { panelPath: panel.path, persisted: false, roomIndexed: false, panelBoardUpdated: false, already: false };
  }
}

async function publishPanel(store, cfg, panel, already, retries) {
  const roomIndexed = cfg ? await store.index(cfg, panel.path) : false;
  const panelBoardUpdated = await store.link(panel, retries);
  return { panelPath: panel.path, persisted: true, roomIndexed, panelBoardUpdated, already };
}
// ---- Discussion mode (#176) ---------------------------------------------
// Sneaks posts a topic, toggle ON (or says "discussion mode"): panel models
// discuss back and forth across rounds, each seeing all prior rounds, then a
// synthesis verdict. Hard caps: DISCUSSION_ROUNDS x 3 models + 1 synthesis
// call. Auto-stop on unanimous [CONSENSUS] in a round, on owner stop
// (shouldStop, wired to request abort), or at cap. Never loops.
export const DISCUSSION_ROUNDS = 3;
export const DISCUSSION_MAX_MESSAGES = DISCUSSION_ROUNDS * ALL_PANEL_MODELS.length; // 36 hard ceiling (33 without the OpenAI seat)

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
export async function runDiscussion({ fetchImpl = fetch, key, text, project, now = Date.now(), timeoutMs = 20000, rounds = DISCUSSION_ROUNDS, shouldStop = () => false, extraModels = [] }) {
  const cap = Math.min(Math.max(1, rounds | 0), DISCUSSION_ROUNDS);
  if (!key) return { status: 'unavailable', reason: 'panel not configured', mode: 'discussion', rounds: 0, stopped: 'unavailable', replies: [], synthesis: null };
  const replies = [];
  let stopped = 'cap';
  let doneRounds = 0;
  for (let round = 1; round <= cap; round++) {
    if (shouldStop()) { stopped = 'owner'; break; }
    const prior = replies.map((r) => `[Round ${r.round}] ${r.label}: ${r.content}`).join('\n\n');
    const models = [...PANEL_MODELS, ...extraModels];
  const settled = await Promise.allSettled(models.map(async (m) => {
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
    if (got.length === models.length && got.every((r) => r.content.includes('[CONSENSUS]'))) { stopped = 'consensus'; break; }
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

// Replays may repair a verified result, but cannot start another panel.
export async function reservePanel(cfg, fetchImpl, order, input, issued, limited) {
  const path = panelPath(order.path);
  const store = resultStore(cfg, fetchImpl);
  const unavailable = { status: 'unavailable', reason: 'Panel result unconfirmed', replies: [] };
  try {
    if (!limited) {
      const sha = await store.claim(path);
      if (sha) return { sha };
    }
    const saved = await store.get(path, true);
    if (!saved && limited) return { panel: { ...unavailable, reason: 'Panel rate limited' } };
    const data = openResult(cfg, path, saved?.text);
    if (!data || data.order !== order.path || data.at !== issued.toISOString() ||
        data.kind !== (input.discussion ? 'discussion' : 'panel') ||
        data.project !== input.project || data.topic !== input.text || !data.replies?.length)
      return { panel: unavailable };
    const line = data.line || '- [exp-panel → sneaks] ' + input.project + ' · DONE · ' + data.at + ' → [room result](' + path + ')';
    const linked = await publishPanel(store, cfg, { path, line }, true);
    return { panel: { ...data, ...linked, ...(input.discussion ? { mode: 'discussion' } : {}) } };
  } catch { return { panel: unavailable }; }
}
