import { workerPreview } from '../lib/worker-preview.mjs';

export async function POST(request) {
  return workerPreview(request, process.env.VERCEL_ENV);
}
