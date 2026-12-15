// POST /api/gateway — Experiential gateway for Betty + ChatGPT. Logic: lib/gateway.mjs
// GET  /api/gateway — health (no secrets, booleans only)
import { handleGateway, handleHealth } from '../lib/gateway.mjs';

export async function POST(request) { return handleGateway(request, process.env); }
export async function GET() { return handleHealth(process.env); }
