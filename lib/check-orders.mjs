import { Worker } from 'node:worker_threads';
import { writeOrder, GitHubError, etParts } from './order.mjs';
import { openResult, sealResult } from './room-results.mjs';

function states(text, pattern) {
  const entries = Array.from(text.matchAll(pattern), m => [m[1], m[2]]);
  if (!entries.length || entries.length > 5000) throw Error('Unexpected ticket source');
  return entries;
}

export function compareTickets(board, registry) {
  const workerData = {
    board: states(board, /^- (?:\[[^\]\n]+\] [^·\n]+ · )?\*\*#(\d{1,8})\*\* \[([A-Z ]{2,24})\]/gm),
    registry: states(registry, /^## #(\d{1,8}) · ([A-Z ]{2,24}) · /gm),
  };
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./ticket-check.mjs', import.meta.url), {
      workerData, env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 32 },
    });
    const timer = setTimeout(() => { reject(Error('Check timed out')); void worker.terminate(); }, 4000);
    let result;
    worker.once('message', value => { result = value; });
    worker.once('error', reject);
    worker.once('exit', code => {
      clearTimeout(timer);
      if (code === 0 && result) resolve(result);
      else reject(Error('Check exited'));
    });
  });
}

export async function checkOrder(cfg, fetchImpl, nonce, issued) {
  const path = 'worker-receipts/ticket-' + nonce + '.md';
  const get = async (name, optional = false) => {
    const res = await fetchImpl('https://api.github.com/repos/' + cfg.repo + '/contents/' + name, {
      method: 'GET', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000),
      headers: { Authorization: 'Bearer ' + cfg.token, Accept: 'application/vnd.github+json' },
    });
    if (optional && res.status === 404) return null;
    if (!res.ok) throw Error('Read failed');
    const payload = await res.json();
    if (typeof payload.content !== 'string' || payload.content.length > 1500000 || !payload.sha)
      throw Error('Incomplete source');
    return { text: Buffer.from(payload.content, 'base64').toString('utf8'), sha: payload.sha };
  };
  const previous = await get(path, true);
  let file = previous?.text;
  if (!previous) {
    const [board, tickets] = await Promise.all([get('BOARD.md'), get('TICKETS.md')]);
    const { compared, count, examples, boardOnly, registryOnly } = await compareTickets(board.text, tickets.text);
    if (!compared) throw Error('No comparable records');
    const content = [compared + ' shared tickets checked · ' + count + ' status mismatches',
      'Board only ' + boardOnly + ' · Registry only ' + registryOnly, ...examples,
      ...(count > examples.length ? ['Showing the first ' + examples.length] : [])].join('\n');
    const data = { project: 'ai-coms', topic: 'Compare board and ticket states', kind: 'audit',
      at: issued.toISOString(), replies: [{ label: 'Ticket check', content }],
      sources: { board: board.sha, tickets: tickets.sha } };
    file = sealResult(cfg, path, '# Ticket check\n\n' + content + '\n', data);
  }
  const data = openResult(cfg, path, file);
  if (data?.kind !== 'audit' || data.at !== issued.toISOString()) throw Error('Unverified previous result');
  const { date, time } = etParts(issued);
  const line = '- [ticket-check → sneaks] ai-coms · Ticket comparison · ' + date + ' ' + time + ' ET → [room result](' + path + ')';
  let boardUpdated;
  try {
    ({ boardUpdated } = await writeOrder({ fetchImpl, repo: cfg.repo, token: cfg.token, order: { path, file, date, line } }));
  } catch (error) {
    if (!(error instanceof GitHubError && error.duplicate)) throw error;
    boardUpdated = true;
  }
  const saved = await get(path);
  if (saved.text !== file) throw Error('Receipt unconfirmed');
  return { ok: true, boardUpdated, orderPath: path, result: { ...data, path } };
}
