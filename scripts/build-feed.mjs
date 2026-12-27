// The former static exporter is retired. No board material belongs in public/.
export { buildFeed } from '../lib/board-feed.mjs';
import { pathToFileURL } from 'node:url';
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.error('Public feed export disabled. Use the owner board in Crew Room.');
  process.exitCode = 1;
}
