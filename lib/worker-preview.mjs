import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dispatch, readReceipt } from '../tools/worker/dispatcher.mjs';
import { fixture } from '../tools/worker/fixture.mjs';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const reply = (status, data = { error: 'Fixture unavailable' }) =>
  Response.json(data, { status, headers: { 'Cache-Control': 'no-store' } });

export async function runFixture(job, signal) {
  const directory = await mkdtemp(join(tmpdir(), 'crew-preview-'));
  try {
    const { transport } = fixture(job);
    const result = await dispatch({ mode: 'fixture', directory, job, transport, cancel: signal });
    if (result.state !== 'completed') return null;
    return await readReceipt(directory, job.id, job.thread);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// Bound concurrency in each preview instance. Never use this ephemeral state for paid work.
const pending = new Map();
export async function workerPreview(request, environment) {
  if (environment !== 'preview') return reply(404);
  if (request.method !== 'POST') return reply(405);
  const { headers } = request;
  const site = headers.get('sec-fetch-site');
  if (headers.get('origin') !== new URL(request.url).origin ||
      (site && site !== 'same-origin')) return reply(403);
  const id = headers.get('x-crew-job');
  const thread = headers.get('x-crew-thread');
  if (new URL(request.url).search || !uuid.test(id) || !uuid.test(thread) || id === thread)
    return reply(400);
  // Some server adapters expose a zero-length stream for an empty POST.
  if (request.body) {
    if (headers.get('content-length') !== '0') return reply(400);
    const reader = request.body.getReader();
    try {
      if (!(await reader.read()).done) return reply(400);
    } catch {
      return reply(400);
    } finally {
      reader.releaseLock();
    }
  }
  if (request.signal.aborted) return reply(409);

  const existing = pending.get(id);
  if (existing && existing.thread !== thread) return reply(409);
  if (!existing && pending.size >= 4) return reply(429);
  if (!existing) {
    const job = { id, thread, task: 'crew-receipt-v1' };
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(8000)]);
    const result = runFixture(job, signal).finally(() => pending.delete(id));
    pending.set(id, { thread, result });
  }
  try {
    const receipt = await pending.get(id).result;
    return receipt && !request.signal.aborted ? reply(200, receipt) : reply(503);
  } catch {
    return reply(503);
  }
}
