// Optional server-only notification. A timeout is ambiguous, so never retry.
const endpoint = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9_-]+\/fire$/;

export async function fireClaude(env, orderId, fetchImpl = fetch) {
  const url = env.CLAUDE_FIRE_URL?.trim();
  const token = env.CLAUDE_FIRE_TOKEN?.trim();
  if (!token || !url || !endpoint.test(url) || !/^[a-f0-9]{12}$/.test(orderId)) return;
  try {
    const response = await fetchImpl(url, {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3000),
      headers: {
        Authorization: 'Bearer ' + token,
        'anthropic-version': '2023-06-01',
        'anthropic-beta': 'experimental-cc-routine-2026-04-01',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ text: orderId })
    });
    // The response can contain a private session URL. Never expose it to callers.
    await response.body?.cancel();
  } catch {
    // The order is already durable. Do not log request details or fail delivery.
  }
}
