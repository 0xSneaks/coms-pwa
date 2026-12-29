# Crew Room worker pilot · #176

**VERIFIED scope** — Offline contract tests for the Docker TypeScript SDK. The dispatcher defaults to disabled. Only fixture mode with a test transport is implemented. There is no HTTP route, live credential source, browser import or background schedule. PR #18 remains a separate on-device simulation.

## Reproduce

From this directory on Node 24, run `npm ci --ignore-scripts --no-audit --no-fund`, then `npm test`. Installation requires npm registry access. The tests substitute Docker responses in memory. They require no account and exercise no VM. The SDK is [experimental](https://docs.docker.com/sandboxes-api/).

## Contract

- Caller supplies a trusted private parent directory and an opaque ID and thread. A fixed subdirectory permits one claim for the entire pilot. Directory creation must be atomic on the same persistent filesystem. A different directory is a separate ledger.
- Only task `crew-receipt-v1` is accepted. No user command, project content, mount, secret, or port. The only command is `/bin/true`. The dispatcher requests Micro, no automatic credential bindings, an attached fixture policy, and deletion at 60 seconds. It checks effective deny-all with no network exceptions before running.
- Work deadline 45 seconds. Deletion gets a fresh 10-second budget. Uncertain creation or deletion yields `reconcile`. Do not clear the claim or retry until resource absence is independently confirmed. The [cloud timeout](https://docs.docker.com/sandboxes-api/) is a fallback, not a spending cap.
- `readReceipt` filters fields and checks job and thread. It does not authenticate a caller. Store no credentials, prompts, raw SDK responses or stdout. The receipt is local to the test directory and has no authority over Crew Room status.

## Open gates

**INTENT** — Before real dispatch, require independent review, an authenticated owner action bound to the exact job, shared persistent atomic claims, external cleanup reconciliation and an authenticated return path. Verify actual provider policy, retention, billing limits and deletion. No live pilot, deployment or spending is authorized by this code. An ephemeral Vercel filesystem cannot serve as the ledger.
