import { openChat, recentResults, resultDetail } from './room-results.js';
import { fetchStatus, refreshRoom } from './status.js';
import { MAX_SEND, sendOrder } from './send.js';
import {
  reportedRun, reportTTL, panelReceipt,
  eventTime,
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
  snapshot,
  received,
  failed = false,
  unlocked,
  expiry,
  generation = 0;
let syncing = false,
  resumePending = false,
  manualPending = false,
  unlocking = false,
  failures = 0,
  pollTimer, reportTimer,
  syncError = '',
  lastSync,
  environment,
  alphabetical = false,
  statsOpen = false;
let page = ['Missions', 'Room'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'Coms',
  mode = 'Crew',
  events = [],
  missions = [],
  unread = false;
const seen = new Set();
const eventKey = (e) => JSON.stringify([e.kind, e.who, e.record, e.at, e.what]);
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
function evidence(id) {
  if (!unlocked) return signal(snapshot, id, failed);
  const board = signal(unlocked.presence, id, Boolean(syncError));
  const run = reportedRun(unlocked, id, Boolean(syncError));
  return run ? { ...board, state: run.state, run } : board;
}
const runSummary = () => {
  if (!unlocked) return 'Unlock for run reports';
  if (syncError || !unlocked.reports) return 'Run feed unavailable';
  const active = roster.filter(a => evidence(a.id).state === 'Executing').length;
  return active ? active + ' reporting work' : 'No current run reports';
};
const panelSummary = () => !unlocked ? 'Unlock to check panel setup' :
  unlocked.panelConfigured ? 'EXP configured · reply unverified' : 'EXP unavailable · board posts only';
function updateReportClock() {
  clearTimeout(reportTimer);
  if (!unlocked) return;
  const now = Date.now();
  const deadlines = Object.values(unlocked.reports || {}).flatMap(r =>
    (['start','heartbeat'].includes(r.phase) ? [reportTTL, 600000] : [86400000])
      .map(ms => Date.parse(r.at) + ms).filter(t => t > now));
  if (deadlines.length) reportTimer = setTimeout(() => updateRoom(), Math.min(...deadlines) - now + 1);
}
const presenceLabel = () => (unlocked?.presence ? 'Owner board' : failed ? 'Unavailable' : archive(snapshot));
const environmentLabel = () => environment?.toUpperCase() || 'ENVIRONMENT UNKNOWN';
const projectOf = (e) => e.project || e.what?.match(/\] ([a-z0-9-]+) · /i)?.[1];
const archive = (source) =>
  !valid(source?.generatedAt)
    ? 'Unknown'
    : Date.now() - Date.parse(source.generatedAt) > ttl
      ? 'Stale'
      : 'Snapshot';
const source = () =>
  unlocked
    ? '<p class="meta">Owner board · ' + date(unlocked.observed) + '</p>'
    : '<p>Owner board locked</p>';
function privatePanel() {
  const mission = page === 'Missions';
  return (
    '<section class="card vault"><div class="vault-art">' +
    bot(mission ? 'codex' : 'muse') +
    icon('lock') +
    '</div><h2>' +
    (mission ? 'Mission records' : 'General') +
    '</h2><p>' +
    (mission
      ? 'Unlock AI COMS to review tickets, blockers and linked evidence.'
      : 'Open the group conversation to read replies and message the crew.') +
    '</p>' +
    btn('unlock', icon('lock') + (mission ? 'Unlock with passkey' : 'Unlock crew chat'), 'wide bright') +
    '<small>Locks when hidden or after two minutes.</small></section>' +
    (mission
      ? btn('tickets', 'Open ticket registry', 'wide')
      : btn('draft', icon('edit') + 'Prepare a draft', 'wide'))
  );
}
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
  if ($('dialog').open) return;
  $('article').replaceChildren();
  schedule();
};
function layout() {
  $('nav').innerHTML = Object.keys(paths)
    .slice(0, 5)
    .map((k) => btn(k, icon(k) + (k === 'Coms' ? 'Chat' : k), '', page === k ? 'aria-current="page"' : ''))
    .join('');
  const room = page === 'Room',
    crew = mode === 'Crew';
  const [title, sub, face] = {
    Room: [crew ? 'Crew Room' : 'Command'],
    Missions: ['Mission Table'],
    Approvals: ['Approval Center', 'Review requests and owner decisions.', 'muse'],
    Coms: ['Crew chat', 'General · Messages, replies and results', 'astra'],
    Control: ['Live Control', 'Secure connection for assisted computer work.', 'codex'],
  }[page];
  $('header').innerHTML =
    '<div class="top"><span><i></i> AI COMS / ' + environmentLabel() + '</span><div class="header-actions">' +
    btn('menu', icon('menu'), 'plain', 'aria-label="Room settings"') +
    (room ? btn('reload', icon('refresh'), 'plain', 'aria-label="Refresh Crew Room"') : '') +
    '</div></div><div class="hero"><div><h1 tabindex="-1">' +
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
              ' registered</b><span>' + runSummary() + '</span>' +
              icon('more'),
            'summary',
          ) + ownerButton()
        : '<div class="alert">' +
          icon('signal') +
          runSummary() + '</div>' +
          search('Search crew', states))
    : page === 'Missions'
      ? '<div class="bar">' +
        ownerButton() +
        btn('tickets', 'Ticket source') +
        '</div>' +
        search('Find mission', ['Open', 'Active', 'Blocked', 'Completed', 'Unknown'])
      : page === 'Coms'
        ? '<div class="bar">' +
          btn('chat', 'Open chat', 'bright') + btn('draft', icon('edit') + 'Draft', 'quiet') +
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
  if (!unlocked && ['Missions', 'Coms'].includes(page)) $('#tools').replaceChildren();
  showSync();
  draw();
}
function agentRow(a, grid) {
  const { state, event, run } = evidence(a.id);
  const work = unlocked && event && (event.summary || event.project);
  const label = event?.source === 'Board claim' ? 'Task claimed' : 'Last handoff';
  return btn(
    'inspect:' + a.id,
    bot(a.id) +
      '<div><strong>' +
      h(a.name) +
      '</strong><span class="state ' +
      state +
      '">' +
      (run ? h(run.label) : work ? label + (state === 'Stale' ? ' · stale record' : '') : 'Activity unknown') +
      '</span>' +
      (run ? '<small>Self-report · ' + date(run.at) + '</small>' : '') +
      (work ? '<span class="work-note">' + (run ? label + ' · ' : '') + h(work) + '</span>' : '') +
      (event
        ? '<small>' + h(event.source) + ' · ' + date(event.lastSeen) + '</small>'
        : grid ? '' : '<small>Connection unknown</small>') +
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
          (k) => '<span>' + k + '<b>' + ((['Unknown', 'Stale'].includes(k) || (k === 'Executing' && unlocked?.reports && !syncError)) ? count(k) : '—') + '</b></span>',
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
    { state, event, run } = evidence(id);
  const result = panelReceipt(unlocked, id);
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
      '<span data-inspecting="' + h(id) + '">' + badge(run?.label || 'Activity unknown') + '</span>' +
      (!run && event && state === 'Stale' ? badge('Stale evidence', true) : '') +
      '<p>' +
      h(a.role) +
      '</p></div>' +
      bot(id) +
      '</div>' +
      (unlocked ? btn('mention:' + id, 'Mention in crew chat · visible to all', 'wide bright') : '') +
      btn('draft:' + id, icon('edit') + 'Local draft only · ' + h(a.name), 'wide bright') +
      checkIns(id) +
      fields({
        Connection: 'Unknown',
        Activity: run ? run.label + ' · self-report' : 'Unknown',
        ...(run ? { 'Reported start': date(run.started), 'Last report': date(run.at) } : {}),
        'Latest board update': unlocked ? event?.summary || event?.project : null,
        'Board assignment': event?.assignment,
        'Last verified heartbeat': null,
        'Last recorded event': date(event?.lastSeen),
        'Pending approvals': null
      }) +
      (run ? '<p>Reported by a board contributor. Agent identity is unverified. A run goes stale after 90 seconds without a signal.</p>' :
        '<p>No current run report. Board updates alone cannot confirm activity.</p>') +
      (result ? btn('result:' + result.path, 'Signed panel reply · ' + date(result.at), 'wide related') : '') +
      (event?.record ? link(repo + 'blob/main/handoffs/' + encodeURIComponent(event.record), 'Open recorded handoff') : '') +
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
        .map((t) => btn('mission:' + t.number, h(t.title) + icon('more'), 'wide related'))
        .join('') || '<p>No linked records in loaded sources.</p>') +
      '<h3>Communication history</h3>' +
      (history.length ? source() + history.map(message).join('') : '<p>No records in loaded sources.</p>'),
  );
}
function missionCard(t) {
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
    (t.number ? '<p>' + h(t.title) + '</p>' : '') +
    '<div class="spread"><div class="person">' +
    (find(id) ? bot(id) : '') +
    '<div><small>' +
    (t.target ? 'Addressed to' : 'Filed by') +
    '</small>' +
    h(find(id)?.name || id) +
    '</div></div>' +
    btn('mission:' + t.number, 'Evidence ' + icon('more')) +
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
      Record: '#' + t.number,
      Status: t.status,
      'Filed by': t.author,
      'Addressed to': t.target,
      'Recorded wording': t.note,
      Owner: null,
      Priority: null,
      Dependencies: null,
      Blocker: t.kind === 'blocker' ? t.title : null,
      'Verified completion': null,
      Source: 'AI COMS · TICKETS.md',
      Observed: date(t.observed),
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
      (!seen.has(eventKey(e)) ? '<i aria-label="Unread this session"></i>' : ''),
    'row message',
  );
}
function draw() {
  if (page === 'Room' && !roster.length) {
    $('#list').innerHTML = recentResults(unlocked, { btn, h, date }) + btn('reload', 'Retry');
    return;
  }
  if (!unlocked && ['Missions', 'Coms'].includes(page)) {
    $('#list').innerHTML = privatePanel();
    return;
  }
  let html = '';
  if (page === 'Room') html = recentResults(unlocked, { btn, h, date }) + roomView();
  if (page === 'Missions')
    html =
      '<p>' +
      (unlocked?.tickets ? 'AI COMS tickets · ' + date(unlocked.observed) : 'Ticket registry unavailable') +
      '</p>' +
      missions
        .map((t) =>
          matches(t.title, t.project, t.author, t.target, t.number) &&
          (!selected() || selected() === missionState(t))
            ? missionCard(t)
            : '',
        )
        .join('');
  if (page === 'Coms')
    html =
      checkIns() +
      source() +
      events
        .filter(
          (e) =>
            (!$('#project-filter').value || projectOf(e) === $('#project-filter').value) &&
            (!unread || !seen.has(eventKey(e))) &&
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
    '<section class="card"><h3>Data sources</h3>' +
    fields({
      Environment: environmentLabel(),
      'Owner board': unlocked?.sources.board ? 'Available' : unlocked ? 'Unavailable' : 'Locked',
      'Ticket registry': unlocked?.sources.tickets ? 'Available' : unlocked ? 'Unavailable' : 'Locked',
      'Handoff archive': unlocked?.sources.handoffs ? 'Available' : unlocked ? 'Unavailable' : 'Locked',
      'Agent reports': runSummary(),
      'Model panel': panelSummary(),
      'Approval inbox': 'Unavailable'
    }) +
    ownerButton() + '</section><div class="summary">' +
    icon('off') +
    'No device connected</div><div class="screen"><div>' +
    icon('off') +
    '</div></div>' +
    '<div class="stack"><button disabled>' +
    icon('Control') +
    'Connect device</button>' +
    btn('draft', icon('Coms') + 'Talk to crew') +
    '<div class="bar"><button disabled>Pause</button><button disabled>Emergency stop</button></div></div>' +
    '<p class="center">Talk to crew posts to AI COMS with Face ID · Device control needs a provider</p>' +
    btn('limits', 'Check device capabilities ' + icon('more'), 'wide')
  );
}
function records() {
  missions = (unlocked?.tickets || []).map((t) => ({
    ...t,
    status: missionState(t),
    observed: unlocked.observed,
  }));
  const board = (unlocked?.messages || []).map((what) => ({
    what,
    kind: 'Board',
    who: what.match(/\[([^\]]+) →/)?.[1] || 'Unknown',
  }));
  const handoffs = Object.entries(unlocked?.presence.agents ?? {})
    .filter(([, event]) => event.record)
    .map(([who, event]) => ({
      who, at: event.lastSeen, kind: 'Archived handoff', what: event.project,
      project: event.project, record: event.record,
    }))
    .sort((a, b) => b.at.localeCompare(a.at));
  const reports = Object.entries(unlocked?.reports || {})
    .map(([who, r]) => ({ who, kind: 'Run report', at: r.at,
      what: 'Self-report · ' + r.job + ' · ' + r.phase, runReport: true }))
    .sort((a,b) => b.at.localeCompare(a.at));
  const distinct = new Map([...reports, ...board, ...(unlocked?.events || []), ...handoffs]
    .map((event) => [eventKey(event), event]));
  events = [...distinct.values()];
}
function lock() {
  generation++;
  clearTimeout(expiry);
  clearTimeout(reportTimer);
  unlocked = null;
  lastSync = undefined;
  seen.clear();
  syncError = '';
  $('dialog').close();
  $('article').replaceChildren();
  records();
  layout();
}
function applyRoom(data) {
  if (!valid(data.observed) || Date.now() - Date.parse(data.observed) > ttl ||
      (unlocked && Date.parse(data.observed) < Date.parse(unlocked.observed)) ||
      !data.sources || !accept(unlocked?.presence, data.presence)) {
    throw new Error('Invalid or older room snapshot');
  }
  // Ignore a delayed revision that would revive an already finished run.
  for (const [id, next] of Object.entries(data.reports || {})) {
    const prev = unlocked?.reports?.[id];
    if (prev && (next.at < prev.at || (prev.run === next.run &&
        ['completed', 'failed', 'cancelled'].includes(prev.phase)))) data.reports[id] = prev;
  }
  unlocked = { ...unlocked, ...data, reports: data.reports ?? null, received: new Date().toISOString() };
  environment = data.environment;
  updateReportClock();
  const partial = Object.values(data.sources).some((available) => !available);
  if (!partial) lastSync = unlocked.received;
  records();
  return partial ? 'Some owner sources unavailable' : '';
}
async function unlock() {
  if (unlocking) return;
  unlocking = true;
  const attempt = ++generation;
  showSync();
  try {
    const data = await fetchStatus(false, true);
    if (attempt !== generation || document.hidden) return;
    const remaining = Date.parse(data.expiresAt) - Date.now();
    if (!Number.isFinite(remaining) || remaining <= 0 || typeof data.roomView !== 'string') throw Error();
    syncError = applyRoom(data);
    failures = 0;
    expiry = setTimeout(lock, Math.min(ttl, remaining));
    layout();
    if (page === 'Coms') crewChat();
  } catch {
    if (attempt === generation) syncError = 'Board locked. Check the passkey and service';
  } finally {
    unlocking = false;
    showSync();
    if ((resumePending || manualPending) && !document.hidden) refresh();
    else schedule();
  }
}
function crewChat(project = 'general', focus, mention = '') {
  if (!unlocked) return;
  openChat(project, focus, {
        modal, h, date, send: sendOrder, receipt, refresh,
        configured: unlocked.panelConfigured, limit: MAX_SEND,
        mention,
        snapshot: () => ({
          agents: roster.map(a => ({ ...a, state:evidence(a.id).state })),
          events, messages:unlocked?.messages, error:syncError, observed:unlocked?.observed, results:unlocked?.results || [],
        }),
      })(unlocked.results, true);
  schedule();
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
      '<label>Project<input id="project" maxlength="40" value="general"></label><label>Message<textarea rows="5"></textarea></label>' +
      '<label><input type="checkbox" id="discussion"> Discussion mode — crew discusses back and forth (max 3 rounds x 3, then synthesis)</label>' +
      '<p id="privacy"></p><p>' + panelSummary() + '</p>' +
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
      ? 'No direct messages. This stays on your device unless you explicitly share it with everyone.'
      : 'Visible to the entire AI COMS board. Passkey required.';
  };
  select.onchange();
}
function review() {
  const type = $('#audience').value,
    project = $('#project').value.trim(),
    text = $('textarea').value.trim(),
    discussion = $('#discussion')?.checked === true || /\bdiscussion mode\b/i.test(text);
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
  if (text.length > MAX_SEND && type === 'Entire crew') {
    $('#result').textContent = 'Message exceeds 2,000 characters. Shorten it before posting.';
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
      ? '<p>Posts a crew-wide order to AI COMS.' + ' ' + panelSummary() + (discussion && unlocked?.panelConfigured ? '. Up to three rounds and a summary.' : '') + '</p><button class="wide bright" id="post">Verify & post to all</button>'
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
  if (!all && unlocked) {
    const share = document.createElement('button');
    share.textContent = 'Review in crew chat · visible to everyone';
    share.className = 'wide';
    share.onclick = () => {
      crewChat(project);
      const area = $('#chat textarea');
      if (!area) return;
      area.value = (ids.length ? ids.map(id => '@' + id).join(' ') : audience) + ' · ' + project + '\n' + text;
      area.oninput();
    };
    box.append(share);
  }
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
      const ctl = new AbortController();
      let stopBtn = null;
      if (discussion) {
        stopBtn = document.createElement('button');
        stopBtn.className = 'wide';
        stopBtn.textContent = 'Stop discussion';
        stopBtn.onclick = () => { ctl.abort(); output.textContent = 'Stopping discussion… check AI COMS for what landed.'; };
        box.append(stopBtn);
      }
      output.textContent = 'Verifying and posting to AI COMS…';
      try {
        const result = await sendOrder({ kind: 'message', project, text, discussion, signal: ctl.signal });
        if (stopBtn) stopBtn.remove();
        output.textContent = receipt(result);
        const panel = result.panel;
        if (unlocked && (panel?.roomIndexed || panel?.panelBoardUpdated)) refresh({ manual: true });
        if (panel?.persisted === false) output.textContent += ' Reply storage unconfirmed.';
        else if (panel?.roomIndexed === false) output.textContent += ' Room delivery unconfirmed.';
        if (panel?.replies?.length) {
          if (panel.mode === 'discussion') {
            const meta = document.createElement('p');
            meta.textContent = 'Discussion: ' + panel.rounds + '/3 rounds · ' + panel.replies.length + '/9 messages · stopped: ' + panel.stopped;
            box.append(meta);
          }
          for (const r of panel.replies) {
            const div = document.createElement('div');
            const head = document.createElement('b');
            head.textContent = (r.round ? 'Round ' + r.round + ' · ' : '') + r.label + ' · ' + new Date(r.at).toLocaleTimeString();
            const body = document.createElement('p');
            body.textContent = r.content;
            div.append(head, body);
            box.append(div);
          }
          if (panel.synthesis) {
            const div = document.createElement('div');
            const head = document.createElement('b');
            head.textContent = panel.synthesis.label;
            const body = document.createElement('p');
            body.textContent = panel.synthesis.content;
            div.append(head, body);
            box.append(div);
          }
          const note = document.createElement('p');
          note.textContent = 'Codex/Astra are poke-only — they reply on the board, not live here. Claude replies live here as Opus via API, and ChatGPT replies live here via the OpenAI API.';
          box.append(note);
        } else if (panel) {
          const note = document.createElement('p');
          note.textContent = panel.status === 'unavailable' ? 'Panel unavailable. No model reply received.' :
            'Panel reply unconfirmed. Check Crew results before sending again.';
          box.append(note);
        }
      } catch {
        output.textContent = 'Posting unconfirmed. Check AI COMS before retrying.';
      }
    };
}
function auditTickets() {
  if (!unlocked) return;
  const attempt = generation;
  modal('Check tickets', '<p>Compare numbered requests on the board with the ticket registry. ' +
    'Save a signed report to AI COMS and link it on the board. No ticket edits, model calls or Docker.</p>' +
    btn('confirm-audit', 'Verify & run check', 'wide bright') + '<p role="status" id="audit-status"></p>');
  const button = $('[data-action="confirm-audit"]');
  const status = $('#audit-status');
  button.onclick = async () => {
    if (attempt !== generation || !unlocked || button.disabled) return;
    button.disabled = true;
    status.textContent = 'Waiting for your passkey…';
    try {
      const reply = await sendOrder({ kind: 'audit', text: '', project: 'ai-coms' });
      if (attempt !== generation || !unlocked) return;
      if (status.isConnected && $('dialog').open)
        modal('Ticket check', resultDetail(reply.result, { h, date }) +
          (reply.boardUpdated ? '' : '<p>Report saved. Board link unconfirmed.</p>') +
          (reply.roomIndexed ? '' : '<p>Room delivery unconfirmed.</p>'));
      refresh({ manual: true });
    } catch {
      status.textContent = 'Check unconfirmed. Refresh Room before trying again.';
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
  if (page === 'Coms' && unlocked) crewChat();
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
    case 'audit':
      auditTickets();
      break;
    case 'mention':
    case 'chat':
    case 'result': {
      const result = unlocked?.results?.find(r => !r.unavailable && r.path === id);
      if (!unlocked || (k === 'result' && !result)) break;
      if (result?.kind === 'audit') modal('Crew result', resultDetail(result, { h, date }));
      else crewChat(result?.project, result?.path, k === 'mention' && find(id) ? id : '');
      break;
    }
    case 'draft':
      draft(id);
      break;
    case 'review':
      review();
      break;
    case 'mission': {
      const mission = missions.find((record) => record.number === id);
      if (mission) missionDetail(mission);
      else modal('Mission unavailable', '<p>This record is no longer in the current snapshot.</p>');
      break;
    }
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
      seen.add(eventKey(record));
      modal(
        find(record.who)?.name || record.who,
        '<pre>' +
          h(record.what) +
          '</pre>' +
          fields({
            Type: record.kind,
            Project: projectOf(record),
            Timestamp: eventTime(record),
            Source: record.runReport ? 'Self-reported via private GitHub' : record.record ? 'AI COMS handoff archive' : 'Owner board',
            Delivery: null,
            ACK: null,
          }) +
          (record.runReport ? link(repo + 'commits/crew-runtime/runtime/runs.json', 'Run report history') :
            record.record
            ? link(repo + 'blob/main/handoffs/' + encodeURIComponent(record.record), 'Open recorded handoff')
            : link(repo + 'blob/main/BOARD.md', 'AI COMS board')) +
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
      refresh({ manual: true });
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
  const response = await fetch(path, { cache: 'no-store', signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw Object.assign(new Error('Source unavailable'), { status: response.status });
  return response.json();
}
function showSync() {
  const message = unlocking ? 'Waiting for owner passkey…' :
    syncing ? 'Synchronizing…' : syncError || (unlocked || snapshot ? '' : 'Board locked');
  $('#notice').textContent = [
    message,
    lastSync ? 'Last successful sync · ' + date(lastSync) : '',
  ].filter(Boolean).join(' · ');
  $('#notice').classList.toggle('sync-error', Boolean(syncError));
}
function schedule() {
  clearTimeout(pollTimer);
  if (document.hidden) return;
  const delay = $('#chat') && !failures ? 10000 : 30000 * 2 ** Math.min(failures, 3);
  pollTimer = setTimeout(() => refresh(), delay);
}
function updateRoom() {
  $('#chat')?.syncResults(unlocked?.results);
  updateReportClock();
  const inspected = $('dialog[open] [data-inspecting]')?.dataset.inspecting;
  if (inspected) {
    const top = $('dialog').scrollTop;
    inspect(inspected);
    $('dialog').scrollTop = top;
  }
  const values = Array.from($('#tools').querySelectorAll('input, select'), (el) => el.value);
  const active = document.activeElement;
  const action = active?.dataset.action;
  const label = active?.getAttribute('aria-label');
  layout();
  $('#tools').querySelectorAll('input, select').forEach((el, index) => {
    if (values[index] !== undefined &&
        (el.tagName !== 'SELECT' || [...el.options].some((option) => option.value === values[index]))) {
      el.value = values[index];
    }
  });
  if (values.length) draw();
  if (!active?.isConnected) {
    const target = [...document.querySelectorAll('[data-action], #tools input, #tools select')]
      .find((el) => (action || label) && el.dataset.action === action && el.getAttribute('aria-label') === label);
    target?.focus({ preventScroll: true });
  }
}
async function refresh({ manual = false } = {}) {
  if (document.hidden) return;
  if (syncing || unlocking) {
    manualPending ||= manual;
    return;
  }
  const force = manual || manualPending;
  resumePending = false;
  manualPending = false;
  syncing = true;
  clearTimeout(pollTimer);
  const attempt = generation;
  let requestUnlock = false;
  try {
    showSync();
    if (unlocked) {
      const data = await refreshRoom(unlocked.roomView);
      if (attempt !== generation || document.hidden) return;
      syncError = applyRoom(data);
    } else {
      const [crew, presence] = await Promise.allSettled([
        !roster.length || force ? get('crew.json') : null,
        get('/api/presence'),
      ]);
      if (attempt !== generation || document.hidden) return;
      if (Array.isArray(crew.value?.agents) && crew.value.agents.length)
        roster = crew.value.agents
          .filter((a) => a && typeof a.id === 'string' && typeof a.name === 'string')
          .sort((a, b) => rank(a.id) - rank(b.id));
      failed = !accept(snapshot, presence.value);
      if (!failed) {
        snapshot = presence.value;
        received = new Date().toISOString();
        lastSync = received;
      }
      if (presence.reason?.status === 403) {
        syncError = '';
        requestUnlock = force;
      } else {
        syncError = failed ? 'Synchronization unavailable' : '';
      }
      if (!roster.length || crew.status === 'rejected') syncError = 'Roster unavailable';
    }
  } catch (error) {
    if (attempt !== generation || document.hidden) return;
    if (error.status === 401) lock();
    else syncError = 'Synchronization failed · showing stale evidence';
  } finally {
    syncing = false;
    if (!document.hidden && attempt === generation) {
      failures = syncError ? failures + 1 : 0;
      updateRoom();
    }
    showSync();
    if (requestUnlock) unlock();
    else if ((resumePending || manualPending) && !document.hidden) refresh();
    else schedule();
  }
}
function resumeSync() {
  failures = 0;
  if (syncing || unlocking) resumePending = true;
  else refresh();
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(pollTimer);
    manualPending = false;
    if (unlocked || unlocking) lock();
    else generation++;
  } else {
    resumeSync();
  }
});
window.addEventListener('pagehide', () => {
  clearTimeout(pollTimer);
  lock();
});
window.addEventListener('pageshow', (event) => {
  if (event.persisted) resumeSync();
});
window.addEventListener('online', resumeSync);
window.addEventListener('offline', () => {
  syncError = 'Offline · synchronization unavailable';
  failed = true;
  updateRoom();
});
let pullStart;
const touchOptions = { passive: true };
document.addEventListener('touchstart', (event) => {
  const finger = event.touches[0];
  pullStart = page === 'Room' && window.scrollY <= 0 && !$('dialog').open && event.touches.length === 1
    ? { x: finger.clientX, y: finger.clientY } : null;
}, touchOptions);
document.addEventListener('touchend', (event) => {
  const finger = event.changedTouches[0];
  if (pullStart && window.scrollY <= 0 && finger &&
      finger.clientY - pullStart.y >= 72 && Math.abs(finger.clientX - pullStart.x) < 55) {
    refresh({ manual: true });
  }
  pullStart = null;
}, touchOptions);
document.addEventListener('touchcancel', () => { pullStart = null; }, touchOptions);
// Keep an installed iPhone app's composer above the on-screen keyboard.
function fitChat() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const log = $('#turns');
  const pinned = log && !log.hidden && log.scrollHeight - log.scrollTop - log.clientHeight < 48;
  document.documentElement.style.setProperty('--chat-height', viewport.height + 'px');
  document.documentElement.style.setProperty('--chat-top', viewport.offsetTop + 'px');
  if (pinned) log.scrollTop = log.scrollHeight;
}
fitChat();
window.visualViewport?.addEventListener('resize', fitChat);
window.visualViewport?.addEventListener('scroll', fitChat);
window.addEventListener('hashchange', () => {
  if (!$('dialog').open && /^#(Chat|Coms)$/i.test(location.hash)) navigate('Coms');
});
refresh();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js').catch(() => {});
