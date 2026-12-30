import { Worker } from 'node:worker_threads';
import { etParts } from './order.mjs';
import { resultStore } from './result-store.mjs';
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
    let result, failure;
    const timer = setTimeout(() => { failure = Error('Check timed out'); void worker.terminate(); }, 4000);
    worker.once('message', value => { result = value; });
    worker.once('error', error => { failure = error; });
    worker.once('exit', code => {
      clearTimeout(timer);
      if (failure) reject(failure);
      else if (code === 0 && result) resolve(result);
      else reject(Error('Check exited'));
    });
  });
}

export async function checkOrder(cfg, fetchImpl, nonce, issued) {
  const path = 'worker-receipts/ticket-' + nonce + '.md';
  const { get, finish, claim, index, link } = resultStore(cfg, fetchImpl);
  const previous = await get(path, true);
  let file = previous?.text;
  if (!previous) {
    const [board, tickets] = await Promise.all([get('BOARD.md'), get('TICKETS.md')]);
    const sha = await claim(path);
    if (!sha) throw Error('Check already reserved');
    const { compared, count, examples, boardOnly, registryOnly } = await compareTickets(board.text, tickets.text);
    if (!compared) throw Error('No comparable records');
    const content = [compared + ' shared tickets checked · ' + count + ' status mismatches',
      'Board only ' + boardOnly + ' · Registry only ' + registryOnly, ...examples,
      ...(count > examples.length ? ['Showing the first ' + examples.length] : [])].join('\n');
    const data = { project: 'ai-coms', topic: 'Compare board and ticket states', kind: 'audit',
      at: issued.toISOString(), replies: [{ label: 'Ticket check', content }],
      cleanup: 'exited', sources: { board: board.sha, tickets: tickets.sha } };
    file = sealResult(cfg, path, '# Ticket check\n\n' + content + '\n', data);
    await finish(path, file, sha);
  }
  const data = openResult(cfg, path, file);
  if (data?.kind !== 'audit' || data.at !== issued.toISOString()) throw Error('Unverified previous result');
  const { date, time } = etParts(issued);
  const line = '- [ticket-check → sneaks] ai-coms · Ticket comparison · ' + date + ' ' + time + ' ET → [room result](' + path + ')';
  const roomIndexed = await index(cfg, path);
  const boardUpdated = await link({ path, line });
  return { ok: true, boardUpdated, roomIndexed, orderPath: path, result: { ...data, path } };
}
