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
  const event = snapshot?.agents?.[id];
  if (
    !valid(snapshot?.generatedAt, now) ||
    !valid(event?.lastSeen, Date.parse(snapshot.generatedAt)) ||
    !event.source
  )
    return { state: 'Unknown' };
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
