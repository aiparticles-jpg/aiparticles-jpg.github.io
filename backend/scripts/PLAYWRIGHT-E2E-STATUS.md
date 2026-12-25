# VoiceLink Playwright two-user E2E — durable run notes

Updated: 2026-12-26

## Purpose
Exercise the published VoiceLink UI in two independent Playwright browser contexts with separate Supabase anonymous identities and separate IndexedDB stores. This is a real app/backend E2E run, not a mocked unit test.

## Required scenarios
- User A creates an invitation and returns from the invitation screen to the home screen.
- User B creates a separate invitation.
- User A redeems B's invitation while already on the home screen.
- Verify that B (the invitation creator) receives A as a contact and persists A's public `display_name`.
- User B then redeems A's earlier invitation. This exercises a second invitation for an already existing pair; assert exactly one local contact on each side.
- Continue with bidirectional messaging/call checks, then delete locally on one side and verify the other side's local contact remains.
- Capture screenshots at invitation creation, navigation back home, redemption forms, contact arrival on both sides, contact cards, and deletion confirmation/result. Upload screenshots and failure diagnostics as a GitHub Actions artifact.

## Findings so far
- An earlier two-user run demonstrated that the redeemer had a local contact record and the encrypted contact-link message was sent, but the inviter did not create its contact.
- The receiver inbox processor in `js/pairwise-sharedworker-inbox-v2.mjs` accepted only a body containing `invitation_id`. The producer had started sending `invitation_id` plus optional `display_name`. The processor therefore quarantined the message as `invalid_pairwise_contact_linked`.
- Updated the inbox processor to accept the optional, validated `display_name` while retaining compatibility with the legacy invitation_id-only body.
- Added a processor-level regression test for valid responder display names and malformed display names.
- Added Playwright screenshot capture and CI artifact upload for screenshots/failure diagnostics.

## Current state
The two-user E2E has passed on commit `bc2c1aa2b14129a06962e2bc65f21fbd3b1920f2`, including reverse invitation, repeat invitation, deletion, fresh re-invitation, bidirectional encrypted chat, WebRTC connection, bidirectional audio RTP, and hangup. Its screenshots were downloaded and visually inspected. A further regression assertion then exposed a stale global status label after re-invitation; that assertion failed as intended before the app fix. The app fix is committed as `12d20eb5dc71d6d4da1fde05090df0b3f26428bd`; the E2E rerun `51851886856` is still running at the time of this update. **Do not mark the new status regression green until that rerun completes successfully.**

## Test protocol
For every newly discovered defect:
1. Reproduce it against the current implementation.
2. Add a regression test that fails before the fix.
3. Apply the smallest agreed fix.
4. Run the same regression test and confirm it passes.
5. Keep the regression test.
6. Re-run the real two-context Playwright scenario and inspect screenshots, browser errors, and backend state.

## Latest relevant commits
- `c88f55efc980bcc429af8c800dd9e8f8a3e03012` — add reverse invitation after A returns to home.
- `2211f82c52fdbbe7883e90a65ca945d0c97654f2` — assert repeated invitation reuses existing pair without duplicates.

Append future run IDs, commit SHAs, pass/fail summaries, screenshot artifact IDs, and root-cause notes here after each run. Keep secrets, invite URLs, tokens, and user identifiers out of this file.

## 2026-12-26 follow-up

