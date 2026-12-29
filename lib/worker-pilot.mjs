import { createHash } from 'node:crypto';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { config, json, makeLimiter, readJson } from './handlers.mjs';
import { signToken, verifyToken } from './challenge-token.mjs';
import { source, task, thread, workerLedger } from './worker-ledger.mjs';
import { runFixture } from './worker-preview.mjs';
import { cloudTask, readCloud } from './cloud-receipt.mjs';

const allow = makeLimiter(20, 600000);
export async function handleWorkerPilot(request, env, deps = {}) {
  const cfg = config(env);
  const cloud = cfg.cloudReceipt;
  if (!cfg.ownerPilot && !cloud) return json(404, { error: 'Disabled' });
  if (!cfg.owner || cfg.secret.length < 32 || !cfg.token)
    return json(503, { error: 'Worker service unavailable' });
  const { body, error } = await readJson(request, cfg);
  if (error) return error;
  const { action, intent, assertion } = body;
  const keys = action === 'options' ? 'action,intent' : 'action,assertion,intent,token';
  if (Object.keys(body).sort().join() !== keys || !['options', 'verify'].includes(action) ||
      !(cloud ? ['cloud-status'] : ['run', 'status']).includes(intent))
    return json(400, { error: 'Unknown worker action' });
  const now = deps.now ?? Date.now();
  if (!(deps.limit ?? allow)(now)) return json(429, { error: 'Wait before trying again' });
  // The fixed job, owner, origin, destination, operation and zero budget travel together.
  const purpose = cloud ? 'worker-cloud-read-v1' : 'worker-owner-fixture-v1';
  const publicKey = cloud ? env.WORKER_RECEIPT_PUBLIC_KEY : null;
  const bind = createHash('sha256').update(JSON.stringify([
    cfg.origin, cfg.rpID, cfg.repo, cfg.owner.id, cloud || source, cloud ? cloudTask : task, thread, intent, 0,
    ...(cloud ? [publicKey] : []),
  ])).digest('hex');
  if (action === 'options') {
    const options = await generateAuthenticationOptions({
      rpID: cfg.rpID, userVerification: 'required', timeout: 90000,
      allowCredentials: [{ id: cfg.owner.id, transports: cfg.owner.transports }],
    });
    return json(200, { options, token: signToken(cfg.secret, { purpose, challenge: options.challenge, bind, now }) });
  }
  let grant;
  try {
    grant = verifyToken(cfg.secret, body.token, { purpose, now });
    if (grant.b !== bind || assertion?.id !== cfg.owner.id) throw Error();
    const result = await verifyAuthenticationResponse({
      response: assertion, expectedChallenge: grant.c, expectedOrigin: cfg.origin,
      expectedRPID: cfg.rpID, credential: cfg.owner, requireUserVerification: true,
    });
    if (!result.verified) throw Error();
  } catch {
    return json(401, { error: 'Owner verification required' });
  }
  try {
    if (cloud) {
      const { receipt } = await readCloud({
        source: cloud, origin: cfg.origin, ownerId: cfg.owner.id, token: cfg.token, publicKey,
      }, deps.fetch ?? fetch);
      return json(200, receipt);
    }
    const ledger = workerLedger(cfg, deps.fetch ?? fetch);
    if (intent === 'status') return json(200, await ledger.status());
    const receipt = await ledger.run(grant.n, job => {
      if (request.signal.aborted || (deps.now ?? Date.now()) > grant.e) throw Error();
      return runFixture(job, AbortSignal.any([request.signal, AbortSignal.timeout(8000)]));
    });
    return json(200, receipt);
  } catch {
    return json(503, { error: 'Result unconfirmed. Check the saved receipt.' });
  }
}
