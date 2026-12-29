import { verifyWorker } from './send.js';

const messages = {
  empty: 'No saved run found.',
  claimed: 'Claim recorded. Completion unconfirmed. Check again before taking further action.',
  completed: 'SDK simulation completed. Cleanup verified in the simulation.',
  failed: 'Simulation failed. No automatic retry.',
  reconcile: 'Cleanup or execution unconfirmed. Review the saved record.',
};

function cloudMessage(data, source) {
  if (data.task !== 'worker-cloud-probe-v1' || data.thread !== 'crew-room' || data.source !== source ||
      typeof data.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(data.id))
    throw Error();
  const outcome = {
    'claimed/pending': 'Claim recorded. Completion unknown. Do not retry.',
    'reconcile/pending': 'Cleanup unconfirmed. Review required.',
    'reconcile/absent': 'Sandbox absent. Execution outcome unknown.',
    'blocked/never-created': 'Blocked before creation.',
    'blocked/absent': 'Execution blocked. Sandbox absent.',
    'failed/absent': 'Probe failed. Sandbox absent.',
    'completed/absent': 'Probe completed. Sandbox absent.',
  }[data.state + '/' + data.cleanup];
  if (!outcome) throw Error();
  return 'Verified receipt · ' + data.id.slice(0, 8) + ' · ' + outcome;
}

export function ownerWorker({ btn, redraw, verify = verifyWorker }) {
  let current, result, resultSource;
  function reset() {
    current?.abort();
    current = result = resultSource = undefined;
  }
  async function act(intent, cloud = null) {
    if (current || !(cloud ? ['cloud-status'] : ['run', 'status']).includes(intent)) return;
    const operation = new AbortController();
    current = operation;
    resultSource = cloud;
    result = 'Waiting for owner verification…';
    redraw();
    try {
      const data = await verify(intent, operation.signal);
      if (current !== operation) return;
      if (cloud) result = cloudMessage(data, cloud);
      else {
        if (data.task !== 'crew-receipt-v1' || data.thread !== 'crew-room' ||
            data.source !== 'docker-sdk-fixture' || !Object.hasOwn(messages, data.state) ||
            (data.state === 'empty' ? data.id !== null : !/^[a-f0-9]{12}$/.test(data.id))) throw Error();
        result = messages[data.state];
      }
    } catch {
      if (current !== operation) return;
      result = 'Result unverified. Use Check receipt to confirm the saved state.';
    }
    current = undefined;
    redraw();
  }
  function view(page, cloud = null) {
    if (result && resultSource !== cloud) reset();
    if (page === 'Room' && !result) return '';
    if (cloud) {
      const title = cloud === 'docker-cloud' ? 'Docker Cloud receipt' : 'Offline controller test';
      const check = page === 'Workers' && !current ? btn('pilot:cloud-status', 'Check receipt', 'wide') : '';
      return '<section class="card worker" id="owner-worker"><small>Owner · Read only</small>' +
        '<h3>' + title + '</h3>' + check + '<p role="status">' +
        (result || 'Use your passkey to read the saved result. No new job will start.') + '</p></section>';
    }
    const controls = page === 'Workers' && !current
      ? '<p>One simulated SDK run. Saves a claim and result in private AI COMS. No live VM or model. $0 Docker spend.</p>' +
        btn('pilot:run', 'Verify & run once', 'wide bright') +
        btn('pilot:status', 'Check receipt', 'wide')
      : '';
    return '<section class="card worker" id="owner-worker"><small>Owner · Crew Room</small>' +
      '<h3>Saved simulation</h3>' + controls +
      '<p role="status">' + (result || 'Both actions require your passkey.') + '</p></section>';
  }
  return { act, view, reset };
}