- The reverse-invitation flow was executed in two independent Chromium contexts against the real Supabase project. A created an invitation, left the invitation screen, returned to home; B created a separate invitation; A redeemed B's invitation while on home. Both IndexedDB contact records appeared and B stored A's public name `Имя A для B`.
- The first follow-up run then failed in the test harness because it tried to click A's contact-list item even though the redemption flow had already opened A's contact card. The screenshots confirm the UI was already on the contact card. The harness now checks whether the contact card is visible before clicking the list item.
- The previous run also exposed a stale back-navigation click in the harness; that was removed. These were test-navigation defects, not observed failures of contact creation.
- Screenshots from run `51850612313` (artifact `17873564018`) were downloaded and visually inspected: A's home screen after backing out, A's redemption form with the public-name field populated, A's opened contact card, and B's home list showing the received contact named `Имя A для B`.
- Run `51850612313` still failed at the contact-card click described above. The corrected rerun is `51850836265`, commit `7ec57522c2a2926f92e70e8a57a9e57d6acffc07`; it was queued when this note was written. Do not mark the full scenario green until this run completes and its screenshots are inspected.
- Pages publishing was consolidated into `.github/workflows/deploy-voicelink-pages.yml`, named **VoiceLink Pages — deploy on app changes**. The old manual-only `deploy-pages.yml` and the old recovery workflow were deleted. The new workflow has no manual dispatch; it pushes only on changes to published app files (plus changes to its own workflow file). Version counting is restricted to commits touching published app paths. Successful deployment: run `51850665174`, generated version `2026.12.25-1390`, cache key `cef70e2e77af`.
- The docs/test-only commit `7ec57522c2a2926f92e70e8a57a9e57d6acffc07` did not trigger a Pages deployment; it triggered only the E2E and syntax workflows.

## 2026-12-26 — mobile E2E, repeat-invite fix, and stale deletion-status regression

- The two-user Playwright contexts now emulate a phone viewport: 360×800 CSS px, device scale factor 2, `isMobile: true`, and touch enabled. This is Chromium mobile emulation, not a physical Android device.
- E2E run `51851241142` on app-fix commit `bc2c1aa2b14129a06962e2bc65f21fbd3b1920f2` passed. It exercised:
  - A creates an invitation, returns home; B creates a separate invitation; A redeems B's invitation; both sides store the pair and B receives A's public name.
  - Reverse redemption and repeated invitation for an existing pair, with exactly one local contact per side.
  - Bidirectional encrypted chat; no peer raw Auth UUID in pairwise IndexedDB.
  - Incoming-call event; both RTCPeerConnections connected; bidirectional audio RTP counters advanced with live local/remote tracks; hangup closed both connections.
  - Independent local deletion; the peer's contact remained; both deletion Outboxes drained.
  - Fresh invitation after both deletions created new directional surrogates and propagated the new display name; both contacts survived reload.
- Screenshot artifact `17874450390` (run `51851241142`) was downloaded and visually inspected at mobile dimensions. The screenshots show the invitation/redemption forms, contact cards, deletion confirmations, restored contact, and repeated-invitation path.
- That visual inspection showed the contact screen still displaying the global status title **“Контакт удалён”** after the pair had been re-created. The earlier E2E assertions checked contact records and duplicate counts but not this stale status text.
- Added a regression assertion to `backend/scripts/test-two-user-browser-call.mjs` to require that neither user continues to display “Контакт удалён” after a fresh pair has been created.
- Red confirmation: run `51851744481`, commit `d1326b347b5fa971c05bc653b4e6c06e91530e36`, failed exactly at that new assertion. The observed value was `Контакт удалён` for User A even though the new contact record existed and the Inbox trace showed `PAIRWISE_CONTACT_LINKED` decrypted, validated, and processed.
- Root cause: contact deletion sets a persistent global call/status panel label. Re-creating a contact refreshed the local contact list but did not clear this old deletion label.
- Fix: commit `12d20eb5dc71d6d4da1fde05090df0b3f26428bd` resets the stale deletion status to “Локальная идентичность готова” when `refreshContactOptions` sees that contacts exist again. It does not clear the deletion label while the local contact list remains empty.
- Post-fix checks: Pages deployment run `51851886767` succeeded; syntax/type-check run `51851886789` succeeded; contact-import regression workflow `51851886805` succeeded; Chromium startup smoke test `51851886837` succeeded. Two-user E2E rerun `51851886856` subsequently completed successfully (GREEN).
- The repeat-invitation app bug was independently reproduced by the earlier failing E2E run `51850836265` and fixed in `bc2c1aa2b14129a06962e2bc65f21fbd3b1920f2`: matching the existing local pair surrogate is sufficient; a new invitation's hash must not be required to match a previously redeemed invitation hash.


