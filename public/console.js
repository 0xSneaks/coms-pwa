import { fetchStatus } from './status.js';
import { sendOrder } from './send.js';
import {
  eventTime,
  milestone,
  addressedTo,
  states,
  signal,
  accept,
  valid,
  missionState,
  receipt,
  ttl,
} from './records.js';

const $ = (s) => document.querySelector(s);
const h = (value) =>
  String(value ?? 'Unknown').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c],
  );
const date = (d) =>
  valid(d) ? new Date(d).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Unknown';
const repo = 'https://github.com/0xSneaks/ai-coms/';
const paths = {
  Room: 'M3 10 12 3 21 10V20H3Z',
  Missions: 'M3 3H21V21H3Z M7 12l4 4 6-8',
  Approvals: 'M12 2 21 6V12Q20 19 12 22Q4 19 3 12V6Z M8 12l3 3 5-6',
  Coms: 'M6 19 3 22V6Q3 4 6 4H18Q21 4 21 7V16Q21 19 18 19Z',
  Control:
    'M3 6H8M14 6H21M3 18H12M18 18H21M8 6a3 3 0 1 0 6 0a3 3 0 1 0-6 0M12 18a3 3 0 1 0 6 0a3 3 0 1 0-6 0',
  crew: 'M9 4a3 3 0 1 0 0 6a3 3 0 1 0 0-6M2 20v-2q0-5 7-5t7 5v2ZM16 4q6 3 0 6M18 13q4 1 4 6',
  signal: 'M4 4Q-2 12 4 20M8 7Q4 12 8 17M16 7Q20 12 16 17M20 4Q26 12 20 20M12 11v2',
  lock: 'M5 10H19V21H5ZM8 10V7a4 4 0 0 1 8 0v3M12 14v3',
  off: 'M3 3 21 21M10 8l4-4a5 5 0 0 1 7 7l-3 3M6 10l-3 3a5 5 0 0 0 7 7l4-4',
  edit: 'M4 16 17 3 21 7 8 20 3 21Z M14 6l4 4',
  more: 'M9 6l6 6-6 6',
  menu: 'M4 6H20M4 12H20M4 18H20',
  refresh: 'M20 10a8 8 0 1 0 0 5M20 4v6h-6',
};
const icon = (k) => '<svg aria-hidden="true" viewBox="0 0 24 24"><path d="' + paths[k] + '"/></svg>';
const btn = (action, content, cls = '', attrs = '') =>
  '<button class="' + cls + '" data-action="' + h(action) + '" ' + attrs + '>' + content + '</button>';
const link = (url, label) =>
  '<a href="' + h(url) + '" target="_blank" rel="noopener noreferrer">' + h(label) + '</a>';
const fields = (rows) =>
  '<dl>' +
  Object.entries(rows)
    .map(([k, v]) => '<div><dt>' + h(k) + '</dt><dd>' + h(v || 'Unknown') + '</dd></div>')
    .join('') +
  '</dl>';
const badge = (label, warn = false) =>
  '<small class="badge ' + (warn ? 'warn' : '') + '">' + h(label) + '</small>';
const order = ['astra', 'muse', 'codex', 'claude', 'grok', 'chatgpt'];
const rank = (id) => (order.includes(id) ? order.indexOf(id) : 99);
let roster = [],
  feed,
  progressData,
  snapshot,
  received,
  failed = false,
  busy = false,
  unlocked,
  expiry,
  generation = 0;
let lastPoll = 0,
  alphabetical = false,
  statsOpen = false;
let page = 'Room',
  mode = 'Crew',
  events = [],
  missions = [],
  unread = false;
const seen = new WeakSet();
const find = (id) => roster.find((a) => a.id === id);
const bot = (id) =>
  '<img alt="" class="bot" src="' +
  (find(id) ? './bots/' + h(encodeURIComponent(id)) + '.webp' : './boiler-bot-avatar.svg') +
  '">';
document.addEventListener(
  'error',
  (e) => {
    if (e.target.matches?.('.bot') && !e.target.src.endsWith('.svg'))
      e.target.src = './boiler-bot-avatar.svg';
  },
  true,
);
const evidence = (id) =>
  unlocked?.presence ? signal(unlocked.presence, id, false) : signal(snapshot, id, failed);
