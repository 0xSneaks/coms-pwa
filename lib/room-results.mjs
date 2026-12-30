import { createHmac, timingSafeEqual } from 'node:crypto';

function tag(cfg, path, body) {
  return createHmac('sha256', cfg.secret)
    .update(JSON.stringify(['room-result-v1', cfg.repo, cfg.origin, cfg.owner.id, path, body]))
    .digest();
}

// Keep human-readable Markdown. Never infer speakers or results from Markdown headings.
export function sealResult(cfg, path, markdown, result) {
  const data = Buffer.from(JSON.stringify(result)).toString('base64');
  const body = markdown + '\n<!-- room-v1 ' + data;
  return body + '.' + tag(cfg, path, body).toString('base64url') + ' -->\n';
}

export function openResult(cfg, path, file) {
  if (typeof file !== 'string' || file.length > 400000) return null;
  const mark = /\n<!-- room-v1 ([a-zA-Z0-9+/=]+)\.([\w-]{43}) -->\n$/.exec(file);
  if (!mark) return null;
  const body = file.slice(0, file.lastIndexOf('.'));
  const mac = tag(cfg, path, body);
  if (!timingSafeEqual(mac, Buffer.from(mark[2], 'base64url')) || mac.toString('base64url') !== mark[2]) return null;
  return JSON.parse(Buffer.from(mark[1], 'base64').toString());
}

export const INDEX = 'worker-receipts/room-index.md';
const allowed = /^(?:orders\/\d{4}-\d\d-\d\d_\d{4}_[a-f0-9]{12}_panel\.md|worker-receipts\/ticket-[a-f0-9]{12}\.md)$/;

export function indexPaths(cfg, file) {
  const data = openResult(cfg, INDEX, file);
  return data?.kind === 'index' && Array.isArray(data.paths)
    ? data.paths.filter(p => typeof p === 'string' && allowed.test(p)).slice(0, 3) : [];
}

export async function roomResults(cfg, board, read) {
  const paths = new Set(indexPaths(cfg, await read(INDEX)));
  for (const line of (board || '').split('\n').reverse()) {
    if (paths.size === 3) break;
    const m = /^- \[(?:exp-panel|ticket-check) → sneaks\] .* → \[room result\]\((orders\/\d{4}-\d\d-\d\d_\d{4}_[a-f0-9]{12}_panel\.md|worker-receipts\/ticket-[a-f0-9]{12}\.md)\)$/.exec(line);
    if (m) paths.add(m[1]);
  }
  return Promise.all([...paths].map(async path => {
    try {
      const data = openResult(cfg, path, await read(path));
      if (data) return { ...data, path };
    } catch { /* Never substitute board text for a verified result. */ }
    return { path, unavailable: true };
  }));
}
