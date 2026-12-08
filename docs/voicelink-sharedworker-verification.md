# VoiceLink — SharedWorker verification log

Last updated: 2026-12-08

## Verified on the current main branch

### Commit `9b7f4502980e592091ddee455da23c03c8c69c0c`

- [Chromium startup smoke test](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/48157238299) — **passed**.
  - Real VoiceLink page booted in headless Chromium.
  - The page constructed the actual `SharedWorker`.
  - Worker completed the `CONNECT` handshake and returned `CONNECTED`.
  - Test then sent `STATUS` over the same `MessagePort` and received the Worker's response.
  - Asserted exactly one connected tab, Auth identity present, Supabase client initialized.
  - No uncaught or delayed page errors.
- [Browser module syntax + regression suite](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/48157238385) — **passed**.
  - 22 Node test suites, 152 tests total, 152 passed, 0 failed.
  - Includes ACK authorization, sender-sequence/cursor gating, processor disconnect/timeout, quarantine replay, recovery retry, chat persistence, key/grant validation, crypto and repository tests.
  - Legacy ntfy transport absence check passed.
- [GitHub Pages deployment](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/48157238291) — **passed**.

### Earlier baseline

- Commit `074fd97f5f086efbb3c11cf7e2fbc7d3163f60fb` added the initial Worker handshake assertion.
- [Initial Chromium run](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/48154323551) passed with app startup, Worker construction and `CONNECTED`.
- The ACK/cursor domain tests and recovery retry tests were already in the syntax workflow and passed in the latest 152-test run.

## What these checks do not prove

The Chromium smoke test deliberately:
- mocks anonymous Auth signup (no production anonymous user is created);
- aborts the Supabase Realtime WebSocket;
- blocks Service Workers.

Therefore it proves page startup, the real SharedWorker handshake, and a real page-to-Worker/Worker-to-page `MessagePort` round trip. It does **not** prove live Supabase Auth, Realtime delivery, durable Inbox row recovery against Supabase, end-to-end message decryption/persistence, two-tab processor failover under an actual delayed ACK, WebRTC, push notifications, or Android Firefox/Chrome behavior.

## Next verification target

Build a controlled browser integration test around the real SharedWorker runtime with deterministic Supabase REST/Realtime responses and real IndexedDB. Exercise an Inbox record through decrypt/validation, page ACK, sender-sequence advancement and durable recipient cursor commit; then inject processor disconnect/timeout and verify that neither cursor advances until a replacement processor ACKs. Keep this isolated from production Supabase data and avoid creating real users.

## Result policy

Record each new test, exact workflow run, commit, outcome, and limitations here. Do not mark a layer verified merely because its lower-level unit tests or startup smoke test pass.
