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

## Supabase production read-only audit (2026-12-09)

Project status: `ACTIVE_HEALTHY`, PostgreSQL `17.12`.

### Confirmed database controls

- RLS is enabled on the inspected application tables: `public.messages`, `public.invitations`, `public.links`, `public.recipient_counters`, and `public.diagnostic_sessions`.
- `public.messages` has only an authenticated SELECT policy scoped to `recipient_id = (select auth.uid())`. Direct table grants observed: authenticated SELECT only; no authenticated INSERT/UPDATE/DELETE.
- `public.invitations` has RLS and no direct policies; observed table grants are postgres/service_role only.
- `diagnostic_sessions` INSERT and SELECT policies are scoped to the current `auth.uid()`.
- `submit_message` and `create_invitation` EXECUTE grants observed for `authenticated` and `postgres`; no `anon` or `PUBLIC` EXECUTE grant was returned. Do not grant anon.
- Both RPCs are SECURITY DEFINER owned by postgres, with fixed `search_path = pg_catalog, public, extensions`. Their definitions explicitly require `auth.uid()`; `submit_message` also validates exactly one route, prevents self-messaging, verifies the contact link for direct messages, and atomically increments the recipient counter with message insertion.
- `messages_recipient_seq_uidx(recipient_id, recipient_seq)` and recipient-leading read indexes exist.

### Advisor findings — do not change blindly

- Anonymous Access Policies warning includes `public.messages` and `diagnostic_sessions`. These policies target the `authenticated` Postgres role, which also includes Supabase anonymous Auth users; the warning alone does not establish an unintended public/anon table grant. The messages policy is recipient-UUID scoped.
- SECURITY DEFINER RPC warnings for `submit_message` and `create_invitation` are expected to require review, not automatic removal: both are deliberate authenticated RPC entry points with explicit identity and input checks. Replacing them with SECURITY INVOKER or revoking authenticated execution would break the current protocol.
- `public.invitations`, `links`, and `recipient_counters` have RLS enabled with no direct policies; table grants are not given to authenticated/anon in the inspected grant output, and access is mediated by the RPCs.
- Performance notices: missing indexes on `invitations.owner_id`, `links.user_b`, and `messages.sender_id`; assess actual delete/lookup workload before adding indexes.
- Leaked-password protection is disabled; relevant only if password-based Auth is introduced (VoiceLink currently uses anonymous Auth).
- A separate `realtime.messages` SELECT policy named `vl_realtime_test_read` remains, scoped to one fixed test topic and anonymous JWTs. It is not used by the production inbox topic policy. Treat as a leftover test policy and review/remove only after confirming no active diagnostic depends on it.
- Supabase migration listing returned empty. The live schema is present, so migration history is not currently represented by that listing; do not assume the live schema is reproducible from tracked migrations without a separate schema-diff/export review.

All queries in this audit were read-only. No database policies, grants, functions, or indexes were changed.

## ACK-gated Inbox and real app two-tab failover — 2026-12-09

### Bugs found and corrected

The end-to-end test exposed several issues that the earlier unit tests did not catch:

1. **Worker-side success was incorrectly treated as page ACK.** The coordinator skipped `requestPageProcessing()` when the Worker returned `true`. It now waits for the active page processor for every accepted non-quarantine event, whether domain work ran in the Worker or in the page.
2. **Chat sender sequence advanced before page ACK.** The chat handler previously advanced it immediately after local persistence. Sequence inspection is now pure; the coordinator commits sender sequence only after page ACK.
3. **The page could advance the same sender sequence independently.** The page now defers to the SharedWorker whenever it receives a Worker-authenticated resolution. A tested helper preserves the legacy page-owned path when no Worker resolution exists.
4. **Historical key recovery also mutated sequence state before ACK.** Its next/gap/out-of-order sequence decision is now committed by the coordinator after page ACK, preserving deferred out-of-order handling.
5. **The page's second chat handoff could repeat Worker-side effects.** The Worker now deduplicates an already persisted chat event in its in-memory seen-event set.
6. **A sequence inspection was referenced before initialization.** The integration test caught the temporal-dead-zone error; declaration and inspection ordering were corrected. Initial `contact_accept` sequence inspection is also handled even when the contact did not exist before acceptance.

### Latest successful CI

