# VoiceLink key diagnostics restoration — 2026-12-21

## Scope

Added a safe SHA-256 key inventory and restored key fingerprints to the Pairwise v2 Inbox decrypt failure path. Existing application and SharedWorker diagnostics remain the transport for these records; no secret material is emitted.

## Implementation

- Added `js/key-diagnostics.mjs`.
  - Computes a full 64-hex-character SHA-256 fingerprint using a domain-separated diagnostic input.
  - Supports a public purpose/direction context so the same secret used for different derived-key directions can be compared separately.
  - Inventories keys from Pairwise contacts, legacy contacts (shared/invitation/pending/previous/historical slots), and issued invitations.
  - Reports `present`, `missing`, `invalid_format`, or `fingerprint_error`.
  - Does not return or log secret values.
- `js/app.js`: during initialization, after Pairwise migration and issued-secret restoration, reads all three existing local stores and writes a per-slot inventory to the existing app diagnostic log, including SHA-256 fingerprints and missing/invalid status.
- `js/pairwise-inbox-client-v2.mjs`: on a decrypt failure, includes:
  - shared-secret SHA-256 fingerprint;
  - direction-scoped Pairwise v2 key fingerprint;
  - direction, canonical role, recipient sequence, sender sequence, message ID, and existing envelope/error metadata.
- Updated the decrypt diagnostic test to assert both fingerprints are present and no secret/ciphertext is exposed.
- Added `tests/key-diagnostics.test.mjs` for deterministic fingerprints, purpose separation, store coverage, missing/invalid status, and secret redaction.

## Cache versions

- `index.html`: `bootstrap.js?v=51`
- `js/bootstrap.js`: `app.js?v=395`
- `js/app.js`: SharedWorker runtime `v=73`
- `js/sharedworker-inbox-runtime.js`: Pairwise Inbox client `v=9`
- New key diagnostic module: `key-diagnostics.mjs?v=1`

## Verification status

Source changes and tests have been committed to the default branch. CI and Pages deployment still need to complete; real-device key inventory and fingerprint comparison have not yet been verified. Do not clear IndexedDB, delete contacts, or recreate invitations for this test.

## Follow-up CI correction

The first syntax/regression workflow attempt exposed one stale test assertion expecting SharedWorker runtime cache version 72. The runtime was correctly bumped to 73; the assertion in `tests/pairwise-sharedworker-inbox-v2.test.mjs` has now been updated to 73. A new workflow run for the final assertion update is being checked. Earlier intermediate workflow runs were cancelled/failed while sequential commits were still landing and are not treated as final verification.
