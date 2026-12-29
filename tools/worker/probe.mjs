import { setTimeout as delay } from 'node:timers/promises';

// The only permitted workload. Never invoke a shell or read sandbox output.
export async function probe(box, { id, resource, signal }) {
  const info = box.info();
  if (info.id !== resource || info.labels?.['job-id'] !== id || info.status !== 'running' ||
      info.onTimeout !== 'delete' || info.bindings?.credentials.length || info.bindings?.volumes.length ||
      info.ports?.length || info.kits?.length || Object.keys(info.environment ?? {}).length) return 'blocked';
  const { effective } = await box.networkPolicy({ signal });
  if (effective.mode !== 'deny_all' || effective.allowNetworks.length) return 'blocked';
  signal.throwIfAborted();
  const proc = await box.command('/bin/true').start({ signal, idempotencyKey: id + ':run' });
  while (proc.status === 'running') {
    await delay(250, undefined, { signal });
    await proc.refresh({ signal });
  }
  signal.throwIfAborted();
  return proc.status === 'exited' && proc.exitCode === 0 ? 'completed' : 'failed';
}
