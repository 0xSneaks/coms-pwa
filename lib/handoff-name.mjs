// Handoff filenames: YYYY-MM-DD_HHMM_agent_project.md (project may itself
// contain dashes). -> { name, when: 'YYYY-MM-DD HH:MM', agent, project }
export function parseHandoffName(name) {
  const m = /^(\d{4}-\d{2}-\d{2})_(\d{2})(\d{2})_([^_]+)_(.+)\.md$/.exec(typeof name === 'string' ? name : '');
  if (!m) return null;
  return { name, when: `${m[1]} ${m[2]}:${m[3]}`, agent: m[4], project: m[5] };
}
