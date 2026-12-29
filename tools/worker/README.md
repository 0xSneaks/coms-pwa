# Crew Room worker pilot · #176

**VERIFIED locally** — Opt in with `/?workerPreview=1#Workers` on a preview deployment. Choose **Run SDK test**. Three receipt checks run on the device. A fourth runs the real Docker TypeScript SDK against simulated API responses. Look for **4/4 checks passed** in Room. A missing, stale or mismatched SDK confirmation cannot produce a pass. Without the query parameter the original three-check simulation stays on-device.

## Reproduce

At repository root on Node 24 run `npm ci --ignore-scripts --no-audit --no-fund`, then `npm run check`. Run `node test/e2e-send.mjs` with Playwright and Chromium for the full local browser, virtual passkey and fixture flow. The tests use no live VM. The SDK is [experimental](https://docs.docker.com/sandboxes-api/).

## Preview boundary

`POST /api/worker-fixture` is disabled outside Vercel preview. Its only inputs are two random UUID headers. It receives no project content, prompt or command. It requires same-origin requests, which is not authentication. Any visitor with preview access can run this simulation. It cannot provision resources. It uses no real Docker token. Like any preview function it consumes hosting resources.

The handler coalesces concurrent identical IDs in one process with a four-job limit. Each run gets a temporary directory deleted before the response. There is no durable cross-instance deduplication or production ledger. The preview never supplies a live transport. Stopping, locking, or timing out aborts the browser request and discards late replies. The simulated server work can still finish if disconnected.

## Contract

- Caller supplies a trusted private parent directory and an opaque ID and thread. A fixed subdirectory permits one claim for the entire pilot. Directory creation must be atomic on the same persistent filesystem. A different directory is a separate ledger.
- Only task `crew-receipt-v1` is accepted. No user command, project content, mount, secret, or port. The only command is `/bin/true`. The dispatcher requests Micro, no automatic credential bindings, an attached fixture policy, and deletion at 60 seconds. It checks effective deny-all with no network exceptions before running.
- Work deadline 45 seconds. Deletion gets a fresh 10-second budget. Uncertain creation or deletion yields `reconcile`. Do not clear the claim or retry until resource absence is independently confirmed. The [cloud timeout](https://docs.docker.com/sandboxes-api/) is a fallback, not a spending cap.
- `readReceipt` filters fields and checks job and thread. It does not authenticate a caller. Store no credentials, prompts, raw SDK responses or stdout. The receipt is local to the test directory and has no authority over Crew Room status.

## Open gates

**INTENT** — Before real dispatch, require independent review, an authenticated owner action bound to the exact job, shared persistent atomic claims, external cleanup reconciliation and an authenticated return path. Verify actual provider policy, retention, billing limits and deletion. No live pilot, deployment or spending is authorized by this code. An ephemeral Vercel filesystem cannot serve as the ledger.
