import { Worker } from 'node:worker_threads';
import { cleanReply, DISCUSSION_MAX_MESSAGES, PANEL_MODELS } from './exp-panel.mjs';

const unavailable = () => ({ status: 'unavailable', replies: [], reason: 'Panel unavailable' });

// Fixed panel logic only. The worker receives no environment, HTTP headers or tools.
export async function dispatchPanel(input, now, key, fetchImpl, signal, onReply) {
  if (!key || signal?.aborted) return unavailable();
  const stop = new AbortController();
  const limit = input.discussion ? DISCUSSION_MAX_MESSAGES + 1 : PANEL_MODELS.length;
  let worker, result, calls = 0;
  try {
    worker = new Worker(new URL('./panel-worker.mjs', import.meta.url), {
      workerData: { text: input.text, project: input.project, discussion: input.discussion, now },
      env: {}, execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 48 },
    });
  } catch { return unavailable(); }
  async function broker({ id, request }) {
    const { model, messages, max_tokens } = request;
    if (stop.signal.aborted || ++calls > limit || id !== calls ||
        !PANEL_MODELS.some(m => m.id === model) || ![300, 400].includes(max_tokens) ||
        messages?.length !== 1 || typeof messages[0]?.content !== 'string' ||
        messages[0].content.length > 24000) return null;
    const res = await fetchImpl('https://api.experientiallabs.ai/v1/chat/completions', {
      method: 'POST', redirect: 'error', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, max_tokens, messages: [{ role: 'user', content: messages[0].content }] }),
      signal: AbortSignal.any([stop.signal, AbortSignal.timeout(20000)]),
    });
    if (!res.ok) return null;
    const content = (await res.json()).choices?.[0]?.message?.content;
    return typeof content === 'string' ? content.slice(0, 8000) : null;
  }
  return new Promise(resolve => {
    function cancel() {
      stop.abort();
      void worker.terminate();
    }
    const timer = setTimeout(cancel, input.discussion ? 85000 : 23000);
    signal?.addEventListener('abort', cancel, { once: true });
    worker.on('message', async msg => {
      if (msg.result) { result = msg.result; return; }
      const content = await broker(msg).catch(() => null);
      const model = PANEL_MODELS.find(m => m.id === msg.request.model);
      if (onReply && !stop.signal.aborted && model && cleanReply(content) && msg.request.max_tokens === (input.discussion ? 300 : 400))
        onReply({ label:model.label, content:cleanReply(content) });
      if (!stop.signal.aborted) worker.postMessage({ id: msg.id, content });
    });
    worker.once('error', cancel);
    worker.once('exit', code => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      const success = !stop.signal.aborted && !code && result;
      stop.abort();
      resolve(success ? { ...result, cleanup: 'exited' } : unavailable());
    });
    if (signal?.aborted) cancel();
  });
}
