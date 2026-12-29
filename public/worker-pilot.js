import { verifyWorker } from './send.js';

const messages = {
  empty: 'No saved run found.',
  claimed: 'Claim recorded. Completion unconfirmed. Check again before taking further action.',
  completed: 'SDK simulation completed. Cleanup verified in the simulation.',
  failed: 'Simulation failed. No automatic retry.',
  reconcile: 'Cleanup or execution unconfirmed. Review the saved record.',
};

export function ownerWorker({ btn, redraw, verify = verifyWorker }) {
  let current, result;
  function reset() {
    current?.abort();
    current = result = undefined;
  }
  async function act(intent) {
    if (current || !['run', 'status'].includes(intent)) return;
    const operation = new AbortController();
    current = operation;
    result = 'Waiting for owner verification…';
    redraw();
    try {
      const data = await verify(intent, operation.signal);
      if (current !== operation) return;
      if (data.task !== 'crew-receipt-v1' || data.thread !== 'crew-room' ||
          data.source !== 'docker-sdk-fixture' || !Object.hasOwn(messages, data.state) ||
          (data.state === 'empty' ? data.id !== null : !/^[a-f0-9]{12}$/.test(data.id))) throw Error();
      result = messages[data.state];
    } catch {
      if (current !== operation) return;
      result = 'Result unverified. Use Check receipt to confirm the saved state.';
    }
    current = undefined;
    redraw();
  }
  function view(page) {
    if (page === 'Room' && !result) return '';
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
