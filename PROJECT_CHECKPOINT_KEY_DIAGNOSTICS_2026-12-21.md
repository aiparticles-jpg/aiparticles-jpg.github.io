# VoiceLink key diagnostics restoration — 2026-12-21

## Scope

Added a safe SHA-256 key inventory and restored key fingerprints to the Pairwise v2 Inbox decrypt failure path. Existing application and SharedWorker diagnostics remain the transport for these records; no secret material is emitted.

## Implementation

- Added `js/key-diagnostics.mjs`.
  - Computes a full 64-hex-character SHA-256 fingerprint using a domain-separated diagnostic input.
  - Supports a public purpose/direction context so the same secret used for different derived-key directions can be compared separately.
  - Inventories keys from Pairwise contacts, legacy contacts (shared/invitation/pending/previous/historical slots), issued invitations, and obsolete legacy localStorage identity/peer records captured immediately before their existing cleanup.
  - Reports `present`, `missing`, `invalid_format`, or `fingerprint_error`.
  - Does not return or log secret values.
- `js/app.js`: during initialization, after Pairwise migration and issued-secret restoration, reads all three existing local stores and writes a per-slot inventory to the existing app diagnostic log, including SHA-256 fingerprints and missing/invalid status.
- `js/pairwise-inbox-client-v2.mjs`: on a decrypt failure, includes:
  - shared-secret SHA-256 fingerprint;
  - SHA-256 fingerprint of the actual HKDF-derived Pairwise v2 AES key bytes for the message direction;
  - direction, canonical role, recipient sequence, sender sequence, message ID, and existing envelope/error metadata.
- Updated the decrypt diagnostic test to assert both fingerprints are present and no secret/ciphertext is exposed.
- Added `tests/key-diagnostics.test.mjs` for deterministic fingerprints, purpose separation, store coverage, missing/invalid status, and secret redaction.

## Cache versions

- `index.html`: `bootstrap.js?v=53`
- `js/bootstrap.js`: `app.js?v=397`
- `js/app.js`: SharedWorker runtime `v=75`
- `js/sharedworker-inbox-runtime.js`: Pairwise Inbox client `v=10`
- New key diagnostic module: `key-diagnostics.mjs?v=2`

## Verification status

Source changes and tests have been committed to the default branch. CI and Pages deployment still need to complete; real-device key inventory and fingerprint comparison have not yet been verified. Do not clear IndexedDB, delete contacts, or recreate invitations for this test.

## Follow-up CI correction

The first syntax/regression workflow attempt exposed one stale test assertion expecting SharedWorker runtime cache version 72. The runtime was correctly bumped to 73; the assertion in `tests/pairwise-sharedworker-inbox-v2.test.mjs` has now been updated to 73. A new workflow run for the final assertion update is being checked. Earlier intermediate workflow runs were cancelled/failed while sequential commits were still landing and are not treated as final verification.

- Added a test for the actual HKDF-derived directional AES key fingerprint and legacy localStorage key extraction.

## Latest workflow state

- The final cache-assertion update is in commit `8ca2d4e251a149dce03f4d5bbd3e9303d0e49adf`.
- The Pairwise contact import regression run 104 (`50758840079`) is still in progress; Chromium dependency installation is the active step, and the full repository test suite has not yet completed.
- Browser module syntax run 1788 (`50758840043`) is queued.
- Pages recovery deploy run 2110 (`50758840464`) is pending; deployment is not yet confirmed.
- Earlier failures were stale cache-version assertions in tests. They have been updated to the final cache chain listed above; final CI confirmation remains pending.

## Inbox gap algorithm review — 2026-12-21

Reviewed the live source in `js/pairwise-sharedworker-inbox-v2.mjs`, `js/pairwise-inbox-client-v2.mjs`, and `js/sharedworker-inbox-runtime.js`.

- Recipient sequence: processor requires every returned row to equal cursor + 1. A recipient gap throws before cursor advancement. SharedWorker schedules retry after 5 seconds; cursor remains at the last committed row.
- Sender sequence: current processor quarantines a row when sender_seq > previous + 1, then advances the global recipient cursor but leaves the per-contact sender cursor unchanged. This can cause subsequent rows from that contact to be quarantined repeatedly and is not a complete gap-recovery algorithm. Must be corrected before claiming robust gap recovery.
- AES-GCM decrypt failure occurs inside `fetchPairwiseInboxV2` before the processor receives the page. The page fetch rejects, so none of that fetched page is committed and the recipient cursor remains unchanged; SharedWorker retry scheduler retries.
- The current implementation checks consecutive recipient_seq values within returned rows but does not compare against an authoritative server high-water mark. A short page is treated as drained. This does not independently prove that the database has no later rows omitted by an incomplete/incorrect RPC response.
- Existing unit coverage tests cursor reset and replay, but does not include explicit recipient-gap and sender-gap recovery scenarios.

## Follow-up CI

The latest commit `907a7ac86186f83deee490d731d8e3c44e12029c` fixes the stale bootstrap assertion to v53. Runs 105 (full regression), 1789 (syntax), and 2112 (Pages deployment) were observed queued/in progress; final results were not yet available at checkpoint update.

## Production database sequence audit — 2026-12-21

Read-only aggregate SQL against `private.pairwise_inbox_messages` and `private.pairwise_recipient_counters`:

- Recipient domain A: 108 rows, recipient_seq 1..108, 108 distinct, 0 internal gaps.
- Recipient domain B: 3 rows, recipient_seq 1..3, 3 distinct, 0 internal gaps.
- Sender stream A: 108 rows, sender_seq 153..260, 108 distinct, 0 internal gaps.
- Sender stream B: 3 rows, sender_seq 144..146, 3 distinct, 0 internal gaps.
- Both recipient counter rows exactly match the maximum stored recipient_seq (108 and 3).

This confirms there are no internal sequence gaps in the rows currently stored in production at audit time. It does not prove a client has fetched/decrypted/persisted every row, nor does it rule out rows omitted by an RPC response. The current RPC orders by recipient_seq ascending and limits to 500, but it does not return a separate high-water mark.
