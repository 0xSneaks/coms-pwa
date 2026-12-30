import { parentPort, workerData } from 'node:worker_threads';

// Fixed, data-only job. No agent-supplied code, commands, tokens or document bodies.
function index(rows) {
  const map = new Map();
  for (const [id, state] of rows) map.set(id, map.has(id) ? 'AMBIGUOUS' : state);
  return map;
}

const board = index(workerData.board);
const registry = index(workerData.registry);
const differences = [];
let compared = 0;
for (const id of [...board.keys()].sort((a, b) => b - a)) {
  if (!registry.has(id)) continue;
  compared++;
  const a = board.get(id), b = registry.get(id);
  if (a !== b || a === 'AMBIGUOUS') differences.push('#' + id + ' · board ' + a + ' / registry ' + b);
}
parentPort.postMessage({
  compared, count: differences.length, examples: differences.slice(0, 12),
  boardOnly: board.size - compared, registryOnly: registry.size - compared,
});