const presenceLabel = () => (unlocked?.presence ? 'Owner board' : failed ? 'Unavailable' : archive(snapshot));
const projectOf = (e) => e.what?.match(/\] ([a-z0-9-]+) · /i)?.[1];
const archive = (source = feed) =>
  !valid(source?.generatedAt)
    ? 'Unknown'
    : Date.now() - Date.parse(source.generatedAt) > ttl
      ? 'Stale'
      : 'Snapshot';
const source = () => '<p class="meta">AI COMS · ' + archive() + ' · ' + date(feed?.generatedAt) + '</p>';
const search = (placeholder, options = []) =>
  '<div class="bar"><input type="search" aria-label="' +
  placeholder +
  '" placeholder="' +
  placeholder +
  '">' +
  (options.length
    ? '<select aria-label="Filter"><option value="">All</option>' +
      options.map((o) => '<option>' + h(o) + '</option>').join('') +
      '</select>'
    : '') +
  '</div>';
const matches = (...values) =>
  values
    .join(' ')
    .toLowerCase()
    .includes(($('input[type=search]')?.value || '').trim().toLowerCase());
const selected = () => $('#tools select')?.value;
const ownerButton = () =>
  btn(unlocked ? 'lock' : 'unlock', icon('lock') + (unlocked ? 'Lock records' : 'Unlock board'), 'quiet');
