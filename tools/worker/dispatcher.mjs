import { Client, Size } from '@docker/sandbox-sdk';
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const pilot = 'crew-receipt-v1';
const policy = 'fixture-deny-all';

// Only return allowlisted receipt fields to the originating thread.
export async function readReceipt(directory, id, thread) {
  const file = join(directory, pilot, 'receipt.json');
  const saved = await readFile(file, 'utf8').then(JSON.parse).catch(() => null);
  if (!saved || saved.id !== id || saved.thread !== thread || saved.task !== pilot ||
      saved.source !== 'docker-sdk-fixture' || saved.cleanup !== 'deleted' ||
      !['completed', 'blocked', 'failed', 'cancelled', 'timed-out'].includes(saved.state)) return null;
  return { source: saved.source, task: pilot, id, thread, state: saved.state, cleanup: 'deleted' };
}

// No service endpoint, token loader or live transport. Only the offline harness supplies fetch.
export async function dispatch({ mode = 'off', directory, job, transport, cancel } = {}) {
  if (mode !== 'fixture' || typeof transport !== 'function') return { state: 'disabled' };
  if (!job || typeof job.id !== 'string' || Object.keys(job).sort().join() !== 'id,task,thread' ||
      job.task !== pilot || !/^[a-z0-9-]{1,48}$/.test(job.id) ||
      typeof job.thread !== 'string' || !/^[a-z0-9-]{1,64}$/.test(job.thread)) {
    return { state: 'rejected' };
  }
  const { id, thread } = job;
  const base = { source: 'docker-sdk-fixture', id, thread, task: pilot };
  if (cancel?.aborted) return { ...base, state: 'cancelled' };

  // One claim per pilot directory, including across restarts. Never replay an uncertain create.
  const root = join(directory, pilot);
  const receipt = join(root, 'receipt.json');
  try {
    await mkdir(root, { mode: 0o700 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const prior = await readFile(receipt, 'utf8').then(JSON.parse).catch(() => null);
    if (!prior) return { ...base, state: 'reconcile' };
    if (prior.id !== id || prior.thread !== thread) return { ...base, state: 'blocked' };
    return (await readReceipt(directory, id, thread)) ??
      { ...base, state: 'reconcile', cleanup: prior.cleanup === 'unconfirmed' ? 'unconfirmed' : 'unknown' };
  }
  const persist = async data => {
    const tmp = receipt + '.tmp';
    await writeFile(tmp, JSON.stringify(data) + '\n', { mode: 0o600, flush: true });
    await rename(tmp, receipt);
  };
  await persist({ ...base, state: 'reconcile' });
  const client = Client.cloud({
    apiBaseUrl: 'https://fixture.invalid',
    token: 'offline-fixture',
    fetch: transport,
    retryPolicy: { maxAttempts: 1 },
  });
  const limit = AbortSignal.timeout(45000);
  const signal = cancel ? AbortSignal.any([cancel, limit]) : limit;
  let resource, state = 'failed', cleanup = 'unknown';
  try {
    signal.throwIfAborted();
    const operation = await client.sandboxes.beginCreate({
      signal, idempotencyKey: id + ':create', size: Size.micro, labels: { 'job-id': id },
      timeoutSeconds: 60, onTimeout: 'delete', policyIds: [policy], automaticBinding: false,
    });
    resource = operation.resourceId;
    if (!resource) throw Error();
    const box = await operation.wait({ signal });
    const info = box.info();
    const { effective } = await box.networkPolicy({ signal });
    if (info.id !== resource || info.labels?.['job-id'] !== id || info.status !== 'running' ||
        info.onTimeout !== 'delete' || info.bindings?.credentials.length || info.bindings?.volumes.length ||
        info.ports?.length || effective.mode !== 'deny_all' || effective.allowNetworks.length) {
      state = 'blocked';
    } else {
      signal.throwIfAborted();
      const proc = await box.command('/bin/true').start({ signal, idempotencyKey: id + ':run' });
      while (proc.status === 'running') {
        await delay(250, undefined, { signal });
        await proc.refresh({ signal });
      }
      signal.throwIfAborted();
      if (proc.status === 'exited' && proc.exitCode === 0) state = 'completed';
    }
  } catch {
    state = limit.aborted ? 'timed-out' : signal.aborted ? 'cancelled' : 'failed';
  } finally {
    if (resource) {
      try {
        await client.sandboxes.delete(resource, {
          signal: AbortSignal.timeout(10000), idempotencyKey: id + ':delete',
        });
        cleanup = 'deleted';
      } catch {
        cleanup = 'unconfirmed';
      }
    }
  }
  const result = { ...base, state: cleanup === 'deleted' ? state : 'reconcile', cleanup };
  await persist(result);
  return result;
}
