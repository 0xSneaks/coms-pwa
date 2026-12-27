import { randomBytes } from 'node:crypto';
import { generateAuthenticationOptions, verifyAuthenticationResponse } from '@simplewebauthn/server';
import { config, json, makeLimiter } from './handlers.mjs';
import { signToken, verifyToken } from './challenge-token.mjs';
import { digest, reviewIntent } from './review-store.mjs';

function validate(i) {
  if (i?.kind === 'review') return reviewIntent(i);
  if (
    i?.kind === 'view' &&
    Object.keys(i).length === 2 &&
    typeof i.code === 'string' &&
    /^[0-9a-f]{12}$/.test(i.code)
  )
    return;
  if (['share', 'inbox'].includes(i?.kind) && Object.keys(i).length === 1) return;
  throw Error();
}
// Explicit private preview relay. Keep only the most recent frame in memory.
// One owner, one session, two role-specific bearer capabilities, no persisted images.
function pairing(clock) {
  let room;
  const key = () => randomBytes(32).toString('hex');
  function expire() {
    if (room && (clock() >= room.until || clock() - room.lastHost > 6000 || clock() - room.lastViewer > 6000))
      room = null;
  }
  function open(i) {
    expire();
    if (i.kind === 'share') {
      if (room) throw Error();
      room = { code: randomBytes(6).toString('hex'), host: key(), lastHost: clock(), until: clock() + 90000 };
      const current = room.host;
      setTimeout(() => {
        if (room?.host === current) room = null;
      }, 90000).unref();
      return { code: room.code, key: room.host, until: room.until };
    }
    if (!room?.ready || room.viewer || i.code !== room.code) throw Error();
    room.viewer = key();
    room.lastViewer = clock();
    return { key: room.viewer, until: room.until };
  }
  function signal({ key, op, frame }) {
    expire();
    if (!room || typeof key !== 'string' || (room.host !== key && room.viewer !== key)) throw Error();
    const host = key === room.host;
    if (op === 'stop') {
      room = null;
      return { stopped: true };
    }
    if (host) {
      room.lastHost = clock();
      if (op === 'ready') room.ready = true;
      else if (op === 'pause') {
        room.paused = true;
        room.frame = null;
      } else if (op === 'frame') {
        if (
          !room.viewer ||
          typeof frame !== 'string' ||
          frame.length > 96000 ||
          !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(frame)
        )
          throw Error();
        room.frame = frame;
        room.paused = false;
        room.updated = clock();
      } else if (op !== 'poll') throw Error();
      return { paired: !!room.viewer };
    }
    if (op !== 'poll') throw Error();
    room.lastViewer = clock();
    if (clock() - room.updated > 2500) room.frame = null;
    return { frame: room.frame || null, paused: !!room.paused, updated: room.updated };
  }
  return { open, signal };
}
// Construct once in an isolated service with a persistent, server-only store.
export function privateConsole(store, clock = Date.now) {
  const pair = pairing(clock),
    limit = makeLimiter(80, 60000),
    signals = makeLimiter(600, 60000);
  return async function handle(req, env) {
    const cfg = config(env);
    if (!cfg.owner || cfg.secret.length < 32 || !store) return json(503, { error: 'Unavailable' });
    if (
      req.method !== 'POST' ||
      req.headers.get('origin') !== cfg.origin ||
      new URL(req.url).origin !== cfg.origin ||
      req.headers.get('content-type') !== 'application/json'
    )
      return json(403, { error: 'Forbidden' });
    try {
      const text = await req.text();
      if (text.length > 97000) throw Error();
      const body = JSON.parse(text),
        now = clock();
      if (body.action === 'signal') {
        if (!signals(now)) throw Error();
        return json(200, pair.signal(body));
      }
      if (text.length > 16384) throw Error();
      if (!limit(now)) return json(429, { error: 'Try later' });
      const i = body.intent;
      validate(i);
      const bind = digest(i),
        purpose = 'private-console-v1';
      if (body.action === 'options') {
        const options = await generateAuthenticationOptions({
          rpID: cfg.rpID,
          userVerification: 'required',
          timeout: 60000,
          allowCredentials: [{ id: cfg.owner.id, transports: cfg.owner.transports }],
        });
        return json(200, {
          options,
          token: signToken(cfg.secret, { purpose, bind, challenge: options.challenge, now, ttl: 60000 }),
        });
      }
      if (body.action !== 'confirm' || body.assertion?.id !== cfg.owner.id) throw Error();
      const t = verifyToken(cfg.secret, body.token, { purpose, now });
      if (t.b !== bind) throw Error();
      const verified = await verifyAuthenticationResponse({
        response: body.assertion,
        expectedChallenge: t.c,
        expectedOrigin: cfg.origin,
        expectedRPID: cfg.rpID,
        credential: cfg.owner,
        requireUserVerification: true,
      });
      if (!verified.verified) throw Error();
      store.consume(t.c, t.e);
      if (i.kind === 'share' || i.kind === 'view') return json(200, pair.open(i));
      if (i.kind === 'review') store.decide(i);
      return json(200, { items: store.list(), observed: clock() });
    } catch {
      return json(403, { error: 'Verification or request failed. Refresh to check state.' });
    }
  };
}