- [Chromium startup + Worker handshake + real app two-tab failover](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/48176843315) — **passed**.
  - The actual VoiceLink app starts in Chromium without uncaught page errors.
  - The app creates the real SharedWorker and completes `CONNECTED` and `STATUS` round trips.
  - A separate Worker integration scenario uses real IndexedDB and an AES-GCM encrypted delivery receipt. Sender sequence and recipient cursor both remain `0` while the first page has not ACKed; after that processor disconnects, the replacement processor ACKs and both become `1`. The page's second chat handoff is deduplicated; Worker reports exactly one completed record.
  - A second scenario runs the **actual app page handler** in two tabs. Tab A delays its ACK using the bounded test-only URL hook; tab B joins as a non-processor; tab A closes and sends its normal `pagehide/DISCONNECT`; tab B becomes processor, handles the real page handoff and ACKs. The durable sender sequence and recipient cursor commit only after tab B's ACK.
  - The only accepted Worker error in the app failover scenario is the expected interrupted-processor message indicating that tab A disconnected before ACK.
- [Syntax, regression and domain tests](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/48176843264) — **passed**: 23 suites, **158 tests passed, 0 failed**. Includes the new page-vs-Worker sender-sequence ownership regression test.
- [GitHub Pages build and deployment](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/48176843288) — **passed**.

### Test isolation and remaining boundaries

- No production anonymous Auth users or production Inbox rows are created by these tests. Auth signup is mocked; the Worker uses a test-only Supabase client and deterministic PostgREST fixture backed by the test page's IndexedDB.
- The test exercises the actual SharedWorker runtime and actual VoiceLink page-side Inbox handler, but it does **not** exercise the live Supabase Auth service, production Postgres/PostgREST, or live Supabase Realtime delivery.
- The two-tab test covers the app's normal `pagehide/DISCONNECT` close path. A hard browser/process crash without `pagehide` is not covered by this test.
- WebRTC calls, push delivery, and Android Firefox/Chrome device behavior remain separate runtime checks.

### Current conclusion

The SharedWorker durable-recovery → decrypt/validate → Worker domain persistence → page handoff → page ACK → sender-sequence commit → recipient-cursor commit path is now covered end-to-end in Chromium, including the actual app's two-tab failover path. The automated code and browser checks are green. This is strong evidence that the tested protocol path works; it is not a claim that live Supabase services, mobile browsers, WebRTC, or push delivery have been validated by CI.

## Live Supabase runtime observation — 2026-12-09

Read-only production checks against project `lcmccpecmtnqknthtijl`:

- Project status is `ACTIVE_HEALTHY`; PostgreSQL is `17.12`.
- The live schema contains the expected durable Inbox tables and RLS is enabled on the inspected application tables.
- Direct grants remain constrained for `public.messages`: authenticated SELECT only. The invitation, links, and recipient counter tables have no direct authenticated/anon table grants. `submit_message` and `create_invitation` are executable by `authenticated` and `postgres`; no anon/PUBLIC EXECUTE grant was found.
- A read-only simulation of the current Realtime topic policy with a valid anonymous Auth claim (`role=authenticated`, matching `sub`) and matching `inbox:<sub>` topic evaluates to true. The `realtime.messages` table also has the expected SELECT privilege for authenticated.
- Production diagnostics captured on 2026-12-08 show both tested device identities reaching `Realtime status=SUBSCRIBED`. The actual SharedWorker processed a text event and a delivery receipt; durable recovery reported cursor 178/97 before the events, then the corresponding cursors advanced to 179/98. PostgREST Inbox reads and `submit_message` RPC calls returned HTTP 200.
- Separately, Realtime logs contain 919 `Unauthorized` read attempts for one inbox topic between 2026-12-08 07:48Z and 22:32Z, plus 24 `JwtSignatureError` events for a test-looking subject UUID. At 22:32:55Z Auth successfully refreshed the affected user's token (HTTP 200); Realtime continued to log authorization denials shortly afterward. The error log entries expose an expiry claim but do not include role/sub claims.
- This is not yet a confirmed RLS predicate defect: the policy simulation passes, and diagnostics show successful Realtime subscriptions and actual event processing at an earlier time. The repeated denials may be a separate/stale connection or an auth-token propagation/re-authorization problem after refresh. Do not weaken the topic policy or grant broader access as a workaround.

