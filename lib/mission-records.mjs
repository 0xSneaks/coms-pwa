// Return headings and allowlisted evidence paths only. Never return original bodies or fetch linked content.
export function missionRecords(source) {
  if (!source) return null;
  const records = [];
  for (const [index, line] of source.split('\n').entries()) {
    if (!line.startsWith('## #')) {
      const current = records.at(-1);
      if (current && /^- (?:original:|VERIFIED )/.test(line)) {
        for (const [, url] of line.matchAll(/\]\(([^)\s]+)\)/g)) {
          if (
            !/^(?:handoffs\/[\w-]+\.md|https:\/\/github\.com\/0xSneaks\/[\w-]+\/(?:pull|issues)\/\d+)$/.test(
              url,
            )
          )
            continue;
          current.links ??= [];
          if (current.links.length < 8 && !current.links.includes(url)) current.links.push(url);
        }
      }
      continue;
    }
    const match = /^## #(\d+) · ([^·]+) · ([^·]+) · (?:📨 )?\[([^\]]+)\] ([^·]+) · (.+)$/.exec(line);
    if (!match) {
      const fallback = /^## #(\d+) · ([^·]+) · ([^·]+) · (.+)$/.exec(line);
      if (fallback)
        records.push({
          line: index + 1,
          number: fallback[1],
          state: fallback[2],
          kind: fallback[3],
          title: fallback[4].slice(0, 240),
          project: 'Unknown',
        });
      continue;
    }
    const [, number, state, kind, parties, project, title] = match;
    const [author, target] = parties.split(' → ');
    records.push({
      line: index + 1,
      number,
      state,
      kind,
      author,
      target,
      project: project.trim(),
      title: title.slice(0, 240),
    });
  }
  return records.reverse();
}
