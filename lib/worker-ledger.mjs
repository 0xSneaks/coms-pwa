// Single, versioned owner rehearsal. A pending record is never a lease to rerun.
import { createHmac, timingSafeEqual } from 'node:crypto';

export const task = 'crew-receipt-v1';
export const thread = 'crew-room';
export const source = 'docker-sdk-fixture';
const path = 'worker-receipts/' + task + '.json';
const states = ['claimed', 'completed', 'failed', 'reconcile'];

export function workerLedger(cfg, fetchImpl) {
  const url = 'https://api.github.com/repos/' + cfg.repo + '/contents/' + path;
  const headers = {
    Authorization: 'Bearer ' + cfg.token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'coms-pwa',
  };
  function stamp(row) {
    return createHmac('sha256', cfg.secret)
      .update(JSON.stringify(['worker-ledger-v1', cfg.repo, cfg.origin, cfg.owner.id, row]))
      .digest();
  }
  function serialize(id, state) {
    const row = { task, thread, source, id, state };
    return JSON.stringify({ ...row, mac: stamp(row).toString('hex') }) + '\n';
  }
  const options = { redirect: 'error', cache: 'no-store' };
  async function read() {
    const res = await fetchImpl(url, {
      ...options, method: 'GET', headers, signal: AbortSignal.timeout(5000),
    });
    if (res.status === 404) return null;
    if (res.status !== 200) throw Error('Receipt unavailable');
    const file = await res.json();
    if (typeof file.content !== 'string' || file.content.length > 2048 || !file.sha)
      throw Error('Invalid receipt');
    const { id, state, mac, ...fields } = JSON.parse(Buffer.from(file.content, 'base64').toString('utf8'));
    if (Object.keys(fields).sort().join() !== 'source,task,thread' ||
        typeof id !== 'string' || !/^[0-9a-f]{12}$/.test(id) || !states.includes(state) ||
        fields.source !== source || fields.thread !== thread || fields.task !== task ||
        typeof mac !== 'string' || !/^[0-9a-f]{64}$/.test(mac) ||
        !timingSafeEqual(Buffer.from(mac, 'hex'), stamp({ task, thread, source, id, state })))
      throw Error('Unverified receipt');
    return { id, state, sha: file.sha };
  }

  async function write(id, state, sha) {
    const res = await fetchImpl(url, {
      ...options, method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Worker fixture ' + state,
        content: Buffer.from(serialize(id, state)).toString('base64'),
        sha,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (res.status !== (sha ? 200 : 201)) throw Error('Write unconfirmed');
    const saved = await res.json();
    if (!saved.content?.sha) throw Error('No revision');
    return saved.content.sha;
  }

  async function status() {
    const row = await read();
    return { task, thread, source, state: row?.state ?? 'empty', id: row?.id ?? null };
  }
  async function run(id, execute) {
    const prior = await status();
    if (prior.state !== 'empty') return prior;
    let revision;
    try {
      revision = await write(id, 'claimed');
    } catch {
      // A conflict or a lost reply never grants permission to start.
      const observed = await status();
      if (observed.state === 'empty') throw Error('Claim unconfirmed');
      return observed;
    }
    const current = await read();
    if (current?.id !== id || current.sha !== revision || current.state !== 'claimed')
      throw Error('Claim changed');
    let state = 'reconcile';
    try {
      const result = await execute({ id, thread, task });
      if (result?.source === source && result.id === id && result.task === task &&
          result.thread === thread && result.cleanup === 'deleted') {
        state = result.state === 'completed' ? 'completed' : 'failed';
      }
    } catch { /* Unknown completion. Do not run the task a second time. */ }
    try {
      await write(id, state, revision);
    } catch { /* Read independently even if the final PUT lost its response. */ }
    const observed = await status();
    if (observed.id !== id || observed.state !== state) throw Error('Completion unconfirmed');
    return observed;
  }
  return { run, status };
}
