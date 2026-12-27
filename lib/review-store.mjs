// A single private SQLite authority. Never open a database in public/ or agent-writable storage.
import { createHash, randomUUID } from 'node:crypto';
export const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex');
const exact = (obj, keys) =>
  obj && Object.keys(obj).length === keys.length && keys.every((k) => Object.hasOwn(obj, k));
const safe = (s) =>
  typeof s === 'string' &&
  s.trim() === s &&
  s.length > 0 &&
  s.length <= 500 &&
  !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s);
const keys = [
  'project',
  'source',
  'action',
  'reason',
  'target',
  'scope',
  'risk',
  'cost',
  'impact',
  'rollback',
  'revision',
  'expires',
];
export const decisions = ['Approve', 'Deny', 'Request changes'];
export function reviewIntent(i) {
  if (
    !i ||
    !decisions.includes(i.choice) ||
    !exact(i, ['kind', 'id', 'hash', 'choice', 'note']) ||
    i.kind !== 'review' ||
    !safe(i.id) ||
    !safe(i.hash) ||
    (i.note !== '' && !safe(i.note))
  )
    throw Error();
}
export function reviewStore(db, agents, clock = Date.now) {
  db.exec(`CREATE TABLE IF NOT EXISTS queue(
 id TEXT PRIMARY KEY, agent TEXT NOT NULL, source TEXT NOT NULL,
 hash TEXT UNIQUE NOT NULL, body TEXT NOT NULL, expires INTEGER NOT NULL,
 receipt TEXT, ack INTEGER, parent TEXT UNIQUE);
 CREATE UNIQUE INDEX IF NOT EXISTS revisions ON queue(source,json_extract(body,'$.revision'));
 CREATE TABLE IF NOT EXISTS consumed(challenge TEXT PRIMARY KEY, untilMs INTEGER NOT NULL);`);
  const one = (id) => db.prepare('SELECT * FROM queue WHERE id=?').get(id);
  function read(row) {
    const receipt = JSON.parse(row.receipt);
    return {
      ...JSON.parse(row.body),
      id: row.id,
      hash: row.hash,
      receipt,
      ack: row.ack,
      state: receipt?.choice ?? (row.expires <= clock() ? 'Expired' : 'Pending'),
    };
  }
  // Identity comes from an authenticated adapter, never from the request payload.
  function adapter(agent) {
    if (!agents.has(agent) || !safe(agent)) throw Error();
    return {
      submit(data) {
        const now = clock();
        if (
          !exact(data, keys) ||
          !keys.slice(0, -1).every((k) => safe(data[k])) ||
          !['Low', 'Medium', 'High'].includes(data.risk) ||
          !Number.isSafeInteger(data.expires) ||
          data.expires <= now ||
          data.expires > now + 7 * 86400000 ||
          !/^https:\/\/github\.com\/0xSneaks\/[\w-]+\/(issues|pull)\/[1-9]\d*$/.test(data.source)
        )
          throw Error();
        const item = { agent, ...Object.fromEntries(keys.map((k) => [k, data[k]])) };
        const hash = digest(item),
          id = randomUUID();
        const existing = db
          .prepare('SELECT * FROM queue WHERE source=? ORDER BY rowid DESC LIMIT 1')
          .get(item.source);
        if (existing) {
          if (existing.agent !== agent) throw Error();
          if (existing.hash === hash) return existing.id;
          if (
            read(existing).state !== 'Request changes' ||
            JSON.parse(existing.body).revision === item.revision
          )
            throw Error();
        }
        db.prepare('INSERT INTO queue(id,agent,source,hash,body,expires,parent) VALUES(?,?,?,?,?,?,?)').run(
          id,
          agent,
          item.source,
          hash,
          JSON.stringify(item),
          item.expires,
          existing?.id ?? item.source,
        );
        return id;
      },
      receipt(id) {
        const row = one(id);
        if (row?.agent !== agent) throw Error();
        return JSON.parse(row.receipt);
      },
      acknowledge(id, receiptId) {
        const row = one(id);
        if (row?.agent !== agent || !row.receipt || JSON.parse(row.receipt).id !== receiptId) throw Error();
        db.prepare('UPDATE queue SET ack=? WHERE id=? AND ack IS NULL').run(clock(), id);
      },
    };
  }
  function consume(challenge, until) {
    const now = clock();
    if (until <= now) throw Error();
    db.prepare('DELETE FROM consumed WHERE untilMs<=?').run(now);
    db.prepare('INSERT INTO consumed VALUES(?,?)').run(challenge, until);
  }
  function decide(i) {
    reviewIntent(i);
    const now = clock(),
      row = one(i.id);
    if (!row || row.hash !== i.hash || digest(JSON.parse(row.body)) !== i.hash || !agents.has(row.agent))
      throw Error();
    const receipt = { ...i, requestId: i.id, id: randomUUID(), at: now, advisory: true };
    const result = db
      .prepare('UPDATE queue SET receipt=? WHERE id=? AND hash=? AND receipt IS NULL AND expires>?')
      .run(JSON.stringify(receipt), i.id, i.hash, now);
    if (result.changes !== 1) throw Error();
  }
  return {
    adapter,
    consume,
    decide,
    list: () => db.prepare('SELECT * FROM queue ORDER BY rowid DESC').all().map(read),
  };
}
