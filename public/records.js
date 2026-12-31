export const states = [
  'Executing',
  'Reasoning',
  'Approval needed',
  'Blocked',
  'Idle',
  'Offline',
  'Stale',
  'Unknown',
];
export const ttl = 120000;
export function valid(date, now = Date.now()) {
  return typeof date === 'string' && Number.isFinite(Date.parse(date)) && Date.parse(date) <= now;
}
// Presence contains historical board evidence only. Never promote recency to runtime.
export function signal(snapshot, id, failed, now = Date.now()) {
  let event = snapshot?.agents?.[id];
  if (
    !valid(snapshot?.generatedAt, now) ||
    !valid(event?.lastSeen, Date.parse(snapshot.generatedAt)) ||
    !event.source
  )
    return { state: 'Unknown' };
  // Display the latest board action without changing the archive timestamp in the feed.
  if (event.claim && valid(event.claimedAt, Date.parse(snapshot.generatedAt)) &&
      Date.parse(event.claimedAt) >= Date.parse(event.lastSeen)) {
    event = { ...event, source: 'Board claim', project: event.assignment,
      lastSeen: event.claimedAt, summary: event.claim };
  }
  const stale =
    failed || now - Date.parse(snapshot.generatedAt) > ttl || now - Date.parse(event.lastSeen) > 3600000;
  return { state: stale ? 'Stale' : 'Unknown', event };
}
export function accept(previous, next, now = Date.now()) {
  return (
    valid(next?.generatedAt, now) &&
    next.agents &&
    typeof next.agents === 'object' &&
    !Array.isArray(next.agents) &&
    (!previous || Date.parse(previous.generatedAt) <= Date.parse(next.generatedAt))
  );
}
export function missionState(ticket) {
  if (['CLOSED', 'DONE', 'COMPLETED'].includes(ticket.state)) return 'Completed';
  if (ticket.state === 'BLOCKED' || (ticket.state === 'OPEN' && ticket.kind === 'blocker')) return 'Blocked';
  if (['ACTIVE', 'IN PROGRESS', 'CLAIMED'].includes(ticket.state)) return 'Active';
  return ticket.state === 'OPEN' ? 'Open' : 'Unknown';
}
export function receipt(result) {
  if (!/^orders\/[\w-]+\.md$/.test(result?.orderPath) || typeof result.boardUpdated !== 'boolean')
    return 'Save unverified. Check AI COMS before retrying.';
  return (
    (result.boardUpdated ? 'Recorded on board' : 'Order saved · board update unconfirmed') +
    ' · ' +
    result.orderPath +
    ' · Delivery and ACK unknown'
  );
}

// The archive builder assigns noon to date-only records. Never show that as an observed time.
export function eventTime(e) {
  if (e.kind === 'released' || e.kind === 'closed') {
    const day =
      e.kind === 'released'
        ? /RELEASED (\d{4}-\d\d-\d\d)/.exec(e.what)?.[1]
        : /\d{4}-\d\d-\d\d/.exec(e.what)?.[0];
    return day || 'Unknown';
  }
  if (!valid(e.at)) return 'Unknown';
  return new Date(e.at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}
export function milestone(p) {
  return Number.isSafeInteger(p?.done) &&
    Number.isSafeInteger(p.total) &&
    p.total > 0 &&
    p.done >= 0 &&
    p.done <= p.total &&
    typeof p.label === 'string' &&
    p.label.trim()
    ? p.done + ' of ' + p.total + ' · ' + p.label
    : null;
}
export function addressedTo(record, id) {
  return [record.target, record.author].some((list) => list?.split(/,\s*/).includes(id));
}
