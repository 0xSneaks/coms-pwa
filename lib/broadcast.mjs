// Broadcast envelope: one message, everybody hears it, filter after.
// Board is source of truth; relay fan-out is accelerator. Receipts prove
// simultaneity; offline recipients are queued, never fake-green.
// Stalled handling (crew consensus 2026-12-12): naming a stalled bot is
// trivia — timeout, idempotent retry of stalled only, then escalate /
// mark blocked / drop. Receipt state persists across restarts.
export const MODES = ['inform', 'task', 'review', 'order'];
export const TERMINAL = ['ack', 'claimed', 'blocked', 'dropped', 'escalated', 'declined', 'done'];
export function makeEnvelope({ id, sender, body, recipients, mode = 'inform', now = Date.now(), ttlMs = 7 * 864e5 }) {
  if (!MODES.includes(mode)) throw new Error(`bad mode ${mode}`);
  if (!recipients?.length) throw new Error('no recipients');
  return { id, sender, body, mode, recipients: [...recipients], sentAt: now, expiresAt: now + ttlMs,
    receipts: Object.fromEntries(recipients.map(r => [r, {
      state: 'queued', deliveredAt: null, ackAt: null,
      attempts: 0, lastAttemptAt: null, nextRetryAt: null,
      idempotencyKey: `${id}:${r}`, history: [],
    }])) };
}
function note(rc, now, event) { rc.history.push({ at: now, event }); }
// Fan out to all adapters at once; each adapter returns delivered/ack times
// or null when offline (queued). Returns spread/p95 proof numbers.
export async function fanOut(env, adapters, { now = Date.now() } = {}) {
  const t0 = now;
  await Promise.all(env.recipients.map(async r => {
    const rc = env.receipts[r];
    if (TERMINAL.includes(rc.state)) return;
    const a = adapters[r];
    rc.attempts++; rc.lastAttemptAt = now; note(rc, now, 'attempt');
    if (!a) return; // stays queued, honestly
    const res = await a(env, { recipient: r, idempotencyKey: rc.idempotencyKey, attempt: rc.attempts });
    if (res?.deliveredAt) { rc.state = 'delivered'; rc.deliveredAt = res.deliveredAt; note(rc, res.deliveredAt, 'delivered'); }
    if (res?.ackAt) { rc.state = 'ack'; rc.ackAt = res.ackAt; note(rc, res.ackAt, 'ack'); }
  }));
  return summarize(env, t0);
}
export function summarize(env, t0 = env.sentAt) {
  const delivered = Object.values(env.receipts).filter(x => x.deliveredAt).map(x => x.deliveredAt - t0).sort((a,b)=>a-b);
  const spreadMs = delivered.length ? delivered.at(-1) - delivered[0] : null;
  const p95Ms = delivered.length ? delivered[Math.min(delivered.length-1, Math.floor(delivered.length*.95))] : null;
  const acked = Object.values(env.receipts).filter(x => ['ack','claimed'].includes(x.state)).length;
  const stalled = env.recipients.filter(r => ['queued','stalled'].includes(env.receipts[r].state));
  const blocked = env.recipients.filter(r => ['blocked','escalated','dropped'].includes(env.receipts[r].state));
  return { delivered: delivered.length, acked, total: env.recipients.length, spreadMs, p95Ms, stalled, blocked,
    summary: `ACK ${acked}/${env.recipients.length}` +
      (stalled.length ? ` · stalled: ${stalled.join(', ')}` : '') +
      (blocked.length ? ` · blocked: ${blocked.join(', ')}` : '') };
}
// ACK timeout sweep: queued/delivered past timeout -> stalled. Past
// maxRetries -> escalate (default), blocked, or dropped. Returns transitions.
export function sweepStalled(env, { now = Date.now(), ackTimeoutMs = 60_000, maxRetries = 3, onExhausted = 'escalated' } = {}) {
  if (!['escalated','blocked','dropped'].includes(onExhausted)) throw new Error(`bad onExhausted ${onExhausted}`);
  const transitions = [];
  for (const r of env.recipients) {
    const rc = env.receipts[r];
    if (TERMINAL.includes(rc.state)) continue;
    const since = rc.deliveredAt ?? rc.lastAttemptAt ?? env.sentAt;
    if (now - since < ackTimeoutMs) continue;
    const to = rc.attempts > maxRetries ? onExhausted : 'stalled';
    if (rc.state !== to) { transitions.push({ recipient: r, from: rc.state, to }); rc.state = to; note(rc, now, to); }
  }
  return transitions;
}
// Idempotent retry: ONLY stalled recipients, same idempotencyKey every
// attempt so a duplicate delivery is deduped downstream. Acked/terminal
// recipients are never re-sent.
export async function retryStalled(env, adapters, { now = Date.now(), ackTimeoutMs = 60_000, maxRetries = 3, onExhausted = 'escalated', backoffMs = 30_000 } = {}) {
  sweepStalled(env, { now, ackTimeoutMs, maxRetries, onExhausted });
  const targets = env.recipients.filter(r => env.receipts[r].state === 'stalled');
  await Promise.all(targets.map(async r => {
    const rc = env.receipts[r];
    rc.attempts++; rc.lastAttemptAt = now; rc.nextRetryAt = now + backoffMs * rc.attempts;
    note(rc, now, 'retry');
    const a = adapters[r];
    if (!a) return;
    const res = await a(env, { recipient: r, idempotencyKey: rc.idempotencyKey, attempt: rc.attempts });
    if (res?.deliveredAt && !rc.deliveredAt) rc.deliveredAt = res.deliveredAt;
    if (res?.ackAt) { rc.state = 'ack'; rc.ackAt = res.ackAt; note(rc, res.ackAt, 'ack'); }
    else if (res?.deliveredAt) { rc.state = 'delivered'; note(rc, res.deliveredAt, 'delivered'); }
  }));
  sweepStalled(env, { now, ackTimeoutMs, maxRetries, onExhausted });
  return { retried: targets, ...summarize(env) };
}
// Persisted receipt state: serialize/restore + store adapter (localStorage,
// file, board). Restore never resurrects terminal receipts.
export function serializeEnvelope(env) { return JSON.stringify(env); }
export function restoreEnvelope(json) {
  const env = typeof json === 'string' ? JSON.parse(json) : json;
  if (!env?.id || !env.receipts) throw new Error('bad envelope');
  return env;
}
export async function saveReceipts(store, env) { await store.set(`broadcast:${env.id}`, serializeEnvelope(env)); }
export async function loadReceipts(store, id) {
  const raw = await store.get(`broadcast:${id}`);
  return raw ? restoreEnvelope(raw) : null;
}
// Filter after receipt: mode decides who acts. task = first claim wins.
export function claim(env, agent) {
  if (env.mode !== 'task' && env.mode !== 'order') return { ok: false, why: `${env.mode} is acknowledge-only` };
  if (env.claimedBy) return { ok: false, why: `already claimed by ${env.claimedBy}` };
  env.claimedBy = agent; env.receipts[agent].state = 'claimed';
  return { ok: true };
}