### Next verification

Instrument/trace the Worker `SESSION_UPDATE` path and correlate each Realtime subscribe/reauthorization with the exact token generation (never log the token itself). Then verify whether the failing connection is the current SharedWorker or a stale/parallel client. No production schema or policy changes were made during this audit.

## Realtime Auth handoff investigation — 2026-12-09

### Live findings

- The production realtime.messages policy is realtime_read_own_inbox_topic, restricted to role authenticated and exact topic inbox: plus auth.uid(). A read-only SQL check confirmed that the policy predicate matches the intended own-inbox topic. No policy or grant was changed.
- Supabase Realtime logs showed repeated Unauthorized joins for the two active anonymous Auth UUIDs during 2026-12-08 22:20–22:42 UTC, plus four JwtSignatureError events during 22:25–22:30 UTC.
- Auth audit logs showed successful token refresh activity for the Chrome identity at 22:32:55 UTC. Unauthorized Realtime join attempts continued afterward. This proves the earlier diagnosis cannot be closed merely by observing that Auth refreshed; it does not by itself prove whether the updated JWT reached the active Realtime channel.
- The current page code forwarded Auth refreshes through SESSION_UPDATE; the Worker called realtime.setAuth(token), but it did not acknowledge receipt/application. This made a dropped update indistinguishable from a server-side authorization rejection.
- Supabase's current Realtime docs describe setAuth() and the accessToken callback as the supported token source; the callback is consulted on connection and heartbeat, and setAuth() updates existing joined channels. See https://supabase.com/docs/reference/javascript/setauth and https://supabase.com/docs/guides/realtime/protocol.

### Hardening added

- The Worker now provides realtime.accessToken as a callback over its current in-memory page-owned token, so reconnects and heartbeats consult the latest token.
- CONNECT and SESSION_UPDATE call client.realtime.setAuth() without passing a second manually cached token.
- Every SESSION_UPDATE now returns a non-secret SESSION_UPDATE_RESULT to its originating page, reporting whether the Worker accepted the update and completed the SDK call. The page records this acknowledgement in diagnostics.
- Sign-out clears the Worker token and calls setAuth() to propagate the cleared state.
- The SharedWorker URL version was incremented to v=53 so existing pages do not silently reuse the previous worker script.
- The integration harness now performs an authenticated SESSION_UPDATE and requires a successful acknowledgement. The mock fails if the Realtime access-token callback is absent or returns no token.

### Verification boundary

The browser integration test verifies Worker-side token callback use and the page-to-Worker SESSION_UPDATE acknowledgement with a test token. It does not prove that a production user's JWT is accepted by the live Realtime service. A real-device session must produce [SharedWorker Auth] обновление JWT принято after token refresh; if the message appears but Realtime still rejects the channel, the remaining fault is on the live JWT/Realtime authorization path rather than a dropped Worker handoff.


## Initial Auth event race — 2026-12-09

- Production diagnostics from paired Chrome Android 10 (Auth UUID `31ebe68c-faa7-4c2e-8363-5003c1556b97`) and Firefox Android 15 (`67a312fc-d135-40f6-9b6c-b958c373e86b`) confirm a real bidirectional encrypted chat exchange.
- Chrome sent text `sender_seq=119`; Firefox received it from durable recovery at `recipient_seq=183`; then sent its reply `sender_seq=102`; Chrome received that reply over Realtime at `recipient_seq=102`.
- Both sides processed delivery receipts: Firefox received Chrome's receipt (`recipient_seq=184`, sender sequence 120); Chrome received Firefox's receipt (`recipient_seq=101`, sender sequence 101). Both sides recorded local history updates. Both outgoing messages used the same `invitation_id` key fingerprint `71bd3e1df5a0e53d`.
- The same fresh Chrome diagnostic showed the initial Auth callback could arrive before the asynchronous Worker CONNECT handshake completed, producing a misleading `PORT_NOT_CONNECTED` result even though CONNECT subsequently succeeded.
- Fixed by queuing valid early SESSION_UPDATE tokens per connecting port and applying them before CONNECTED is sent. Disconnected ports discard queued tokens. The Worker cache version is now v=54.
- Integration harness now sends SESSION_UPDATE immediately after CONNECT to reproduce the race and requires a successful queued acknowledgement; it also retains the post-connect refresh test.
- Production Supabase RLS policies, grants, and database schema were not changed.


