// POST /api/order — locked "Send to crew". Logic and docs: lib/handlers.mjs
import { handleOrder } from '../lib/handlers.mjs';

// Discussion mode: up to 3 rounds + synthesis of EXP calls.
export const maxDuration = 120;

export async function POST(request) {
  return handleOrder(request, process.env);
}
