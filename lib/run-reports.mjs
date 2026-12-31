// Private repo contributors can self-report. This is never an identity,
// permission, receipt or independently observed provider status.
import { crewIdFor } from './presence.mjs';

const phases = new Set(['start', 'heartbeat', 'completed', 'failed', 'cancelled']);
const jobs = new Set(['build', 'test', 'review', 'research', 'check']);
const timestamp = value => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;

export function readReports(text, now) {
  if (typeof text !== 'string' || text.length > 16384) return null;
  let doc;
  try { doc = JSON.parse(text); } catch { return null; }
  if (doc?.version !== 1 || !doc.agents || typeof doc.agents !== 'object' ||
      Array.isArray(doc.agents) || Object.keys(doc.agents).length > 64) return null;
  const reports = {};
  for (const [id, r] of Object.entries(doc.agents)) {
    if (crewIdFor(id) !== id || !r || typeof r.run !== 'string' || !/^[a-f0-9]{16}$/.test(r.run) ||
        !phases.has(r.phase) || !jobs.has(r.job) || !timestamp(r.started) || !timestamp(r.at) ||
        r.started > r.at || (r.phase === 'start' && r.started !== r.at) ||
        Date.parse(r.at) > now || now - Date.parse(r.at) >= 86400000) continue;
    const { run, phase, job, started, at } = r;
    reports[id] = { run, phase, job, started, at };
  }
  return reports;
}