function modal(title, body) {
  $('article').innerHTML = '<h2 id="detail">' + h(title) + '</h2>' + body;
  if (!$('dialog').open) $('dialog').showModal();
  $('dialog').scrollTop = 0;
}
$('dialog').onclose = () => {
  $('article').replaceChildren();
};
function layout() {
  $('nav').innerHTML = Object.keys(paths)
    .slice(0, 5)
    .map((k) => btn(k, icon(k) + k, '', page === k ? 'aria-current="page"' : ''))
    .join('');
  const room = page === 'Room',
    crew = mode === 'Crew';
  const [title, sub, face] = {
    Room: [crew ? 'Crew Room' : 'Command'],
    Missions: ['Mission Table'],
    Approvals: ['Approval Center', 'Review requests and owner decisions.', 'muse'],
    Coms: ['AI COMS', 'Crew messages, updates and coordination.', 'astra'],
    Control: ['Live Control', 'Secure connection for assisted computer work.', 'codex'],
  }[page];
  $('header').innerHTML =
    '<div class="top"><span><i></i> AI COMS &nbsp; / &nbsp; PREVIEW</span>' +
    btn('menu', icon('menu'), 'plain', 'aria-label="Room settings"') +
    '</div><div class="hero"><div><h1 tabindex="-1">' +
    title +
    '</h1>' +
    (sub ? '<p>' + sub + '</p>' : '') +
    '</div>' +
    (face ? bot(face) : '') +
    '</div>';
  $('#tools').innerHTML = room
    ? '<div class="switch">' +
      ['Crew', 'Command'].map((k) => btn(k, k, '', 'aria-pressed="' + (k === mode) + '"')).join('') +
      '</div>' +
      (crew
        ? btn(
            'Command',
            icon('crew') +
              '<b>' +
              roster.length +
              ' roster</b><span>Availability unknown</span>' +
              icon('more'),
            'summary',
          )
        : '<div class="alert">' +
          icon('signal') +
          'No recent telemetry</div>' +
          search('Search crew', states))
    : page === 'Missions'
      ? '<div class="bar">' +
        ownerButton() +
        btn('tickets', 'Ticket source') +
        '</div>' +
        search('Find mission', ['Open', 'Active', 'Blocked', 'Completed', 'Unknown'])
      : page === 'Coms'
        ? '<div class="bar">' +
          btn('draft', icon('edit') + 'Draft message', 'bright') +
          ownerButton() +
          '</div>' +
          search('Search threads', [...new Set(events.map((e) => e.kind))]) +
          '<div class="spread"><select id="project-filter" aria-label="Project thread"><option value="">All projects</option>' +
          [...new Set(events.map(projectOf).filter(Boolean))]
            .sort()
            .map((project) => '<option>' + h(project) + '</option>')
            .join('') +
          '</select>' +
          btn(
            'unread',
            'Unread only <span class="toggle"></span>',
            'plain',
            'aria-pressed="' + unread + '"',
          ) +
          '</div>'
        : '';
  $('#notice').textContent = '';
  draw();
}
function agentRow(a, grid) {
  const { state, event } = evidence(a.id);
  return btn(
    'inspect:' + a.id,
    bot(a.id) +
      '<div><strong>' +
      h(a.name) +
      '</strong><span class="state ' +
      state +
      '">' +
      state +
      '</span>' +
      (grid
        ? ''
        : '<small>' + h(event?.source || 'Last signal') + ' · ' + date(event?.lastSeen) + '</small>') +
      '</div>' +
      (grid ? '' : icon('more')),
    grid ? 'seat' : 'row',
  );
}
function roomView() {
  const grid = mode === 'Crew';
  const rows = roster.filter(
    (a) => matches(a.name, a.role, a.id) && (!selected() || selected() === evidence(a.id).state),
  );
  if (!grid && alphabetical) rows.sort((a, b) => a.name.localeCompare(b.name));
  const count = (state) => roster.filter((a) => evidence(a.id).state === state).length;
  const panel = grid
    ? ''
    : '<div class="command-strip">' +
      btn(
        'stats',
        icon('signal') + 'AI COMS · ' + presenceLabel(),
        'source-toggle',
        'aria-expanded="' + statsOpen + '" aria-controls="stats"',
      ) +
      btn('sort', 'A–Z', '', 'aria-label="Sort by name" aria-pressed="' + alphabetical + '"') +
      btn('reload', icon('refresh'), '', 'aria-label="Refresh"') +
      '</div>' +
      '<section id="stats" ' +
      (statsOpen ? '' : 'hidden') +
      '><div class="metrics">' +
      ['Connected', ...states]
        .map(
          (k) => '<span>' + k + '<b>' + (['Unknown', 'Stale'].includes(k) ? count(k) : '—') + '</b></span>',
        )
        .join('') +
      '</div>' +
      '<p>— Unknown · Usage and approvals unavailable</p><div class="bar">' +
      btn('Missions', 'Missions · ' + (unlocked?.tickets?.length ?? '—')) +
      btn(
        'blocked',
        'Blocked · ' + (unlocked?.tickets?.filter((t) => missionState(t) === 'Blocked').length ?? '—'),
      ) +
      '</div>' +
      '<p>AI COMS · ' +
      (unlocked?.presence
        ? date(unlocked.observed)
        : failed
          ? 'Unlock for private records'
          : date(snapshot?.generatedAt)) +
      '<br>Received ' +
      date(unlocked?.received || received) +
      '</p>' +
      '<div class="stack">' +
      ownerButton() +
      '</div>' +
      checkIns() +
      btn('Coms', 'Recent records ' + icon('more'), 'wide') +
      '</section><div class="list-heading"><b>' +
      rows.length +
      ' of ' +
      roster.length +
      ' agents</b>' +
      btn('stats', statsOpen ? 'Hide counts' : 'Show counts', 'plain') +
      '</div>';
  return (
    panel +
    '<div class="' +
    (grid ? 'grid' : 'stack') +
    '">' +
    rows.map((a) => agentRow(a, grid)).join('') +
    '</div>' +
    (!rows.length ? '<p>No matching agents.</p>' : '') +
    '<p>Portrait motion is decorative. Board records don’t establish a connection.</p>'
  );
}
function checkIns(id) {
  if (!unlocked) return '';
  const calls = unlocked.calls?.filter((c) => !id || c.checked.some((mark) => mark.id === id));
  if (!calls?.length) return id ? '' : '<p>Roll call · No matching order available</p>';
  return btn('calls:' + (id || ''), icon('crew') + 'Roll call history ' + icon('more'), 'wide');
}
function showCalls(id) {
  if (!unlocked?.calls) return;
  const cards = unlocked.calls
    .filter((c) => !id || c.checked.some((mark) => mark.id === id))
    .map((c) => {
      const marks = c.checked.filter((mark) => !id || mark.id === id);
      return (
        '<section class="card"><h3>' +
        h(c.date) +
        ' · ' +
        h(c.time) +
        ' ET</h3>' +
        (marks.length
          ? fields(Object.fromEntries(marks.map((m) => [m.id, m.at + ' ET'])))
          : '<p>No check marks recorded.</p>') +
        link(repo + 'blob/main/' + c.path, 'Open order') +
        '</section>'
      );
    });
  modal(
    'Roll call history',
    '<p>Board reports only · Read ' +
      date(unlocked.observed) +
      '. Times on check marks have no separate date. Agent identity, delivery and current availability remain unverified.</p>' +
      cards.join(''),
  );
}
function inspect(id) {
  const a = find(id),
    { state, event } = evidence(id);
  const related = missions.filter((t) => addressedTo(t, id));
  const history = events.filter(
    (e) =>
      e.who === id ||
      e.what
        .match(/→ ([^\]]+)\]/)?.[1]
        .split(/,\s*/)
        .includes(id),
  );
  modal(
    a.name,
    '<div class="hero"><div>' +
      badge(state, state === 'Stale') +
      '<p>' +
      h(a.role) +
      '</p></div>' +
      bot(id) +
      '</div>' +
      btn('draft:' + id, icon('edit') + 'Draft for ' + h(a.name), 'wide bright') +
      checkIns(id) +
      fields({ Connection: 'Unknown', Assignment: null, 'Last signal': date(event?.lastSeen) }) +
      '<details><summary>Agent details and sources</summary>' +
      fields({
        'Agent ID': id,
        'Model / provider': null,
        Capabilities: null,
        Usage: null,
        'Board claim': event?.claim,
        'Last recorded project': event?.project,
        Source: event?.source,
        Received: date(unlocked?.received || received),
      }) +
      '</details><h3>Mission records</h3>' +
      (related
        .map((t) => btn('mission:' + missions.indexOf(t), h(t.title) + icon('more'), 'wide related'))
        .join('') || '<p>No linked records in loaded sources.</p>') +
      '<h3>Communication history</h3>' +
      (history.length
        ? (unlocked?.messages ? '<p>Owner board · ' + date(unlocked.observed) + '</p>' : '') +
          source() +
          history.map(message).join('')
        : '<p>No records in loaded sources.</p>'),
  );
}
function missionCard(t, i) {
  const id = t.target || t.author;
  const name = t.number ? '#' + t.number + ' · ' + t.project : t.title;
  const paper = /\bpaper\b/i.test(t.title);
  return (
    '<section class="card"><div class="spread"><h3>' +
    h(name) +
    '</h3>' +
    badge(t.status, t.status === 'Blocked' || !t.number) +
    '</div>' +
    (paper ? badge('Paper only') : '') +
    (t.measure ? '<p>Archived · ' + h(t.measure) + '</p>' : '') +
    (t.number ? '<p>' + h(t.title) + '</p>' : '') +
    '<div class="spread"><div class="person">' +
    (find(id) ? bot(id) : '') +
    '<div><small>' +
    (t.target ? 'Addressed to' : t.number ? 'Filed by' : 'Archive owner') +
    '</small>' +
    h(find(id)?.name || id) +
    '</div></div>' +
    btn('mission:' + i, 'Evidence ' + icon('more')) +
    '</div></section>'
  );
}
function missionDetail(t) {
  const slug = t.project && /^[a-z0-9-]+$/.test(t.project) ? t.project : null;
  const links = (t.links || [])
    .map((path) => {
      if (/^handoffs\/[\w-]+\.md$/.test(path))
        return link(repo + 'blob/main/' + path, 'Handoff · ' + path.slice(9, 19));
      const match = /^https:\/\/github\.com\/0xSneaks\/([\w-]+)\/(pull|issues)\/(\d+)$/.exec(path);
      return match
        ? link(path, match[1] + ' · ' + (match[2] === 'pull' ? 'PR' : 'Issue') + ' #' + match[3])
        : '';
    })
    .join('');
  modal(
    t.title,
    fields({
      Record: t.number ? '#' + t.number : 'Progress archive',
      Status: t.status,
      'Filed by': t.author,
      'Addressed to': t.target,
      'Recorded wording': t.note,
      ...(t.measure ? { 'Archived measure': t.measure } : {}),
      Owner: t.number ? null : t.owner,
      Priority: null,
      Dependencies: null,
      Blocker: t.kind === 'blocker' ? t.title : null,
      'Verified completion': null,
      Source: t.number ? 'AI COMS · TICKETS.md' : 'AI COMS · progress.json',
      Observed: date(t.observed),
      ...(!t.number ? { 'Board file SHA': progressData?.boardSha } : {}),
    }) +
      '<p>Check the source for ownership and dependencies before acting.</p>' +
      link(
        repo + 'blob/main/' + (t.number ? 'TICKETS.md#L' + t.line : 'BOARD.md'),
        'Open ' + (t.number ? 'ticket registry' : 'board'),
      ) +
      links +
      (slug ? link(repo + 'blob/main/projects/' + slug + '.md', 'Check project file') : '') +
      (slug ? btn('team:' + slug, 'Draft for project team', 'wide bright') : '') +
      btn('thread:' + (slug || t.title), 'Search communications', 'wide'),
  );
}
function message(e) {
  return btn(
    'event:' + events.indexOf(e),
    bot(e.who) +
      '<div><strong>' +
      h(find(e.who)?.name || e.who) +
      '</strong><small>' +
      h(e.kind) +
      ' · ' +
      eventTime(e) +
      '</small><span class="excerpt">' +
      h(e.what) +
      '</span></div>' +
      (!seen.has(e) ? '<i aria-label="Unread this session"></i>' : ''),
    'row message',
  );
}
function draw() {
  if (page === 'Room' && !roster.length) {
    $('#list').innerHTML = btn('reload', 'Retry');
    return;
  }
  let html = '';
  if (page === 'Room') html = roomView();
  if (page === 'Missions')
    html =
      '<p>' +
      (unlocked?.tickets
        ? 'AI COMS tickets · ' + date(unlocked.observed)
        : 'Ticket registry locked or unavailable. Archive · ' +
          archive(progressData) +
          ' · ' +
          date(progressData?.generatedAt)) +
      '</p>' +
      missions
        .map((t, i) =>
          matches(t.title, t.project, t.author, t.target, t.number) &&
          (!selected() || selected() === missionState(t))
            ? missionCard(t, i)
            : '',
        )
        .join('');
  if (page === 'Coms')
    html =
      checkIns() +
      (unlocked?.messages ? '<p>Owner board · ' + date(unlocked.observed) + '</p>' : '') +
      source() +
      events
        .filter(
          (e) =>
            (!$('#project-filter').value || projectOf(e) === $('#project-filter').value) &&
            (!unread || !seen.has(e)) &&
            matches(e.what, e.who) &&
            (!selected() || selected() === e.kind),
        )
        .map(message)
        .join('');
  if (page === 'Approvals') html = approval();
  if (page === 'Control') html = control();
  $('#list').innerHTML = html;
  if (!$('#list').querySelector('button'))
    $('#list').insertAdjacentHTML('beforeend', '<p>No matching records.</p>' + btn('reload', 'Refresh'));
}
function approval() {
  return (
    '<section class="card"><div class="alert">' +
    icon('lock') +
    'Inbox unavailable</div><h3>Request review</h3><p>No verified approval service is connected. Pending count and history are unknown.</p>' +
    '<details><summary>Required decision fields</summary>' +
    fields({
      'Request ID': null,
      Requester: null,
      'Exact action': null,
      Target: null,
      Scope: null,
      Risk: null,
      Evidence: null,
      Expiration: null,
      Consequences: null,
      State: null,
    }) +
    '</details>' +
    fields({ 'Owner verification': 'Unavailable', 'Decision audit': 'Unknown', Execution: 'Disabled' }) +
    '<div class="bar"><button disabled>Deny</button><button disabled>Approve</button></div></section>' +
    btn('rules', 'Review safeguards ' + icon('more'), 'wide')
  );
}
// Probe only local interface availability. No media or permission requests.
function deviceReport() {
  const api = (value) => (typeof value === 'function' ? 'Detected' : 'Unavailable');
  const policy = document.permissionsPolicy || document.featurePolicy;
  const mic = policy?.allowsFeature?.('microphone');
  const voice = window.speechSynthesis?.getVoices().find((v) => v.localService && /^en[-_]/i.test(v.lang));
  modal(
    'Device check',
    '<p>Browser features only. No permission was requested.</p>' +
      fields({
        'Secure context': window.isSecureContext ? 'Yes' : 'No',
        'Passkey API': api(window.PublicKeyCredential),
        'Screen capture API': api(navigator.mediaDevices?.getDisplayMedia),
        'Microphone policy': mic === false ? 'Blocked' : mic === true ? 'Permission required' : 'Unknown',
        'Local English voice': voice?.name || 'Unavailable',
        'Authorized session': 'None',
        'Remote input': 'Unavailable',
      }) +
      '<p>Pairing, session selection and remote actions need an authorized provider and device consent. Native iOS control is unverified.</p>' +
      (voice
        ? '<button class="wide" id="read-status">Read connection status aloud</button><p role="status"></p>'
        : ''),
  );
  if (!voice) return;
  const read = $('#read-status');
  const speech = new SpeechSynthesisUtterance(
    'Crew Room. No device connected. Remote control is unavailable.',
  );
  speech.voice = voice;
  const reset = () => {
    read.textContent = 'Read connection status aloud';
    read.disabled = false;
  };
  speech.onend = reset;
  speech.onerror = () => {
    reset();
    read.nextElementSibling.textContent = 'Local playback unavailable.';
  };
  read.onclick = () => {
    read.disabled = true;
    read.textContent = 'Reading status…';
    window.speechSynthesis.speak(speech);
  };
  $('dialog').addEventListener(
    'close',
    () => {
      if (read.disabled) window.speechSynthesis.cancel();
    },
    { once: true },
  );
}
function control() {
  return (
    '<div class="summary">' +
    icon('off') +
    'No device connected</div><div class="screen"><div>' +
    icon('off') +
    '</div></div>' +
    '<div class="stack"><button disabled>' +
    icon('Control') +
    'Connect device</button><button disabled>' +
    icon('Coms') +
    'Talk to crew</button>' +
    '<div class="bar"><button disabled>Pause</button><button disabled>Emergency stop</button></div></div>' +
    '<p class="center">No authorized sessions · Consent required</p>' +
    btn('limits', 'Check device capabilities ' + icon('more'), 'wide')
  );
}
function records() {
  missions =
    unlocked?.tickets?.map((t) => ({ ...t, status: missionState(t), observed: unlocked.observed })) ||
    (progressData?.tasks || []).map((t) => ({
      title: t.name,
      owner: t.owner,
      author: t.owner?.toLowerCase(),
      status: 'Unknown',
      note: t.status,
      measure: milestone(t.progress),
      observed: progressData.generatedAt,
    }));
  const board = (unlocked?.messages || []).map((what) => ({
    what,
    kind: 'Board',
    who: what.match(/\[([^\]]+) →/)?.[1] || 'Unknown',
  }));
  events = [...board, ...(feed?.events || [])];
}
function lock() {
  generation++;
  clearTimeout(expiry);
  unlocked = null;
  $('dialog').close();
  $('article').replaceChildren();
  records();
  layout();
}
async function unlock() {
  const attempt = ++generation;
  $('#notice').textContent = 'Waiting for owner passkey…';
  try {
    const data = await fetchStatus(false, true);
    if (attempt !== generation || document.hidden) return;
    if (
      !valid(data.observed) ||
      Date.now() - Date.parse(data.observed) > ttl ||
      (!data.tickets && !data.messages)
    )
      throw Error();
    if (data.presence && !accept(null, data.presence)) throw Error();
    unlocked = { ...data, received: new Date().toISOString() };
    records();
    layout();
    expiry = setTimeout(lock, ttl - (Date.now() - Date.parse(data.observed)));
    if (!data.tickets || !data.messages)
      $('#notice').textContent = 'Partial response · missing source unavailable';
  } catch {
    if (attempt === generation)
      $('#notice').textContent = 'Board locked. Check the passkey and service, then retry.';
  }
}
function draft(id) {
  modal(
    'Draft message',
    '<label>Audience<select id="audience"><option>Entire crew</option><option>Individual</option><option>Selected group</option><option>Project team</option></select></label>' +
      '<div id="recipients">' +
      roster
        .map(
          (a) =>
            '<label><input type="checkbox" value="' +
            h(a.id) +
            '" ' +
            (id === a.id ? 'checked' : '') +
            '>' +
            h(a.name) +
            '</label>',
        )
        .join('') +
      '</div>' +
      '<label>Project<input id="project" maxlength="40" value="general"></label><label>Message<textarea maxlength="2000" rows="5"></textarea></label>' +
      '<p id="privacy"></p>' +
      btn('review', 'Review draft', 'wide bright') +
      '<p role="status" id="result"></p>',
  );
  const select = $('#audience');
  if (id) select.value = 'Individual';
  select.onchange = () => {
    const individual = select.value === 'Individual';
    $('#recipients').hidden = !individual && select.value !== 'Selected group';
    document.querySelectorAll('#recipients input').forEach((i) => {
      i.type = individual ? 'radio' : 'checkbox';
      i.name = 'who';
    });
    $('#privacy').textContent = select.selectedIndex
      ? 'Local draft only. Restricted delivery unavailable.'
      : 'Visible to the entire AI COMS board. Passkey required.';
  };
  select.onchange();
}
function review() {
  const type = $('#audience').value,
    project = $('#project').value.trim(),
    text = $('textarea').value.trim();
  const ids = Array.from(document.querySelectorAll('#recipients input:checked'), (el) => el.value);
  const audience = $('#recipients').hidden ? type : ids.join(', ');
  if (
    !audience ||
    !text ||
    !/^[a-z0-9][a-z0-9-]{0,39}$/.test(project) ||
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(text)
  ) {
    $('#result').textContent = 'Choose recipients, a lowercase project slug and plain text.';
    return;
  }
  const all = type === 'Entire crew';
  if (type === 'Project team' && project === 'general') {
    $('#result').textContent = 'Enter a specific project slug for your team.';
    return;
  }
  const box = document.createElement('div');
  box.innerHTML =
    '<h3>' +
    h(audience) +
    ' · ' +
    h(project) +
    '</h3><pre>' +
    h(text) +
    '</pre>' +
    btn('edit', 'Edit draft') +
    (all
      ? '<p>Posts a crew-wide order to AI COMS.</p><button class="wide bright" id="post">Verify & post to all</button>'
      : '<p>Local draft only. Copying places this text on your device clipboard. No delivery.</p><button class="wide" id="copy-draft">Copy addressed draft</button>') +
    '<p role="status"></p>';
  const form = $('article');
  const body = document.createElement('div');
  while (form.children.length > 1) body.append(form.children[1]);
  form.append(box);
  box.querySelector('button').onclick = () => {
    box.replaceWith(...body.childNodes);
    $('textarea').focus();
  };
  if (!all)
    $('#copy-draft').onclick = async () => {
      const payload = 'To: ' + audience + ' · Project: ' + project + '\n' + text;
      const output = box.querySelector('[role=status]');
      try {
        await navigator.clipboard.writeText(payload);
        output.textContent = 'Copied locally. Nothing sent.';
      } catch {
        const area = document.createElement('textarea');
        area.readOnly = true;
        area.value = payload;
        output.replaceChildren('Select and copy manually. Nothing sent.', area);
        area.select();
      }
    };
  if (all)
    $('#post').onclick = async () => {
      box.querySelectorAll('button').forEach((b) => (b.disabled = true));
      const output = box.querySelector('[role=status]');
      output.textContent = 'Verifying…';
      try {
        output.textContent = receipt(await sendOrder({ kind: 'message', project, text }));
      } catch {
        output.textContent = 'Posting unconfirmed. Check AI COMS before retrying.';
      }
    };
}
function navigate(target) {
  if (['Crew', 'Command'].includes(target)) {
    mode = target;
    target = 'Room';
  }
  page = target;
  layout();
  window.scrollTo(0, 0);
  $('h1').focus({ preventScroll: true });
}
document.addEventListener('click', (e) => {
  const action = e.target.closest('[data-action]')?.dataset.action;
  if (!action) return;
  const [k, ...rest] = action.split(':'),
    id = rest.join(':');
  if (['Room', 'Command', 'Crew', 'Missions', 'Approvals', 'Control', 'Coms'].includes(k)) return navigate(k);
  switch (k) {
    case 'close':
      $('dialog').close();
      break;
    case 'sort':
      alphabetical = !alphabetical;
      draw();
      $('[data-action="sort"]').focus({ preventScroll: true });
      break;
    case 'stats':
      statsOpen = !statsOpen;
      draw();
      $('[data-action="stats"]').focus({ preventScroll: true });
      break;
    case 'calls':
      showCalls(id);
      break;
    case 'inspect':
      inspect(id);
      break;
    case 'team':
      draft();
      $('#project').value = id;
      $('#audience').value = 'Project team';
      $('#audience').onchange();
      break;
    case 'draft':
      draft(id);
      break;
    case 'review':
      review();
      break;
    case 'mission':
      missionDetail(missions[id]);
      break;
    case 'thread':
      $('dialog').close();
      unread = false;
      navigate('Coms');
      if (events.some((e) => projectOf(e) === id)) $('#project-filter').value = id;
      else $('input[type=search]').value = id;
      draw();
      break;
    case 'event': {
      const record = events[id];
      seen.add(record);
      modal(
        find(record.who)?.name || record.who,
        '<pre>' +
          h(record.what) +
          '</pre>' +
          fields({
            Type: record.kind,
            Project: projectOf(record),
            Timestamp: eventTime(record),
            Source: record.kind === 'Board' ? 'Owner board' : 'feed.json',
            ...(record.kind !== 'Board' ? { 'Board file SHA': feed?.boardSha } : {}),
            Delivery: null,
            ACK: null,
          }) +
          link(repo + 'blob/main/BOARD.md', 'AI COMS board') +
          (projectOf(record)
            ? btn('team:' + projectOf(record), 'Draft for project team', 'wide bright')
            : '') +
          (projectOf(record) ? btn('thread:' + projectOf(record), 'Project thread', 'wide') : '') +
          btn('thread:' + record.who, 'Related records', 'wide'),
      );
      draw();
      break;
    }
    case 'unread':
      unread = !unread;
      e.target.closest('button').setAttribute('aria-pressed', unread);
      draw();
      break;
    case 'tickets':
      window.open(repo + 'blob/main/TICKETS.md', '_blank', 'noopener');
      break;
    case 'blocked':
      navigate('Missions');
      $('#tools select').value = 'Blocked';
      draw();
      break;
    case 'reload':
      $('dialog').close();
      refresh();
      break;
    case 'unlock':
      unlock();
      break;
    case 'lock':
      lock();
      break;
    case 'menu':
      modal(
        'Room settings',
        btn('reload', icon('refresh') + 'Refresh sources', 'wide') +
          btn(
            'motion',
            document.body.classList.contains('still') ? 'Resume portraits' : 'Pause portraits',
            'wide',
          ) +
          '<p>System reduced motion takes precedence. Board evidence expires after one hour. Snapshots expire after two minutes.</p><a href="./classic.html">Classic room & commands</a><a href="./rollcall.html">Roll call</a>' +
          source(),
      );
      break;
    case 'motion':
      document.body.classList.toggle('still');
      $('dialog').close();
      break;
    case 'rules':
      modal(
        'Review safeguards',
        '<p>Decisions are disabled. No request can execute here.</p><p>Approval needs a verified owner, exact action, immutable target and scope, evidence, risk, expiry and an audit receipt. Agents cannot authorize themselves.</p>' +
          link(repo + 'issues/26', 'Approval inbox spec'),
      );
      break;
    case 'limits':
      deviceReport();
      break;
  }
});
$('#tools').oninput = draw;
async function get(path) {
  const r = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw Error();
  return r.json();
}
async function refresh() {
  if (busy) return;
  busy = true;
  lastPoll = Date.now();
  $('#notice').textContent = 'Refreshing…';
  const results = await Promise.allSettled(
    ['crew.json', 'feed.json', 'progress.json', '/api/presence'].map(get),
  );
  const [crew, archiveData, progress, next] = results.map((r) => r.value);
  if (Array.isArray(crew?.agents) && crew.agents.length)
    roster = crew.agents
      .filter((a) => a && typeof a.id === 'string' && typeof a.name === 'string')
      .sort((a, b) => rank(a.id) - rank(b.id));
  feed = Array.isArray(archiveData?.events) ? archiveData : null;
  progressData = Array.isArray(progress?.tasks) ? progress : null;
  failed = !accept(snapshot, next);
  if (!failed) {
    snapshot = next;
    received = new Date().toISOString();
  }
  records();
  layout();
  if (!roster.length || !progressData || !feed || results.slice(0, 3).some((r) => r.status === 'rejected'))
    $('#notice').textContent = 'Some records unavailable. Retry in settings.';
  busy = false;
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden && unlocked) lock();
});
window.addEventListener('pagehide', lock);
async function poll() {
  if (busy || Date.now() - lastPoll < 25000) return;
  lastPoll = Date.now();
  const next = await get('/api/presence').catch(() => null);
  if (!busy) {
    failed = !accept(snapshot, next);
    if (!failed) {
      snapshot = next;
      received = new Date().toISOString();
    }
    if (page === 'Room' && !$('dialog').open && !$('#list').contains(document.activeElement)) draw();
  }
}
setInterval(() => {
  if (unlocked && Date.now() - Date.parse(unlocked.observed) > ttl) lock();
  if (!document.hidden) poll();
}, 30000);
refresh();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
