// Sign a Kalshi session/schedule grant with Face ID. Amounts and window
// are whatever Sneaks types here -- nothing is pre-filled as his limit.
const $ = (s) => document.querySelector(s);
const fromB64u = (s) => {
  const b = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(b, (c) => c.charCodeAt(0));
};
const toB64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const state = (t) => { $('#kg-state').textContent = t; };

async function api(body) {
  let res;
  try {
    res = await fetch('/api/kalshi-session-grant', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), credentials: 'same-origin' });
  } catch { throw new Error('No connection.'); }
  let data = {};
  try { data = await res.json(); } catch { /* keep {} */ }
  if (!res.ok) throw new Error(data.error || `Server said ${res.status}.`);
  return data;
}

function readGrant() {
  const now = Math.floor(Date.now() / 1000);
  const start = $('#kg-start').value ? Math.floor(new Date($('#kg-start').value).getTime() / 1000) : now;
  const end = $('#kg-end').value ? Math.floor(new Date($('#kg-end').value).getTime() / 1000) : 0;
  if (!end) throw new Error('Pick an end time.');
  const arm = $('#kg-arm').value.trim();
  const pull = $('#kg-pull').value.trim();
  return {
    not_before_unix: start,
    expires_unix: end,
    max_order_usd: $('#kg-order').value.trim(),
    session_cap_usd: $('#kg-session').value.trim(),
    max_open_orders: null,
    trailing: arm && pull ? { arm_profit_pct: arm, pullback_cents: pull } : null
  };
}

$('#kg-go').addEventListener('click', async () => {
  const go = $('#kg-go');
  go.disabled = true;
  try {
    const grant = readGrant();
    const { options, token, grant: signed, summary } = await api({ action: 'options', grant });
    state(`${summary.what} · ${summary.window} · trailing ${summary.trailing}. Face ID…`);
    if (!window.PublicKeyCredential || !navigator.credentials) throw new Error('This browser has no passkey support.');
    let cred = null;
    try {
      cred = await navigator.credentials.get({ publicKey: {
        challenge: fromB64u(options.challenge), rpId: options.rpId, timeout: options.timeout, userVerification: 'required',
        allowCredentials: (options.allowCredentials || []).map((c) => ({ type: 'public-key', id: fromB64u(c.id), transports: c.transports }))
      } });
    } catch { cred = null; }
    if (!cred) throw new Error('Face ID was cancelled.');
    const r = cred.response;
    const assertion = {
      id: cred.id, rawId: toB64u(cred.rawId), type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults ? cred.getClientExtensionResults() : {},
      response: { clientDataJSON: toB64u(r.clientDataJSON), authenticatorData: toB64u(r.authenticatorData),
        signature: toB64u(r.signature), userHandle: r.userHandle ? toB64u(r.userHandle) : undefined }
    };
    const out = await api({ action: 'grant', grant: signed, token, assertion });
    state(`Grant signed ✓ Saved for Muse at ${out.dropPath}.`);
  } catch (e) { state(e.message); go.disabled = false; }
});
