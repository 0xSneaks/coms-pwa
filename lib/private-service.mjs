// Mount only on one trusted stateful Node host. No public Vercel route or agent
// enrollment. The service operator supplies an isolated DB and per-agent key hashes.
import { createHash } from 'node:crypto';
import { json, makeLimiter } from './handlers.mjs';
import { privateConsole } from './private-console.mjs';
import { reviewStore } from './review-store.mjs';

export function privateService(db, principals) {
  const identities = new Map();
  const agents = new Set();
  for (const { agent, sha256 } of principals) {
    if (
      typeof agent !== 'string' ||
      !/^[a-z][a-z0-9-]{0,63}$/.test(agent) ||
      ['owner', 'sneaks'].includes(agent) ||
      typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256) ||
      identities.has(sha256) ||
      agents.has(agent)
    )
      throw Error('Invalid agent configuration');
    identities.set(sha256, agent);
    agents.add(agent);
  }
  const store = reviewStore(db, agents);
  const owner = privateConsole(store);
  const limit = makeLimiter(100, 60000);
  return async (req, env) => {
    const path = new URL(req.url).pathname;
    if (path === '/api/private-console') return owner(req, env);
    if (path !== '/api/private-requests') return json(404, { error: 'Unknown endpoint' });
    // Server-to-server only. No cookie or browser principal.
    try {
      if (
        req.method !== 'POST' ||
        req.headers.has('origin') ||
        req.headers.has('cookie') ||
        req.headers.get('content-type') !== 'application/json' ||
        !limit(Date.now())
      )
        throw Error();
      const key = /^Bearer ([0-9a-f]{64})$/.exec(req.headers.get('authorization'))?.[1];
      if (!key) throw Error();
      const identity = identities.get(createHash('sha256').update(key).digest('hex'));
      const adapter = store.adapter(identity);
      const raw = await req.text();
      if (raw.length > 12000) throw Error();
      const b = JSON.parse(raw);
      if (b.op === 'submit') return json(201, { id: adapter.submit(b.request) });
      if (b.op === 'receipt') return json(200, { receipt: adapter.receipt(b.id) });
      if (b.op === 'ack') {
        adapter.acknowledge(b.id, b.receiptId);
        return json(200, { acknowledged: true });
      }
    } catch {
      /* Hide IDs and authentication failures alike. */
    }
    return json(403, { error: 'Request refused' });
  };
}
