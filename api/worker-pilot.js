import { handleWorkerPilot } from '../lib/worker-pilot.mjs';

export const maxDuration = 45;

export async function POST(request) {
  return handleWorkerPilot(request, process.env);
}
