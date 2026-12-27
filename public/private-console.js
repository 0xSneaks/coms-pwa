import { ownerAssertion } from './status.js';
export async function send(body) {
  const r = await fetch('/api/private-console', {
    method: 'POST',
    cache: 'no-store',
    redirect: 'error',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(8000),
  });
  if (!r.ok) throw Error(r.status === 403 ? 'rejected' : 'service');
  return r.json();
}
export async function authorize(intent, alive) {
  const { options, token } = await send({ action: 'options', intent });
  if (!alive()) throw Error();
  const assertion = await ownerAssertion(options);
  if (!alive()) throw Error();
  return send({ action: 'confirm', intent, token, assertion });
}
const time = (n) => new Date(n).toLocaleString();
export function inbox(root, { h, fields, btn, icon }) {
  let data,
    timer,
    busy = false,
    closed = false;
  const alive = () => !closed && root.isConnected && !document.hidden;
  const button = (id, text, cls = 'wide') =>
    '<button class="' + cls + '" data-review="' + h(id) + '">' + h(text) + '</button>';
  function locked(message = '') {
    clearTimeout(timer);
    data = selected = null;
    root.innerHTML =
      '<section class="card vault"><div class="vault-art">' +
      icon('lock') +
      '</div><h3>Private inbox</h3><p>Verify your passkey to see requests and decision history.</p>' +
      button('open', message ? 'Retry unlock' : 'Unlock with passkey', 'wide bright') +
      '<p role="status">' +
      h(message || 'Locks when hidden or after two minutes.') +
      '</p></section>' +
      btn('rules', 'Review safeguards ' + icon('more'), 'wide');
  }
  async function submit(intent) {
    if (busy) return;
    busy = true;
    root.querySelectorAll('button').forEach((b) => (b.disabled = true));
    root.querySelector('[role=status]').textContent = 'Waiting for owner verification…';
    try {
      const result = await authorize(intent, alive);
      if (!alive()) return;
      if (
        !Array.isArray(result.items) ||
        !Number.isFinite(result.observed) ||
        Math.abs(Date.now() - result.observed) > 120000
      )
        throw Error();
      data = result;
      clearTimeout(timer);
      timer = setTimeout(() => {
        closed = true;
        locked('Session expired. Unlock again.');
      }, 120000);
      list(intent.kind === 'review' ? 'Decision recorded · No action executed' : '');
    } catch (e) {
      if (alive())
        locked(
          intent.kind === 'review'
            ? 'Decision unconfirmed. Check history before retrying.'
            : e.message === 'service'
              ? 'Private service offline or unconfigured. Counts unknown.'
              : 'Could not verify access. Inbox locked.',
        );
    } finally {
      busy = false;
    }
  }
  function list(message) {
    const pending = data.items.filter((x) => x.state === 'Pending').length;
    root.innerHTML =
      '<section class="card"><div class="bar"><strong>' +
      pending +
      ' pending</strong>' +
      button('lock', 'Lock', 'quiet') +
      '</div><p class="meta">Snapshot · ' +
      h(time(data.observed)) +
      '</p><p role="status">' +
      h(message) +
      '</p><div class="filters">' +
      ['agent', 'project', 'risk', 'state']
        .map(
          (k) =>
            '<select aria-label="' +
            k +
            '" data-filter="' +
            k +
            '"><option value="">All · ' +
            k +
            '</option>' +
            [...new Set(data.items.map((i) => i[k]))].map((v) => '<option>' + h(v) + '</option>').join('') +
            '</select>',
        )
        .join('') +
      '</div>' +
      button('open', 'Refresh with passkey') +
      '</section><div class="requests"></div>';
    filter();
  }
  function filter() {
    const filters = [...root.querySelectorAll('select')];
    root.querySelector('.requests').innerHTML =
      data.items
        .map((x, n) =>
          filters.every((f) => !f.value || f.value === x[f.dataset.filter])
            ? '<section class="card"><p class="meta">' +
              h(x.agent) +
              ' · ' +
              h(x.project) +
              ' · ' +
              h(x.risk) +
              ' risk</p><h3>' +
              h(x.action) +
              '</h3>' +
              button(String(n), x.state + ' · Review') +
              '</section>'
            : '',
        )
        .join('') || '<p>No matching requests.</p>';
  }
  let selected;
  function review(n) {
    selected = data.items[n];
    const x = selected,
      r = x.receipt;
    root.innerHTML =
      '<section class="card">' +
      button('back', 'All requests') +
      '<h3 class="exact-action">' +
      h(x.action) +
      '</h3>' +
      fields({
        Requester: x.agent,
        Project: x.project,
        Reason: x.reason,
        Target: x.target,
        Scope: x.scope,
        Revision: x.revision,
        Risk: x.risk,
        Cost: x.cost,
        Impact: x.impact,
        Rollback: x.rollback,
        Expires: time(x.expires),
        State: x.state,
        'Independent review': 'Unverified',
        ID: x.id,
        Hash: x.hash,
      }) +
      '<a href="' +
      h(x.source) +
      '" target="_blank" rel="noopener noreferrer">Source evidence ↗</a><p>Advisory only. Execution disabled. Native confirmation still required.</p><p role="status"></p>' +
      (r
        ? fields({
            Receipt: r.id,
            Recorded: time(r.at),
            Decision: r.choice,
            Note: r.note || 'None',
            Delivery: x.ack ? 'Receipt acknowledged' : 'Unknown',
            Acknowledged: x.ack ? time(x.ack) : 'Unknown',
          })
        : x.state === 'Pending' && Date.now() < x.expires
          ? '<label>Optional note<textarea maxlength="500"></textarea></label>' +
            ['Approve', 'Deny', 'Request changes'].map((v) => button(v, v)).join('')
          : '<p>Expired</p>') +
      '</section>';
  }
  root.onchange = (e) => {
    if (e.target.matches('select[data-filter]')) filter();
  };
  root.onclick = (e) => {
    const k = e.target.closest('[data-review]')?.dataset.review;
    if (!k || busy) return;
    if (k === 'open') {
      closed = false;
      return submit({ kind: 'inbox' });
    }
    if (k === 'lock') return locked();
    if (k === 'back') return list('');
    if (/^\d+$/.test(k)) return review(Number(k));
    if (!selected || !['Approve', 'Deny', 'Request changes'].includes(k)) return;
    const intent = {
      kind: 'review',
      id: selected.id,
      hash: selected.hash,
      choice: k,
      note: root.querySelector('textarea').value.trim(),
    };
    if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(intent.note)) {
      root.querySelector('[role=status]').textContent = 'Use one line of plain text.';
      return;
    }
    root.querySelector('textarea').readOnly = true;
    root.querySelectorAll('[data-review]:not([data-review=back])').forEach((b) => b.remove());
    root.querySelector('[role=status]').textContent =
      k + ' · Confirm this exact request and note with your passkey.';
    const confirm = document.createElement('button');
    confirm.className = 'wide bright';
    confirm.textContent = 'Confirm · ' + k;
    confirm.onclick = () => submit(intent);
    root.querySelector('.card').append(confirm);
  };
  locked();
  return () => {
    closed = true;
    clearTimeout(timer);
    data = selected = null;
    root.replaceChildren();
  };
}
