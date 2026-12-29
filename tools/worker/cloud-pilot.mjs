// Private, persistent controller only. No HTTP route or environment switch.
import { Client, Size } from '@docker/sandbox-sdk';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { createHash, randomUUID } from 'node:crypto';
import { signToken, verifyToken } from '../../lib/challenge-token.mjs';
import { cloudTask as purpose, cloudThread, cloudRepo } from '../../lib/cloud-receipt.mjs';
import { cloudReturn } from './cloud-return.mjs';
import { probe } from './probe.mjs';

const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const options = { retryPolicy: { maxAttempts: 1 }, concurrencyChecks: true };
const disabled = Object.freeze({ state: 'disabled' });

// Host dependencies are privileged code, never deserialized request fields.
// The budget provider must enforce a hard account ceiling until confirmed deletion.
export function cloudPilot({ owner, rpID, origin, secret, account, policyId, policyRevision, db,
  budget, tokenSource, transport, receipts } = {}) {
  if (!owner?.id || !owner.publicKey || !rpID || origin !== 'https://' + rpID ||
      typeof policyRevision !== 'string' || !policyRevision || policyRevision.length > 160 ||
      !secret || secret.length < 32 ||
      !validId(account) || !validId(policyId) || !db?.location?.() || db.isTransaction ||
      !budget?.reserve || !tokenSource?.getToken || tokenSource.account !== account ||
      receipts?.key?.type !== 'private' || receipts.key.asymmetricKeyType !== 'ed25519' ||
      !receipts.token || (transport ? typeof receipts.fetchImpl !== 'function' : receipts.fetchImpl !== undefined))
    return { challenge: () => disabled, run: () => disabled, recover: () => disabled, status: () => disabled };

  const source = transport ? 'docker-cloud-test' : 'docker-cloud';
  const plan = Object.freeze({
    task: purpose, source, account, policyId, policyRevision, thread: cloudThread, command: '/bin/true',
    destination: cloudRepo,
    size: 'micro', seconds: 60, onTimeout: 'delete', maxAdditionalChargeCents: 0,
  });
  const scope = digest([plan, owner.id, rpID, origin]);
  const delivery = cloudReturn({ source, origin, scope, ownerId: owner.id }, receipts);
  const bind = id => digest([scope, id, delivery.publicKey]);
  const name = id => 'crew-' + id;
  const client = ({ cleanup, expires } = {}) => Client.cloud({ ...options,
    tokenSource: { getToken(signal) {
      if (tokenSource.account !== account) throw Error('Credential binding changed');
      return tokenSource.getToken(signal);
    } },
    fetch: async (input, init) => {
      const req = new Request(input, { ...init, redirect: 'error' });
      const { origin, pathname } = new URL(req.url);
      if (origin !== 'https://public-api.docker.com') throw Error('Unexpected host');
      // The SDK can issue an unconditional DELETE on a failed asynchronous create.
      // Only recovery may delete, after checking the stored ID, job and current revision.
      if (req.method === 'DELETE') {
        if (!cleanup || pathname !== '/v0/sandboxes/' + cleanup.resource ||
            req.headers.get('idempotency-key') !== cleanup.job + ':delete' ||
            !req.headers.has('if-match')) throw Error('Unverified cleanup');
      } else if (req.method !== 'GET') {
        if (cleanup || req.method !== 'POST' || !expires || Date.now() >= expires ||
            db.isTransaction) throw Error('Write refused');
      }
      req.signal.throwIfAborted();
      return (transport ?? fetch)(req);
    },
  });

  // One slot per controller. No reset, lease expiry or delete operation.
  if (!['wal', 'delete', 'persist', 'truncate'].includes(db.prepare('PRAGMA journal_mode').get().journal_mode))
    throw Error('A durable journal is required');
  db.exec(`PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS crew_pilot (
      slot INTEGER PRIMARY KEY CHECK(slot = 1), scope TEXT NOT NULL,
      job TEXT NOT NULL, resource TEXT, outcome TEXT NOT NULL, cleanup TEXT NOT NULL
    ) STRICT`);
  const read = () => db.prepare('SELECT * FROM crew_pilot WHERE slot=1').get();
  const claim = db.prepare("INSERT INTO crew_pilot VALUES (1, ?, ?, NULL, 'unknown', 'pending') ON CONFLICT(slot) DO NOTHING");
  const saveId = db.prepare('UPDATE crew_pilot SET resource=? WHERE job=? AND resource IS NULL');
  const saveOutcome = db.prepare("UPDATE crew_pilot SET outcome=? WHERE job=? AND cleanup='pending'");
  const closed = db.prepare("UPDATE crew_pilot SET cleanup='absent' WHERE job=? AND resource=?");
  function localStatus() {
    const row = read();
    if (!row) return { state: 'ready' };
    if (row.scope !== scope) return { state: 'blocked' };
    const state = row.cleanup === 'never-created' ? 'blocked' :
      row.cleanup === 'absent' && row.outcome !== 'unknown' ? row.outcome : 'reconcile';
    return { source, task: purpose, thread: plan.thread, id: row.job, state, cleanup: row.cleanup };
  }

  async function report(publish = false) {
    if (db.isTransaction) return disabled;
    const result = localStatus();
    if (!result.id || (result.cleanup === 'pending' && !read().resource)) return result;
    try {
      if (await delivery.confirm(result, publish)) return result;
    } catch { /* Preserve local completion, allow receipt-only recovery. */ }
    return { ...result, state: 'reconcile', delivery: 'unconfirmed' };
  }

  async function challenge() {
    if (db.isTransaction) return disabled;
    if (read()) return report();
    const id = randomUUID();
    const auth = await generateAuthenticationOptions({
      rpID, userVerification: 'required', timeout: 90000,
      allowCredentials: [{ id: owner.id, transports: owner.transports }],
    });
    return { id, plan, options: auth,
      token: signToken(secret, { purpose, challenge: auth.challenge, bind: bind(id), ttl: 90000 }) };
  }
  async function verify(proof) {
    if (!proof || Object.keys(proof).sort().join() !== 'assertion,id,token' ||
        !validId(proof.id) || proof.assertion?.id !== owner.id) throw Error();
    const grant = verifyToken(secret, proof.token, { purpose });
    if (grant.b !== bind(proof.id)) throw Error();
    const result = await verifyAuthenticationResponse({
      response: proof.assertion, expectedChallenge: grant.c, expectedOrigin: origin,
      expectedRPID: rpID, credential: owner, requireUserVerification: true,
    });
    if (!result.verified || Date.now() >= grant.e) throw Error();
    return grant.e;
  }

  // Recovery only inspects/removes the exact recorded resource. Never create from recovery.
  async function cleanup() {
    const row = read();
    if (!row || row.scope !== scope || row.cleanup === 'absent' || !validId(row.resource)) return;
    const sdk = client({ cleanup: row });
    const signal = AbortSignal.timeout(10000);
    const get = async () => {
      try { return await sdk.sandboxes.get(row.resource, { signal }); }
      catch (error) {
        if (error.statusCode === 404 && error.isNotFound) return null;
        throw error;
      }
    };
    try {
      const box = await get();
      if (!box && row.outcome === 'unknown') return;
      if (box) {
        const info = box.info();
        if (info.id !== row.resource || info.displayName !== name(row.job) ||
            info.labels?.['job-id'] !== row.job || !info.etag) return;
        await box.delete({ signal, idempotencyKey: row.job + ':delete' });
        if (await get()) return;
      }
      closed.run(row.job, row.resource);
    } catch { /* Ambiguous deletion remains pending. */ }
  }

  async function recover() {
    if (db.isTransaction) return disabled;
    await cleanup();
    return report(true);
  }

  async function run(proof, cancel) {
    let expires, id;
    try {
      const approval = { ...proof };
      id = approval.id;
      expires = await verify(approval);
    } catch { return { state: 'denied' }; }
    if (read()) return report();
    const signal = AbortSignal.any([AbortSignal.timeout(45000), ...(cancel ? [cancel] : [])]);
    const covered = async () => {
      if (signal.aborted) return false;
      const hold = await budget.reserve({ id, ...plan }, signal);
      return hold?.account === account && hold.job === id && hold.maxAdditionalChargeCents === 0 &&
        hold.enforcedUntilDeletion === true && Date.now() < expires && !signal.aborted;
    };
    try {
      if (!(await covered())) return { state: 'budget-blocked' };
    } catch { return { state: 'budget-blocked' }; }
    if (db.isTransaction) return disabled;
    if (claim.run(scope, id).changes !== 1) return report();
    try {
      if (!await delivery.claim(id)) return report();
    } catch { return report(); }

    let submitted = false;
    try {
      if (signal.aborted || Date.now() >= expires || db.isTransaction) throw Error();
      const sdk = client({ expires });
      const features = await sdk.features.get({ signal });
      const required = ['policy.get', 'operation.get', 'sandbox.create', 'sandbox.get', 'sandbox.delete',
        'process.start', 'process.get', 'networkpolicy.get'];
      if (!required.every(action => features.actions[action]?.served) ||
          !['on_timeout', 'policy_ids'].every(input => features.actions['sandbox.create'].inputs?.includes(input)) ||
          Date.now() >= expires || signal.aborted) throw Error();
      const policy = (await sdk.policies.get(policyId, { signal })).info();
      if (policy.id !== policyId || policy.etag !== policyRevision || !policy.enabled ||
          policy.managedBy !== 'owner' || policy.approval !== 'none' ||
          policy.appliesTo !== 'attached_sandboxes' || !policy.rules.length ||
          policy.rules.some(r => r.decision !== 'deny' || r.excludedTargets?.length) ||
          Date.now() >= expires || signal.aborted) throw Error();
      submitted = true;
      const operation = await sdk.sandboxes.beginCreate({
        signal, idempotencyKey: id + ':create', displayName: name(id), labels: { 'job-id': id },
        size: Size.micro, timeoutSeconds: plan.seconds, onTimeout: plan.onTimeout,
        policyIds: [policyId], automaticBinding: false,
      });
      const resource = operation.resourceId;
      if (!validId(resource) || saveId.run(resource, id).changes !== 1) throw Error();
      const box = await operation.wait({ signal });
      const info = box.info();
      const outcome = info.displayName === name(id) && info.etag
        ? await probe(box, { id, resource, signal }) : 'blocked';
      saveOutcome.run(outcome, id);
    } catch {
      if (!submitted) {
        db.prepare("UPDATE crew_pilot SET outcome='blocked', cleanup='never-created' WHERE job=? AND resource IS NULL").run(id);
        return report(true);
      }
      // No retry after a potentially accepted creation.
    }
    return recover();
  }
  return { challenge, run, status: () => report(), recover };
}
