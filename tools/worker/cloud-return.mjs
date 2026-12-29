import { createPublicKey, sign } from 'node:crypto';
import { cloudHeaders, cloudPayload, cloudTask, cloudThread, cloudUrl, readCloud } from '../../lib/cloud-receipt.mjs';

// The host owns the signing key and a separate credential for the private record.
export function cloudReturn({ source, origin, ownerId, scope }, { key, token, fetchImpl }) {
  const send = source === 'docker-cloud' ? fetch : fetchImpl;
  const publicKey = createPublicKey(key).export({ type: 'spki', format: 'der' }).toString('base64');
  const cfg = { source, origin, ownerId, token, publicKey };
  const read = () => readCloud(cfg, send);
  async function write(row, sha) {
    const signature = sign(null, cloudPayload(cfg, row), key).toString('base64url');
    const content = Buffer.from(JSON.stringify({ ...row, signature }) + '\n').toString('base64');
    const res = await send(cloudUrl(source), {
      method: 'PUT', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(5000),
      headers: { ...cloudHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Crew probe ' + row.state, content, sha }),
    });
    if (res.status !== (sha ? 200 : 201)) throw Error('Write unconfirmed');
    const revision = (await res.json()).content?.sha;
    if (!revision) throw Error('Missing revision');
    return revision;
  }
  const matches = (saved, row) => saved.scope === scope && saved.receipt.id === row.id &&
    saved.receipt.state === row.state && saved.receipt.cleanup === row.cleanup;
  async function claim(id) {
    const row = { task: cloudTask, source, thread: cloudThread, scope, id, state: 'claimed', cleanup: 'pending' };
    // Never adopt an existing claim, even for the very same owner assertion.
    const revision = await write(row);
    const saved = await read();
    return saved.sha === revision && matches(saved, row);
  }
  async function confirm(receipt, publish) {
    const saved = await read();
    if (matches(saved, receipt)) return true;
    const prior = saved.receipt;
    if (!publish || saved.scope !== scope || prior.id !== receipt.id || prior.cleanup !== 'pending' ||
        !['claimed', 'reconcile'].includes(prior.state)) return false;
    // A lost completion response may be resolved by an independent authenticated read.
    try { await write({ ...receipt, scope }, saved.sha); } catch { /* verify below */ }
    return matches(await read(), receipt);
  }
  return { publicKey, claim, confirm };
}
