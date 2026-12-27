// Private board events. Return only after owner verification.
function etToISO(day, hhmm) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  const h = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '');
  if (!m || !h) return null;
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
  const want = `${m[2]}/${m[3]}/${m[1]}, ${h[1].padStart(2, '0')}:${h[2]}`;
  for (const off of [4, 5]) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +h[1] + off, +h[2]));
    if (fmt.format(d) === want) return d.toISOString();
  }
  return null;
}
const clean = (s, max) => {
  const out = String(s || '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
};
function section(board, title) {
  const lines = String(board || '').split('\n');
  const start = lines.findIndex((l) => l.startsWith('## ') && l.includes(title));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (l.startsWith('## ')) break;
    out.push(l);
  }
  return out;
}

export function buildFeed(board) {
  const events = [];
  for (const raw of section(board, 'Latest handoffs')) {
    if (!raw.trim().startsWith('- ')) continue;
    // Current format: "- [from → to] project · summary · [handoff](handoffs/YYYY-MM-DD_HHMM_agent_slug.md)"
    // The authoritative timestamp is the handoff filename itself.
    const file = /handoffs\/(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})_([a-z0-9-]+)_/.exec(raw);
    if (!file) continue;
    const who = /\[([^\]→>]+)/.exec(raw);
    const text = raw.replace(/^-\s*/, '').replace(/·?\s*\[handoff\]\([^)]*\)\s*$/, '');
    events.push({
      at: etToISO(file[1], `${file[2]}:${file[3]}`),
      kind: 'handoff',
      who: clean(who ? who[1] : file[4], 30),
      what: clean(text, 180),
    });
  }
  for (const title of ['Requests', 'Blockers']) {
    for (const raw of section(board, title)) {
      if (!raw.includes('· DONE')) continue;
      const when = /(\d{4}-\d{2}-\d{2})(?:\s+~?(\d{1,2}:\d{2})\s*ET)?/.exec(raw);
      if (!when?.[2]) continue;
      const who = /\[([^\]→>]+)(?:→[^\]]*)?\]/.exec(raw);
      events.push({
        at: etToISO(when[1], when[2]),
        kind: 'closed',
        who: clean(who ? who[1] : 'crew', 30),
        what: clean(raw.replace(/^-\s*📨?\s*/, ''), 180),
      });
    }
  }
  for (const raw of section(board, 'Active claims')) {
    const line = raw.trim();
    if (!line.startsWith('- ')) continue;
    const who = /\[([^\]→>]+)(?:→[^\]]*)?\]/.exec(line);
    const started = /started (\d{4}-\d{2}-\d{2}) (\d{1,2}:\d{2}) ET/.exec(line);
    if (started)
      events.push({
        at: etToISO(started[1], started[2]),
        kind: 'claim',
        who: clean(who ? who[1] : 'crew', 30),
        what: clean(line, 180),
      });
    const rel = /RELEASED (\d{4}-\d{2}-\d{2}) (\d{1,2}:\d{2}) ET/.exec(line);
    if (rel)
      events.push({
        at: etToISO(rel[1], rel[2]),
        kind: 'released',
        who: clean(who ? who[1] : 'crew', 30),
        what: clean(line, 180),
      });
  }
  return events
    .filter((e) => e.at)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 60);
}
