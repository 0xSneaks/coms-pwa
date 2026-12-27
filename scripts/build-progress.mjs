// Private counts only. Static task exports have been retired.
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.error('Public progress export disabled. Use the owner mission table.');
  process.exitCode = 1;
}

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
