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
The new reverse-invitation/navigation scenario and existing-pair/no-duplicate assertions have been added to `backend/scripts/test-two-user-browser-call.mjs`. The most recent scenario edits are committed, but **the latest Playwright run for this exact revision has not yet been verified**. Do not describe the full E2E as passing until the workflow completes successfully and its logs and screenshots have been inspected.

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
