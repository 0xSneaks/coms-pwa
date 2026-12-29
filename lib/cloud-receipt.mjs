// Read-only on the PWA. Only the private controller can sign a receipt.
import { createPublicKey, verify } from 'node:crypto';

export const cloudTask = 'worker-cloud-probe-v1';
export const cloudRepo = '0xSneaks/ai-coms';
export const cloudThread = 'crew-room';
const allowed = {
  claimed: ['pending'],
  reconcile: ['pending', 'absent'],
  blocked: ['never-created', 'absent'],
  completed: ['absent'],
  failed: ['absent'],
};

export function cloudUrl(source) {
  if (!['docker-cloud', 'docker-cloud-test'].includes(source)) throw Error('Invalid source');
  return 'https://api.github.com/repos/' + cloudRepo + '/contents/worker-receipts/' +
    cloudTask + (source === 'docker-cloud' ? '' : '-test') + '.json';
}

export function cloudPayload(cfg, row) {
  const { task, source, thread, scope, id, state, cleanup } = row;
  if (Object.keys(row).sort().join() !== 'cleanup,id,scope,source,state,task,thread' ||
      task !== cloudTask || thread !== cloudThread || source !== cfg.source ||
      typeof scope !== 'string' || !/^[0-9a-f]{64}$/.test(scope) ||
      typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
      typeof state !== 'string' || !Object.hasOwn(allowed, state) || !allowed[state].includes(cleanup))
    throw Error('Invalid cloud receipt');
  return Buffer.from(JSON.stringify([cloudUrl(source), cfg.origin, cfg.ownerId,
    task, source, thread, scope, id, state, cleanup]));
}

export function cloudHeaders(token) {
  return { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'coms-pwa' };
}

export async function readCloud(cfg, fetchImpl) {
  const res = await fetchImpl(cloudUrl(cfg.source), { method: 'GET', headers: cloudHeaders(cfg.token),
    signal: AbortSignal.timeout(5000), redirect: 'error', cache: 'no-store' });
  // Missing, inaccessible and unverified records are all unknown, never permission to run.
  if (res.status !== 200) throw Error('Receipt unavailable');
  const file = await res.json();
  if (typeof file.sha !== 'string' || !file.sha || typeof file.content !== 'string' || file.content.length > 2048)
    throw Error('Invalid receipt');
  const { signature, ...row } = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
  const key = createPublicKey({ key: Buffer.from(cfg.publicKey, 'base64'), type: 'spki', format: 'der' });
  if (key.asymmetricKeyType !== 'ed25519' || typeof signature !== 'string' ||
      !/^[A-Za-z0-9_-]{86}$/.test(signature) ||
      !verify(null, cloudPayload(cfg, row), key, Buffer.from(signature, 'base64url')))
    throw Error('Unverified receipt');
  const { scope, ...receipt } = row;
  return { receipt, scope, sha: file.sha };
}
