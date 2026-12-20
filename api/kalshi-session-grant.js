// POST /api/kalshi-session-grant — owner Face ID signs a Kalshi session/schedule grant. Logic and docs: lib/kalshi-session-grant.mjs
import { handleKalshiSessionGrant } from '../lib/kalshi-session-grant.mjs';

export async function POST(request) {
  return handleKalshiSessionGrant(request, process.env);
}
