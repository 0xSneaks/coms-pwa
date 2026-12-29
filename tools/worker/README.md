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

## Owner verification and recovery

**VERIFIED locally** — In the browser test a virtual authenticator unlocks the board. A second assertion authorizes only the fixed SDK simulation for Crew Room. The **Check receipt** action signs a separate read-only request. The client drops results when the owner locks the board. The browser cannot supply a command, budget, provider or destination.

**Disabled by default.** The owner endpoint rejects hosted previews. Only the exact `WORKER_PILOT_MODE=signed-fixture-v1` setting in development or production enables the signed simulation with the existing AI COMS owner configuration. No setting turns on real Docker compute. The local test uses fake GitHub and synthetic credentials. Do not copy production credentials to a preview.

**State** — An approved run would create one shared `worker-receipts/crew-receipt-v1.json` file in private AI COMS. Only a successful create and matching read-back permit execution. A revision-checked write records the outcome. The record’s authentication tag binds it to the repository, origin and owner key. No credential, assertion, private project content or raw SDK output is recorded.

| Observed state | Action |
| --- | --- |
| Empty | An owner may approve the one simulation. |
| Claimed | Use Check receipt. A crash may leave this state indefinitely. Do not resubmit or delete the claim. |
| Completed | The simulated command and simulated deletion succeeded. |
| Failed or reconcile | Inspect the record and commit history. No automatic retry. |
| Unverified | Verify service access and record integrity before deciding what to do. |

The default branch must preserve this file. Deletion, branch rollback or a key rotation requires independent reconciliation. The signed fixture does not provide a tamper-proof or transactional billing ledger. The temporary directory described above only covers an individual SDK invocation.

## Private cloud controller

**VERIFIED locally** — Run `node --test tools/worker/cloud-pilot.test.mjs` separately on Node 24. This exercises the pinned SDK, a virtual authenticator, temporary SQLite files and simulated Docker responses. The PWA has no route to this controller.

**INTENT** — `cloudPilot` in `cloud-pilot.mjs` is for a trusted, persistent host. Only trusted code supplies the owner credential, HTTPS origin, RP ID, signing secret, account-bound token source, policy ID and revision, budget service and dedicated file-backed database. Use a test transport only with synthetic credentials. Never accept these dependencies from a request.

1. `challenge()` returns a fixed plan, ID, passkey options and a signed token. A future owner interface must display the exact plan before approval. The 90-second approval binds the ID, plan, owner and site. Hosted fixture and offline test approvals cannot authorize cloud work.
2. `run({ id, token, assertion }, signal)` checks owner verification and requires a zero-additional-cost reservation covering this account and job through deletion. The host must enforce that guarantee externally. No such service is configured. A [promotional balance](https://docs.docker.com/subscription-billing/plans/docker-sandboxes/) or timeout is insufficient.
3. One SQLite claim covers the pilot across restarts. The controller checks provider capabilities and policy revision, requests one Micro and saves its ID before waiting. The shared probe checks effective network policy and bindings before running only `/bin/true`.
4. `status()` reads the local record. After interruption, `recover()` only checks or removes the recorded sandbox with matching ID, name, job label and conditional revision. Completion requires a successful exit and a subsequent provider read reporting absence. The controller blocks the SDK's automatic unconditional deletion on a failed create.

**Reconcile** — Preserve the database and reservation. If creation was ambiguous, inspect the provider independently. Never guess an ID, retry creation, replace the database or restore a stale snapshot. SQLite alone cannot prevent rollback. Keep a single protected ledger on persistent storage, outside any ephemeral preview filesystem.

## Open gates

**UNKNOWN** — Independent review, owner iPhone verification, live provider behavior, retention and billing enforcement remain open. A live pilot also needs a protected host, rollback protection, an authenticated return path and a separate owner decision. No deployment, live run or spending is authorized by this code.