## 2026-12-26 — post-fix E2E GREEN confirmation

- Two-user E2E run `51851886856` completed with conclusion `success` on fix commit `12d20eb5dc71d6d4da1fde05090df0b3f26428bd`.
- The job log confirms the regression assertion did not fail and the full scenario reached `ALL TWO-USER VOICELINK INVITATION, DELETION, RE-INVITATION, REPEAT-INVITATION AND CALL E2E CHECKS PASSED.` This is the GREEN counterpart to RED run `51851744481`.
- The run explicitly passed fresh re-invitation after both deletions, repeat invitation without duplicates, persistence of exactly one restored contact per user after reload, bidirectional encrypted chat, connected RTCPeerConnections, bidirectional audio RTP, and hangup closing both connections.
- IndexedDB v6-to-v7 upgrade/isolation browser test also passed in this run. Two temporary anonymous Auth users were deleted during cleanup.
- Artifact `17873903849` contains the Playwright screenshots and diagnostics for this successful run.
- This is desktop Chromium running mobile emulation (360×800 viewport, touch enabled, device scale factor 2), not a physical Android-device test.

## 2026-12-26 — invitation response name profile-save checkbox

- Reproduced the defect in the production flow: the checkbox #save-response-display-name was enabled and auto-checked when a response name was entered, but saveImportedPairwiseContact() never read its checked state and never updated #profile-display-name / vl.profileDisplayName.v1. The responder name was already sent to the peer in the encrypted PAIRWISE_CONTACT_LINKED body.
- Added regression test checked invitation-name option persists the response name into the local profile in tests/app-dom-contract.test.mjs.
- RED: run 51853132173 on pre-fix commit f4f47d2194f5dcae7463bdbb4bed7800f35939ae failed at the new assertion: “the opt-in checkbox must gate profile persistence”. This confirms the regression test detects the original defect.
- Fix: commit 4aec64c9c66fbba530c97f21d9a578fc0f7f097e now persists the entered response name through the existing persistProfileDisplayName() only when the checkbox is checked, after local contact persistence succeeds. It does not alter the encrypted peer-link message.
- Existing-profile behavior: because the response-name section is hidden when the profile already has a name, redemption now uses getProfileDisplayName() when the response field is empty. This ensures a previously saved profile name is still sent to the peer. The two-user E2E helper was updated to exercise this path.
- GREEN: contact-import workflow run 51853396722 on commit 8e217d9c7882b3a172bca8f48a248142bbfb73b8 passed all 221 Node tests, JavaScript syntax checks, Chromium contact-import UI scenarios, IndexedDB/Outbox browser checks.
- GREEN: two-user E2E run 51853348610 on app commit f3be059ceb7edfcb624231a85792135d4d3686bb passed the IndexedDB isolation test and the full two-user invitation/deletion/re-invitation/chat/WebRTC/audio/hangup scenario. Artifact 17874728640 contains screenshots and diagnostics. Chromium mobile emulation only (360×800, touch, scale factor 2), not a physical Android test.
- Pages deployment for the app change succeeded in run 51853332566. The subsequent test-only commits do not trigger another Pages deployment.
- Follow-up: the integration test also checks that an unchecked option leaves the existing profile name untouched while still sending the entered response name to the peer.

- Final unchecked-checkbox regression GREEN: contact-import run 51853576669 completed successfully after the follow-up assertion was added. Full repository suite: 221 passed, 0 failed; app syntax check and Chromium contact-import browser scenarios also passed. The test verifies the unchecked option preserves the old profile name and still includes the newly entered response name in the encrypted peer-link payload.
