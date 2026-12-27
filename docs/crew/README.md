# Crew Room preview

[Owner inbox and sharing draft, test evidence and release limits](PRIVATE.md)

The following notes describe the prior six-screen baseline.
The default route opens the new shell. Settings links to the classic room, command composer and roll call. The original passkey enrollment and specialized approval routes remain separate. The app adds no production dependencies.

[Before](Before.png) · [Room](Room.png) · [Command](Command.png) · [Agent inspector](Inspector.png) · [Missions](Missions.png) · [Approvals](Approvals.png) · [Coms](Coms.png) · [Control](Control.png) · [Device check](Device.png)

The 393 × 852 captures use Chromium with reduced motion and no live API connection. Before shows main at 543a8900018f81f696fdd3602628d6e7990d5c22. The new room uses original offline Blender renders of the 24 roster identities, with decorative CSS motion. The retirement marker in AGENTS-ROSTER takes precedence over an old roll call signature.

## Data boundaries

- Board evidence expires after an hour and snapshots after two minutes. Connection, model, usage and execution remain unknown without authenticated runtime sources. Presence is polled every 30 seconds while visible.
- Legacy public feed and progress URLs return empty locked records. Feed events require owner verification and an explicit timestamp. The updated offline worker removes the earlier cache on activation. Earlier releases, repository history and downloaded copies are unaffected. The optional room read returns ticket headings, allowlisted evidence links and board requests after the existing status passkey check. Private responses are no-store, held only in memory and cleared on lock, hide or expiry. A target is an addressee. Assignment, completion and dependencies require separate evidence.
- A reviewed whole-crew message uses the existing passkey order flow. The result distinguishes order storage and board recording from delivery. Restricted audiences are local drafts only. Unread indicators track opened records in the current view session.
- No general approval queue or execution adapter was verified. No owner decision, private approval history, remote session, device interaction or microphone access is enabled. A separate independent review is required before enabling decisions. No live orders or real credentials were used in tests.
- No physical iPhone, Safari, production infrastructure or actual owner passkey was tested.

## Verification

Run npm ci, npm run check and npm test. Run node --test --test-isolation=none test/*.test.mjs for individual results. With Playwright available and CHROMIUM_PATH set to Chromium, run node test/art-browser.mjs and node test/e2e-send.mjs. For node test/console-browser.mjs serve public/ on localhost port 3000. The browser harnesses use test records and local services.

[Full results](results.txt) · [Classic responsive checks](../art-verification.json)

The old browser scripts expected a separate React button and a static server with a working presence API. They now exercise the actual Check button with input and an explicit empty presence fixture. Browser tests cover the classic route and new shell separately.

## Follow-up checks

89 automated tests and 18 virtual passkey checks passed. The mobile suite checked project filters, addressed drafts, copy or manual fallback, device diagnostics, mission navigation and unavailable controls at 320, 393 and 430 pixels. The original classic layout report is retained. The browser exposed no local English voice, so optional readout of the fixed disconnected status remains unverified. Static hosting and deployment can report different permissions policies. No permissions or remote sessions are requested by the device check.

## Roll call history

Unlock the board in Coms or Missions using the existing owner status passkey. When the Requests section contains a matching order, Coms and the expanded Command counts show up to ten roll calls. Inspectors show marks for that exact roster ID. History reads the existing board snapshot and cannot initiate a roll call. Check marks are board reports with an ET clock time, without an independently verified agent identity or a separate response date. The static preview has no authenticated API. The end-to-end tests use isolated records only.

## Owner evidence

The anonymous presence route denies the default board before reading GitHub or looking in cache. Other configured sources can only supply anonymously accessible data. The new room reuses the existing owner passkey status read to derive timestamped claims and author-matched handoffs, without a second private fetch or public cache. Open Command, expand counts and unlock, or unlock from Coms or Missions. Locking clears the private snapshot. The classic room cannot display private presence through its anonymous route.

Deployment checks must use an authorized origin and matching relying party. Keep the deployment's protected access settings. No production passkey or write token is required for local tests.
