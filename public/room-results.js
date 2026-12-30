export function recentResults(room, { btn, h, date }) {
  if (!room) return '';
  const rows = (room.results || []).map(r => {
    if (r.unavailable) return '<p>One result could not be verified.</p>';
    const title = r.kind === 'audit' ? 'Ticket check' : r.project + ' · ' + r.replies.length + ' replies';
    const preview = r.kind === 'audit' ? r.replies[0].content.split('\n')[0] : r.topic;
    return btn('result:' + r.path, '<div><strong>' + h(title) + '</strong><small>' +
      h(date(r.at)) + '</small><span class="excerpt">' + h(preview.slice(0, 120)) + '</span></div>', 'wide related');
  });
  return '<section class="card"><div class="spread"><h3>Crew results</h3>' +
    btn('audit', 'Check tickets', 'quiet') + '</div>' +
    (rows.join('') || '<p>New checks and panel replies will appear here.</p>') + '</section>';
}

export function resultDetail(result, { h, date }) {
  const replies = result.synthesis ? [...result.replies, result.synthesis] : result.replies;
  const state = result.stopped ? ' · Discussion ended · ' + result.stopped :
    result.status === 'partial' ? ' · Partial replies' : '';
  return '<p>' + h(result.project + ' · ' + date(result.at) + state) + '</p><h3>' +
    h(result.topic) + '</h3>' + replies.map(r => '<section class="card"><strong>' +
      h((r.round ? 'Round ' + r.round + ' · ' : '') + r.label) + '</strong><p>' +
      h(r.content).replaceAll('\n', '<br>') + '</p></section>').join('');
}
