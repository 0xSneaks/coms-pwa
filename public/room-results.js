export function recentResults(room, { btn, h, date }) {
  if (!room) return '';
  const rows = (room.results || []).map(r => {
    if (r.unavailable) return '<p>One result could not be verified.</p>';
    const title = r.kind === 'audit' ? 'Ticket check' : r.project + ' · ' + r.replies.length + ' replies';
    const preview = r.kind === 'audit' ? r.replies[0].content.split('\n')[0] : r.topic;
    return btn('result:' + r.path, '<div><strong>' + h(title) + '</strong><small>' +
      h(date(r.at)) + '</small><span class="excerpt">' + h(preview.slice(0, 120)) + '</span></div>', 'wide related');
  });
  return btn('chat', 'Open crew chat', 'wide bright') + '<section class="card"><div class="spread"><h3>Crew results</h3>' +
    btn('audit', 'Check tickets', 'quiet') + '</div>' +
    (rows.join('') || '<p>New checks and panel replies will appear here.</p>') + '</section>';
}

export function resultDetail(result, { h, date }) {
  const replies = result.synthesis ? [...result.replies, result.synthesis] : result.replies;
  const state = result.stopped ? ' · Discussion ended · ' + result.stopped :
    result.status === 'partial' ? ' · Partial replies' : '';
  return '<p>' + h(result.project + ' · ' + date(result.at) + state) + '</p><h3>' +
    h(result.topic) + '</h3>' + replies.map(r => '<section class="card"><strong>' +
      h((r.round ? 'Round ' + r.round + ' · ' : '') + r.label) + '</strong><p>' +
      h(r.content).replaceAll('\n', '<br>') + '</p></section>').join('');
}

// Only server-verified results and direct send receipts enter this view.
// Retain recent turns while the dialog is open, never in browser storage.
export function boardChats(messages, project) {
  const rows = [];
  for (const line of messages || []) {
    const m = /^\[([a-z0-9-]{1,48}) → (?:all|sneaks)\] ([a-z0-9-]+) · CHAT ([a-f0-9]{12}) (\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ) · (.+)$/i.exec(line);
    if (!m || m[2] !== project || !Number.isFinite(Date.parse(m[4]))) continue;
    rows.push({ boardAuthor:m[1], path:'board:' + line, project, ref:m[3], at:m[4], topic:m[5] });
  }
  return rows;
}

