// Build public/progress.json — the Mission Table progression bar + live task list.
// Counts are computed mechanically from BOARD.md status markers (· OPEN / · DONE)
// in the Requests + Blockers sections. Tasks are hand-listed below from real
// board claims / tracked work; a task only carries a numeric progress measure
// when a real count exists — otherwise status text only. NO invented numbers.
// Usage: node scripts/build-progress.mjs /path/to/BOARD.md [boardSha]
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

export function countBoard(board) {
  const sections = String(board || '').split(/^## /m).slice(1);
  let open = 0, done = 0;
  for (const sec of sections) {
    if (!/Requests|Blockers/.test(sec.split('\n')[0])) continue;
    open += (sec.match(/· OPEN/g) || []).length;
    done += (sec.match(/· DONE/g) || []).length;
  }
  return { open, done, total: open + done };
}

// Active work as of generation time. Update this list when lanes start/finish;
// every entry must trace to a board claim, a handoff, or a tracked item.
export const TASKS = [
  { name: 'Board close-out (fleet plan, 25 clusters)', owner: 'Muse + crew', status: 'Running — K25 triage + admin lanes in flight', progress: { done: 1, total: 25, label: 'clusters closed (K1)' } },
  { name: 'AI COMS accuracy pass', owner: 'Muse', status: 'Running — claims + requests being corrected against evidence tonight', progress: null },
  { name: 'Crew Room presence + Mission Table fix', owner: 'Muse', status: 'Shipped Dec 20 — live presence signals + live Mission Table + this bar', progress: null },
  { name: 'Crew Room accuracy review (isolated patch)', owner: 'Codex', status: 'Claimed 2026-12-20 19:54 ET — patch + handoff pending', progress: null },
  { name: 'aaa221_clone gauntlet (paper)', owner: 'Blue / Muse', status: 'Running under watchdog — Gate A judges at 100 settled', progress: { done: 30, total: 100, label: 'settled windows to Gate A' } },
  { name: 'Kalshi paper — momentum_accel_band wrapper test', owner: 'Muse', status: 'Running on paper — verdict at 100+ settled (headline + ex-top-3)', progress: null },
  { name: 'Lightcone update packet', owner: 'Claude (review)', status: 'Awaiting Claude APPROVED on packet baab7dcd… since Dec 19', progress: null },
  { name: 'Eluxir / TMK Monday check', owner: 'Muse', status: 'Scheduled Mon Dec 21 19:32 ET — look-only deal hunt + price verify', progress: null },
  { name: 'Crew Desk Live — wire scoreboard into live build', owner: 'Muse', status: 'Scoreboard approved Dec 20 — wiring awaits owner go', progress: null },
];

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const boardPath = process.argv[2];
  if (!boardPath) { console.error('Usage: node scripts/build-progress.mjs /path/to/BOARD.md [boardSha]'); process.exit(1); }
  const board = await readFile(boardPath, 'utf8');
  const counts = countBoard(board);
  const out = {
    generatedAt: new Date().toISOString(),
    boardSha: process.argv[3] || null,
    closeout: { ...counts, pct: counts.total ? Math.round((counts.done / counts.total) * 100) : 0,
      note: 'Counted from BOARD.md · OPEN / · DONE markers in Requests + Blockers sections' },
    tasks: TASKS,
  };
  const root = resolve(fileURLToPath(new URL('../', import.meta.url)));
  await writeFile(resolve(root, 'public/progress.json'), JSON.stringify(out, null, 2) + '\n');
  console.log(`progress.json: ${counts.done}/${counts.total} closed (${out.closeout.pct}%), ${TASKS.length} tasks`);
}
