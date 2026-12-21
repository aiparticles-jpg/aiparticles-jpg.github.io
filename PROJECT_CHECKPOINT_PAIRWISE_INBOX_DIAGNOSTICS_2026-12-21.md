# VoiceLink pairwise Inbox decrypt diagnostics — 2026-12-21

## Change

Added row-specific diagnostics around AES-GCM decryption in `js/pairwise-inbox-client-v2.mjs`.

When a row cannot be decrypted, the client now throws `PairwiseInboxDecryptError` with:
- `recipient_seq`
- `sender_seq`
- `message_id`
- sender contact surrogate
- envelope version and ciphertext data length
- local canonical role
- underlying error name and a bounded/sanitized error message

The diagnostic intentionally excludes the shared secret, ciphertext bytes, and decrypted message content. It is surfaced through the existing SharedWorker recovery error path and retry scheduler, so it is included in the existing app diagnostics log. No cursor or sender sequence is advanced on this failure.

## Cache chain

- `index.html`: `bootstrap.js?v=50`
- `js/bootstrap.js`: `app.js?v=394` in both startup paths
- `js/app.js`: `sharedworker-inbox-runtime.js?v=72`
- `js/sharedworker-inbox-runtime.js`: `pairwise-inbox-client-v2.mjs?v=8`

## Regression coverage

- Added a client test that feeds an invalid AES-GCM envelope and asserts that the exact recipient sequence, sender sequence, message ID, sender surrogate, and `OperationError` are exposed.
- The test asserts that no ciphertext or shared-secret material is included.
- Updated cache-chain assertions in the existing SharedWorker and Inbox cursor tests.

## Verification

GitHub Actions runs triggered by the latest source updates:
- Browser module syntax check: run 1759 — pending at checkpoint time.
- Pairwise contact import regression workflow: run 80 — pending at checkpoint time; includes the complete repository Node test suite.
- GitHub Pages deployment: run 2073 — pending at checkpoint time.

No real-device post-deployment diagnostic has been captured yet. After deployment, reopen VoiceLink on both Android devices and run Inbox recovery; export/copy the diagnostics from the device showing the failure. The new error should identify the exact row that fails decryption. Do not clear IndexedDB, delete contacts, or re-invite as part of this diagnostic step.
