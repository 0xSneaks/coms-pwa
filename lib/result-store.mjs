import { randomUUID } from 'node:crypto';
import { gh, insertRequest } from './order.mjs';
import { INDEX, indexPaths, sealResult } from './room-results.mjs';

export function resultStore({ repo, token }, fetchImpl) {
  const call = gh(fetchImpl, token);
  const url = path => '/repos/' + repo + '/contents/' + path;
  async function get(path, optional = false) {
    const { status, json } = await call('GET', url(path));
    if (optional && status === 404) return null;
    if (status !== 200 || typeof json?.content !== 'string' || json.content.length > 1500000 ||
        typeof json.sha !== 'string' || !json.sha.trim()) throw Error('Incomplete read');
    return { text: Buffer.from(json.content, 'base64').toString('utf8'), sha: json.sha };
  }
  async function put(path, text, sha) {
    const { status, json } = await call('PUT', url(path), {
      message: 'coms: Crew Room ' + path, content: Buffer.from(text).toString('base64'), sha,
    });
    if (status === 409 || status === 422) return false;
    if (status !== (sha ? 200 : 201) || !json?.content?.sha) throw Error('Write unconfirmed');
    const saved = await get(path);
    if (saved.sha !== json.content.sha || saved.text !== text) throw Error('Read-back mismatch');
    return saved.sha;
  }
  async function claim(path) {
    const marker = '# Crew Room assignment pending\n\n' + randomUUID() + '\n';
    return put(path, marker);
  }
  async function finish(path, text, sha) {
    // Lost acknowledgements can be reconciled without re-running the assignment.
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (await put(path, text, sha)) return true;
      } catch { /* Check the exact bytes before any retry. */ }
      const current = await get(path);
      if (current.text === text) return false;
      if (!sha || current.sha !== sha) break;
    }
    throw Error('Receipt unconfirmed');
  }
  async function update(path, change, retries = 3) {
    try {
      for (let i = 0; i < retries; i++) {
        const cur = await get(path, path === INDEX);
        const next = change(cur?.text);
        if (next === cur?.text || await put(path, next, cur?.sha)) return true;
      }
    } catch { /* The signed receipt can be linked again on replay. */ }
    return false;
  }
  function link({ path, line }, retries) {
    return update('BOARD.md', board => board.split('\n').includes(line) ? board : insertRequest(board, line), retries);
  }
  function index(cfg, path) {
    return update(INDEX, file => {
      const previous = indexPaths(cfg, file);
      if (previous.includes(path)) return file;
      return sealResult(cfg, INDEX, '# Recent Crew Room results\n',
        { kind: 'index', paths: [path, ...previous].slice(0, 3) });
    });
  }
  return { get, finish, claim, link, index };
}