## Long-lived Auth, Realtime reconnect, and browser restart checks — 2026-12-09

- Extended the SharedWorker integration mock with a controlled Realtime disconnect/re-subscribe cycle. The reconnect callback resolves the SDK `realtime.accessToken` callback after a successful page-side `SESSION_UPDATE`; the test asserts it receives the refreshed token, not the original CONNECT token.
- The test asserts both `CHANNEL_ERROR` and subsequent `SUBSCRIBED` status notifications are observed by the Worker.
- The Inbox integration now runs in a persistent Chromium profile. After a complete Inbox event is ACKed and both sender sequence and recipient cursor are committed, the test closes the entire browser context and launches a new context using the same profile directory.
- On browser restart, IndexedDB retains cursor `1`, sender sequence `1`, and delivery status `delivered`. The new SharedWorker reconnects and runs durable recovery; the already-committed row is not handed to the page or processed again.
- These are deterministic browser/SDK-mock lifecycle tests. They validate token callback selection, status handling, local persistence and no-replay behavior, but do not simulate Supabase's actual websocket transport or a live JWT refresh grant. Live production two-device exchange was independently confirmed in the preceding section.


## CI isolation for production Supabase Realtime — 2026-12-09

- The Chromium startup test uses a deliberately unsigned CI-only JWT. A Playwright HTTP route alone did not block the WebSocket opened inside SharedWorker; Supabase logs showed `JwtSignatureError` for synthetic CI identity `11111111-1111-4111-8111-111111111111`.
- The startup test now generates a copy of the actual SharedWorker runtime with the SDK import replaced by the deterministic local SDK mock, and intercepts its Inbox REST read with an empty response. The app still constructs the real SharedWorker and completes its CONNECT/STATUS handshake, but the fake JWT cannot reach production Realtime or PostgREST.
- The app failover and Inbox lifecycle tests also use local SDK/REST mocks. Playwright WebSocket routing remains as an additional guard. Production Auth, RLS, policies and grants are untouched.

## Multi-tab application startup and active Inbox processor — 2026-12-20

### Implemented in PR #179

- Normal app startup now permits multiple tabs when both SharedWorker and Web Locks are available. Browsers without SharedWorker keep the previous global single-tab lock fallback.
- The Inbox SharedWorker tracks each connected tab's visibility/focus. It assigns page ACK processing to the most recently focused visible tab; if focus is unavailable it prefers a visible tab, and if all tabs are hidden it preserves the current processor.
- Processor handoff is deferred while an Inbox page ACK is pending. The exact port that received the record remains the only port authorized to ACK it; the durable cursor is not advanced by another tab's stale ACK.
- Incoming and outgoing calls acquire a Web Lock keyed by the peer UUID. One tab owns a given peer call, while calls to different peers can proceed independently. The lock is released on reject, dismiss, no-answer, connect failure, or hangup.
- Cache versions were incremented for index.html, bootstrap.js, app.js, and the Inbox SharedWorker runtime.

### Verification status

- Chromium browser startup smoke run #365 passed the actual app's two-tab SharedWorker Inbox ACK/failover checks on the functional code revision before the final cache-version/test-only commits. The checks covered browser startup, real SharedWorker ACK/failover, and the app page's two-tab failover path.
- The syntax workflow run #1382 initially failed only because an existing source-contract test still expected the old app.js?v=382 and bootstrap.js?v=38 cache versions. Those assertions were updated to 383 and 39, and active-tab routing assertions were moved into that existing CI test file. A fresh syntax run against the final head is still required.
- Auth session persistence remains page-owned. Each tab continues to refresh the existing Supabase session and sends only its current access token to the SharedWorker. Refresh-token ownership has not yet moved into the Worker.
- No production Supabase schema, RLS policy, contact, key, conversation, outbox, quarantine, or cursor record was changed.

### Remaining device gate

On Firefox Android, verify two ordinary app tabs open without the “VoiceLink уже открыт” screen; Inbox events are processed by the focused tab; switching focus transfers processor ownership only after any in-flight ACK; two different contacts can call concurrently; and the same contact cannot be active in both tabs. Also verify incoming call presentation and acceptance after switching tabs. Do not call this fully complete until that real-device gate passes.