export function openChat(project, focus, { modal, h, date, send, receipt, refresh, configured, limit, mention, snapshot }) {
  modal('Crew chat · ' + (project === 'general' ? 'General' : project),
    '<div id="chat"><div><div class="chat-tabs">' +
    ['Chat','Feed','Agents','Results'].map((s,i) => '<button aria-pressed="' + !i + '">' + s + '</button>').join('') +
    '</div><small id="chat-info">Visible to all · ' +
    (configured ? 'Auto replies from Terra, DeepSeek and Grok.' : 'Panel unavailable. Board posts only.') +
    '</small><div class="chat-sync"><span></span><button class="jump" type="button" hidden>New messages ↓</button><button type="button">Refresh</button></div></div>' +
    '<div id="turns" role="log" aria-label="Recent messages"></div>' +
    '<div id="activity" hidden></div><div id="compose"><textarea rows="2" aria-label="Message entire crew" placeholder="Message the crew…"></textarea>' +
    '<div class="spread"><label><input type="checkbox"> 3 rounds</label><small></small>' +
    '<button class="bright">Send with Face ID</button></div><small role="status"></small></div></div>');
  const root = document.querySelector('#chat');
  const log = root.querySelector('#turns'), area = root.querySelector('textarea');
  const button = root.querySelector('#compose button'), rounds = root.querySelector('input');
  const status = root.querySelector('[role=status]'), counter = root.querySelector('#compose small');
  const turns = new Map();
  let busy = false;
  function count() {
    const text = area.value.trim();
    counter.textContent = text.length + ' / ' + limit;
    button.disabled = busy || !text || text.length > limit;
    if (/\bdiscussion mode\b/i.test(text)) rounds.checked = true;
    rounds.disabled = busy || /\bdiscussion mode\b/i.test(text);
  }
  const activity = root.querySelector('#activity');
  const sync = root.querySelector('.chat-sync span');
  const jump = root.querySelector('.jump');
  jump.onclick = () => {
    select('Chat');
    log.scrollTop = log.scrollHeight;
    jump.hidden = true;
  };
  log.onscroll = () => {
    if (!log.hidden && log.scrollHeight - log.scrollTop - log.clientHeight < 48) jump.hidden = true;
  };
  root.querySelector('.chat-sync button:last-child').onclick = () => {
    sync.textContent = 'Checking for messages…';
    refresh({ manual:true });
  };
  const tabs = [...root.querySelectorAll('.chat-tabs button')];
  let view = 'Chat';
  function select(name) {
    view = name;
    tabs.forEach(b => b.setAttribute('aria-pressed', String(b.textContent === name)));
    log.hidden = name !== 'Chat';
    activity.hidden = !log.hidden;
    activity.scrollTop = 0;
    renderActivity();
  }
  tabs.forEach(b => b.onclick = () => select(b.textContent));
  function renderActivity() {
    const data = snapshot();
    sync.textContent = data.error || 'Synced ' + new Date(data.observed).toLocaleTimeString() + ' · 10s refresh';
    sync.classList.toggle('sync-error', Boolean(data.error));
    if (view === 'Chat') return;
    const rows = view === 'Feed' ? data.events : view === 'Agents' ? data.agents : data.results;
    activity.innerHTML = rows.map(row => {
      if (view === 'Agents') return '<button class="wide related" data-mention="' + h(row.id) + '">' +
        h(row.name) + ' · ' + h(row.state) + '<small>Mention in group</small></button>';
      if (view === 'Feed') return '<section class="bubble"><strong>' + h(row.who) +
        '</strong><small>' + h(row.kind) + (row.at ? ' · ' + h(date(row.at)) : '') + '</small><p>' + h(row.what) + '</p></section>';
      if (row.unavailable) return '<p>Result unavailable</p>';
      return '<section class="card">' + resultDetail(row, {h,date}) + '</section>';
    }).join('') || '<p>No recent records.</p>';
  }
  activity.onclick = e => {
    const id = e.target.closest('[data-mention]')?.dataset.mention;
    if (!id || busy) return;
    select('Chat');
    area.value = '@' + id + ' ' + area.value;
    count();
    area.focus();
  };
  if (mention) area.value = '@' + mention + ' ';
  area.oninput = count;
  count();
  function update(results, initial = false) {
    if (!root.isConnected) return;
    renderActivity();
    const bottom = !log.hidden && log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    let changed = false;
    for (const r of [...(results || []), ...boardChats(snapshot().messages, project)]) {
      if (r.unavailable || r.kind === 'audit' || r.project !== project) continue;
      const key = r.order || r.path;
      if (!key || (turns.get(key)?.path && (!r.path || turns.get(key).path === r.path))) continue;
      turns.set(key, r);
      changed = true;
    }
    if (!changed && !initial) return;
    const quotes = [];
    function bubble(name, text, own = false) {
      const index = quotes.push(name + ': ' + text) - 1;
      return '<div class="bubble' + (own ? ' mine' : '') + '"><strong>' + h(name) +
        '</strong><p>' + h(text) + '</p><button class="quiet" data-quote="' + index + '">Quote</button></div>';
    }
    const sorted = [...turns.values()].sort((a,b) => Date.parse(a.at) - Date.parse(b.at));
    log.innerHTML = sorted.map(r => r.boardAuthor
      ? '<section><small>Board · self-reported · ' + h(date(r.at)) + ' · ↩ ' + h(r.ref) + '</small>' +
        bubble(r.boardAuthor, r.topic) + '</section>'
      :
      '<section><small>' + h(date(r.at)) + ' · ' + h(r.order?.match(/([a-f0-9]{12})[.]md$/)?.[1] || project) + '</small>' + bubble('You', r.topic, true) +
      r.replies.map(m => bubble(m.label + (m.round ? ' · Round ' + m.round : ''), m.content)).join('') +
      (r.synthesis ? bubble('Panel summary', r.synthesis.content) : '') +
      (r.stopped || r.status === 'partial' ? '<small>' + h(r.stopped || 'Partial replies') + '</small>' : '') +
      '</section>').join('') || '<p>Start a conversation with the crew.</p>';
    log.onclick = e => {
      const i = e.target.closest('[data-quote]')?.dataset.quote;
      if (i == null || busy) return;
      const quote = quotes[i];
      area.value = '> ' + (quote.length > 600 ? quote.slice(0,600) + '…' : quote) + '\n\n' + area.value;
      count();
      area.focus();
    };
    const target = initial && focus && [...log.children].find((el,i) =>
      sorted[i]?.path === focus);
    if (target) log.scrollTop = target.offsetTop - log.offsetTop;
    else if (bottom || initial) log.scrollTop = log.scrollHeight;
    else jump.hidden = false;
  }
  button.onclick = async () => {
    if (busy || button.disabled) return;
    const text = area.value.trim();
    select('Chat');
    area.blur();
    busy = area.readOnly = true;
    count();
    status.textContent = 'Waiting for Face ID…';
    let savedOrder = false;
    try {
      const turn = { project, topic:text, at:new Date().toISOString(), replies:[] };
      function onEvent({ saved, reply }) {
        if (!root.isConnected) return;
        if (saved) {
          turn.order = saved.orderPath;
          savedOrder = true;
          status.textContent = saved.boardUpdated ? 'Sent · Waiting for replies…' : 'Saved · Board update unconfirmed';
          area.value = '';
          count();
        }
        if (reply) {
          turn.replies.push(reply);
          status.textContent = 'Receiving replies · ' + turn.replies.length;
        }
        update([turn]);
        if (saved) log.scrollTop = log.scrollHeight;
      }
      const result = await send({ kind:'message', project, text, discussion:rounds.checked, onEvent });
      if (!root.isConnected) return;
      const panel = result.panel;
      status.textContent = result.boardUpdated ? 'Posted to crew' : receipt(result);
      if (!result.orderPath) return;
      area.value = '';
      rounds.checked = false;
      update([{ project, order:result.orderPath, topic:text, at:turn.at,
        replies:panel?.replies?.length ? panel.replies : turn.replies, synthesis:panel?.synthesis, stopped:panel?.stopped }]);
      log.scrollTop = log.scrollHeight;
      if (!panel?.replies?.length) status.textContent += ' No panel replies confirmed.';
      else if (!panel.persisted || !panel.roomIndexed) status.textContent += ' Chat history unconfirmed.';
      refresh({ manual:true });
    } catch {
      status.textContent = savedOrder ? 'Saved · Reply stream interrupted. Refresh before retrying.' :
        'Send unconfirmed. Check the board before retrying.';
    } finally {
      busy = area.readOnly = false;
      count();
    }
  };
  root.syncResults = update;
  return update;
}
