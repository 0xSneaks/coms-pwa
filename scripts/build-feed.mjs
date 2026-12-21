// Build public/feed.json — the Feed tab: a chronological stream of real ai-coms
// events parsed from BOARD.md only (no hand-written entries):
//   - Latest handoffs lines        -> kind "handoff"
//   - Requests/Blockers DONE lines -> kind "closed"
//   - Active claims lines          -> kind "claim" (started) / "released"
// Timestamps are the board's own ET wall-clock stamps, converted to ISO.
// Usage: node scripts/build-feed.mjs /path/to/BOARD.md [boardSha]
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

function etToISO(day, hhmm) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day || '');
  const h = /^(\d{1,2}):(\d{2})$/.exec(hhmm || '12:00');
  if (!m || !h) return null;
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const want = `${m[2]}/${m[3]}/${m[1]}, ${h[1].padStart(2, '0')}:${h[2]}`;
  for (const off of [4, 5]) {
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +h[1] + off, +h[2]));
    if (fmt.format(d) === want) return d.toISOString();
  }
  return null;
}
const clean = (s, max) => {
  const out = String(s || '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').replace(/\s+/g, ' ').trim();
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
};
function section(board, title) {
  const lines = String(board || '').split('\n');
  const start = lines.findIndex((l) => l.startsWith('## ') && l.includes(title));
  if (start < 0) return [];
  const out = [];
  for (const l of lines.slice(start + 1)) { if (l.startsWith('## ')) break; out.push(l); }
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
    events.push({ at: etToISO(file[1], `${file[2]}:${file[3]}`), kind: 'handoff',
      who: clean(who ? who[1] : file[4], 30), what: clean(text, 180) });
  }
  for (const title of ['Requests', 'Blockers']) {
    for (const raw of section(board, title)) {
      if (!raw.includes('· DONE')) continue;
      const when = /(\d{4}-\d{2}-\d{2})(?:\s+~?(\d{1,2}:\d{2})\s*ET)?/.exec(raw);
      if (!when) continue;
      const who = /\[([^\]→>]+)(?:→[^\]]*)?\]/.exec(raw);
      events.push({ at: etToISO(when[1], when[2] || '12:00'), kind: 'closed',
        who: clean(who ? who[1] : 'crew', 30), what: clean(raw.replace(/^-\s*📨?\s*/, ''), 180) });
    }
  }
  for (const raw of section(board, 'Active claims')) {
    const line = raw.trim();
    if (!line.startsWith('- ')) continue;
    const who = /\[([^\]→>]+)(?:→[^\]]*)?\]/.exec(line);
    const started = /started (\d{4}-\d{2}-\d{2}) (\d{1,2}:\d{2}) ET/.exec(line);
    if (started) events.push({ at: etToISO(started[1], started[2]), kind: 'claim',
      who: clean(who ? who[1] : 'crew', 30), what: clean(line, 180) });
    const rel = /RELEASED (\d{4}-\d{2}-\d{2})/.exec(line);
    if (rel) events.push({ at: etToISO(rel[1], '12:00'), kind: 'released',
      who: clean(who ? who[1] : 'crew', 30), what: clean(line, 180) });
  }
  return events.filter((e) => e.at).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 60);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const boardPath = process.argv[2];
  if (!boardPath) { console.error('Usage: node scripts/build-feed.mjs /path/to/BOARD.md [boardSha]'); process.exit(1); }
  const board = await readFile(boardPath, 'utf8');
  const events = buildFeed(board);
  const out = { generatedAt: new Date().toISOString(), boardSha: process.argv[3] || null, events };
  const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
  await writeFile(resolve(root, 'public/feed.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(`feed.json: ${events.length} events`);
}
