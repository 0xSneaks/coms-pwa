import { parentPort, workerData } from 'node:worker_threads';
import { askPanel, runDiscussion, OPENAI_MODELS } from './exp-panel.mjs';

// Only structured model requests cross the port. Credentials stay in the parent.
let sequence = 0;
const pending = new Map();
parentPort.on('message', ({ id, content }) => {
  const resolve = pending.get(id);
  if (!resolve) return;
  pending.delete(id);
  resolve({ ok: !!content, json: async () => ({ choices: [{ message: { content } }] }) });
});
function requestModel(_url, { body }) {
  const id = ++sequence;
  return new Promise(resolve => {
    pending.set(id, resolve);
    parentPort.postMessage({ id, request: JSON.parse(body) });
  });
}
const run = workerData.discussion ? runDiscussion : askPanel;
const result = await run({ ...workerData, key: 'broker', fetchImpl: requestModel, extraModels: workerData.includeOpenAi ? OPENAI_MODELS : [] });
parentPort.postMessage({ result });
parentPort.close();
