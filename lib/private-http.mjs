// Dedicated loopback HTTP adapter for one stateful host. Never forward cookies,
// bodies, bearer keys, or screen frames to logs. The proxy owns TLS.
import { privateService } from './private-service.mjs';
import { config } from './handlers.mjs';

export function privateHTTP(db, principals, env) {
  const service = privateService(db, principals);
  return async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const finish = (status) => {
      res.writeHead(status);
      res.end();
    };
    try {
      const cfg = config(env);
      const origin = new URL(cfg.origin);
      if (
        !cfg.owner ||
        cfg.secret.length < 32 ||
        origin.origin !== cfg.origin ||
        (origin.protocol !== 'https:' && origin.hostname !== 'localhost')
      )
        return finish(503);
      if (!['/api/private-console', '/api/private-requests'].includes(req.url)) return finish(404);
      if (
        req.method !== 'POST' ||
        req.headers.host !== origin.host ||
        req.headers['content-type'] !== 'application/json' ||
        req.headers['content-encoding']
      )
        return finish(403);
      const chunks = [];
      let bytes = 0;
      const max = req.url === '/api/private-console' ? 97000 : 12000;
      for await (const c of req) {
        bytes += c.length;
        if (bytes > max) return finish(413);
        chunks.push(c);
      }
      const out = await service(
        new Request(origin.origin + req.url, {
          method: 'POST',
          headers: req.headers,
          body: Buffer.concat(chunks),
        }),
        env,
      );
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(await out.text());
    } catch {
      finish(503);
    }
  };
}
