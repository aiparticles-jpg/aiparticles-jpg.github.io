# VoiceLink — active app pairwise protocol migration

**Branch:** main  
**Baseline:** main at 29b2bc94a0d699ed6b0f6fe1321692314f875583  
**Status (2026-12-22):** the active pairwise v2 app and Supabase schema are deployed. The live `20261221224616_pairwise_random_64bit_contact_surrogates_v1` migration replaces invitation-derived contact aliases with two independent random 64-bit directional aliases (16 lowercase hex characters), removes `private.pairwise_contacts.created_at`, and resets all existing server-side pair rows. IndexedDB schema v11 clears old local contact, conversation, call-history, outbox, sequence, and pending-Inbox data while retaining issued invitation secrets. All active client, SharedWorker, Edge Function, Render, and Service Worker validators use the 16-hex alias format. The live SQL integration test, complete 307-test repository suite, browser UI scenarios, syntax workflow, GitHub Pages deployment, and two-browser push-receipt E2E have passed. The E2E verifies invitation redemption, first-message reverse push bootstrap, bidirectional push delivery, local-delete suppression, and stable alias restoration. Exactly three Edge Functions remain in the active flow: `create-pairwise-invitation`, `redeem-pairwise-invitation`, and `submit-pairwise-message`. Push permissions are exchanged without a device registry or permanent server-side permission store. E2EE message content remains client-encrypted/client-decrypted; trusted Edge Functions and Render decrypt only the separate push-routing ciphertext.

## 1. Current implementation and verification boundary

- **Invitations/contacts:** the visible app creates and redeems strict pairwise v2 invitation packages. UUID-bearing legacy invitation packages are rejected. Pairwise contacts use the opaque local UI key `pairwise:<contact_surrogate>`; no peer UUID is fabricated.
- **Messaging:** outgoing pairwise text and delivery events use the encrypted v2 envelope and durable Supabase Inbox through the SharedWorker. Incoming rows are processed in sequence, persisted locally, and reflected in every open tab.
- **Calls:** incoming/outgoing pairwise call offers, answers, ICE candidates, reject/cancel/hangup, per-contact tab locking, and local call history are connected to the active UI. Call signaling is carried as encrypted pairwise Inbox messages.
- **Push:** the active app sends best-effort `/v2/push` events using directional encrypted permissions. Push does not replace durable Inbox signaling and does not roll back a sent message/call on failure.
- **Service Worker receipt:** the normal `push` handler journals `push_received`, stores the payload, and sends `VL_PUSH_RECEIVED`; the page separately journals `push_event_received`. The redundant special receiver mode has been removed.
- **Cross-tab behavior:** SharedWorker owns Inbox processing; tabs receive contact activity updates. A same-contact Web Lock prevents multiple tabs from owning the same call, while different contacts may be open in separate tabs.
- **Verification:** syntax/regression and Chromium SharedWorker/browser smoke workflows pass on the branch. The earlier isolated pairwise invitation/push gate passed in run [50411250325](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50411250325). The latest app-level `/v2/push` sender wiring is covered by source tests, but a real two-device test of the migrated active chat/call/push path is still outstanding.
- **Cutover boundary:** the pairwise SQL migration remains branch-only. Do not apply it to live Supabase or deploy the branch to production without explicit approval. Until the full pairwise end-to-end gate passes, keep production on the existing UUID protocol.

## 2. Historical baseline: UUID coupling before the active-app migration

This inventory describes the baseline at `29b2bc94a0d699ed6b0f6fe1321692314f875583`, not the current branch implementation. It is retained to explain why the migration was required; sections 29–33 document the subsequent active-app cutover work.

- The original push client sent raw recipient subscription IDs to Render `/v1/push`; pairwise push now uses opaque directional permission ciphertext and `/v2/push`.
- The original invitation package carried the peer Supabase Auth UUID and optional OneSignal subscription ID; the active UI now uses the strict pairwise v2 package.
- The original contact store, inbox routing, and call signaling used peer UUIDs; the active pairwise path uses viewer-specific contact surrogates, conversation context, encrypted Inbox messages, and pairwise call state.
- Existing UUID-based modules remain for legacy contacts and the production baseline. They must not be used as a fallback for a pairwise contact or invitation.
- The key security constraint remains: after pairwise cutover, a browser may know its own Supabase Auth UUID but must not receive or persist another user raw UUID, OneSignal subscription ID, pairwise HMAC key, or server-side permission AEAD key.

## 3. Non-negotiable protocol boundaries

1. A browser may know its own Supabase Auth UUID. It must not receive or store another user's raw UUID after cutover.
2. A browser must never receive another user's OneSignal Subscription ID, the pairwise HMAC key, or the Render/Supabase permission AEAD key.
3. Invitation packages contain only version, one-time invitation_id, and optional display name.
4. Push requests use the opaque directional permission and Render /v2/push; no raw recipient subscription ID in browser payloads.
5. The recipient receives only its own viewer-specific sender surrogate in push and inbox events.
6. The conversation context is pair-scoped and shared by both participants; it is suitable for protocol binding, not a substitute for viewer-specific contact IDs.
7. The local-delete filter remains a recipient-side Service Worker gate. Each sender browser stores its opaque directional permission in its own IndexedDB; no server-side copy exists. Local deletion removes the local copy, and re-issuance is possible only through the authenticated issuance flow while the required identity, contact relationship, and device-registration state remain available.
8. Do not remove or mutate the production UUID path until the full pairwise messaging/call E2E passes. No partial deployment to the active app.

## 4. Required server-side protocol work

### 4.1 Pairwise contact mapping

- Extend the pairwise contact RPC response with the minimum non-identifying metadata required by the client: display-name source if available and a deterministic pair-call role bit (derived server-side from the existing canonical pair ordering). Do not return peer UUIDs.
- Add a one-time migration mapping RPC for already-linked contacts. The browser may submit UUIDs it already holds as an ordered UUID array; the response returns one row per input with a 1-based input_index and is_linked status. Linked rows include surrogate/context/role; unlinked rows return null metadata so local history can be archived without aborting the whole batch. Never return the submitted UUID.
- Keep unresolved/legacy contacts intact until their pairwise mapping is confirmed; do not silently discard local history.

### 4.2 Pairwise Inbox v2

- The current public.messages row shape exposes sender_id and recipient_id to the recipient. A new sanitized delivery path is required; changing only JSON payload fields is not enough.
- Add a private v2 inbox table and recipient counter, with server-side RPCs that accept the caller's own Auth identity plus a viewer-specific contact_surrogate. Resolve the real recipient UUID only inside SECURITY DEFINER code.
- Persist encrypted envelope, recipient sequence, and recipient-view sender surrogate. Keep real sender/recipient UUIDs inside the private server boundary only.
- Replace raw Postgres Changes row delivery with a private Supabase Realtime Broadcast (or an equivalently proven sanitized mechanism) whose event contains no peer UUID. The topic may be scoped to the recipient's own UUID because that UUID belongs to the recipient.
- Provide durable cursor fetch/recovery through an RPC that returns sanitized rows only. Preserve transactional recipient sequence semantics and existing ACK/replay guarantees.
- Add explicit no-leak SQL tests: returned JSON, Realtime payload, error strings, and RPC results must not contain peer UUIDs or Subscription IDs.

### 4.3 E2EE envelope v2

- Remove from/to peer UUIDs from browser-visible envelopes.
- Bind the envelope to conversation_context, message type, sender sequence, and protocol version as authenticated context.
- Resolve sender identity from the authenticated server-side context; resolve the recipient from the submitted contact surrogate.
- Preserve AES-GCM integrity, outbox idempotency, recipient sequence ordering, quarantine, historical-key recovery, and key rotation. Do not weaken existing checks to make new IDs fit.
- Define migration behavior for pending outbox entries and unread old inbox records before changing any live client contract.

### 4.4 Call signaling v2

- Change call RPC routing to accept contact surrogate and resolve peer UUID only server-side.
- Replace UUID lexical call arbitration with the server-issued pair role bit so both participants make complementary, deterministic decisions without seeing peer UUIDs.
- Preserve crossed-call arbitration, hello/answer retries, cancel/reject/hangup idempotency, SharedWorker routing, and notification-click recovery.
- Call events in push metadata use the recipient-view sender surrogate. A click opens the correct local contact by surrogate and triggers durable inbox recovery before rendering call state.

## 5. Local storage and SharedWorker migration

- Add an additive IndexedDB schema version (next version after v7) with surrogate-keyed contacts, conversation events, history, outbox, and quarantine records. Keep current stores untouched until the new stores have been populated and validated.
- Use the one-time server mapping RPC to correlate existing UUID-keyed contacts with surrogates via 1-based input indexes.
- Migrate local names, activity timestamps, conversation history, call history, outbox, cursors, and quarantine in one recoverable transaction/batch. Do not migrate a peer UUID into a new browser-visible record.
- Pending old outbox messages must be drained or explicitly quarantined before cutover; unread old inbox rows must be fetched/decrypted and persisted locally before the legacy delivery path is retired.
- Update SharedWorker commands/events and repository keys to use the local contact surrogate. Every tab for the same contact must share one conversation worker; different contacts remain isolated.
- Keep the current multi-tab/failover behavior: one SharedWorker owns durable inbox processing, Realtime subscription, and call transport coordination.

## 6. Client cutover sequence (single release)

1. Build and test server RPCs/tables/broadcast without changing the active client.
2. Implement pairwise local-store v8 and deterministic migration mapping tests.
3. Implement E2EE envelope v2, sequence/outbox migration, and call-role domain tests.
4. Implement pairwise SharedWorker inbox and signaling commands.
5. Switch active invitation create/import and contact list to pairwise packages and surrogate keys.
6. Switch all active push events to opaque permission + /v2/push; remove browser access to push_subscription_id.
7. Switch notification display filtering and click routing to pairwise sender surrogate.
8. Run full two-browser and multi-tab E2E on the branch: invitation, chat both directions, delivery ACK, unread recovery, incoming/outgoing call, crossed call, accept/reject/cancel/hangup, push click, Firefox focus behavior, delete/re-add, and worker failover.
9. Add explicit privacy assertions that no peer UUID or Subscription ID appears in client network payloads, Realtime messages, local stores, logs, or notification data.
10. Only after every gate passes, merge/deploy the complete protocol transition. Keep legacy /v1/push and UUID client path available until the release gate is complete; do not mix a partial active-app migration into production.

## 7. Immediate implementation order on this branch

1. Design and deploy the private pairwise Inbox v2 SQL/RPC/Broadcast contract with tests; this is the server boundary that prevents UUID leakage.
2. Add the server migration-mapping RPC and role bit to pairwise contact results; test both participants receive complementary role values and no peer UUID.
3. Implement IndexedDB v8 surrogate migration and tests before changing app.js.
4. Then proceed to envelope v2 and SharedWorker/call migration.

## 8. Release acceptance criteria

- Two independent real browsers can create/redeem pairwise invitations and exchange messages bidirectionally.
- The receiver's Realtime event, durable fetch result, local store, logs, and notification payload contain the sender surrogate, not the sender UUID.
- Push in every supported event direction uses the encrypted permission and /v2/push; no client sends a raw Subscription ID.
- Notification click opens the right pairwise chat and recovers calls in Firefox and Chromium.
- Existing call arbitration/retry/hangup and multi-tab SharedWorker behavior remain green.
- Local deletion suppresses notifications in both directions; re-add reuses the same surrogate and existing permission.
- Legacy UUID behavior is not removed until the full pairwise release passes.


## 9. Live Supabase schema facts verified read-only on 2026-12-19

Project: lcmccpecmtnqknthtijl. No DDL or data writes were performed during this inspection.

- public.messages currently contains 651 rows and columns sender_id UUID, recipient_id UUID, payload JSONB, created_at, message_id BIGINT identity, recipient_seq BIGINT. RLS has one SELECT policy: authenticated users may read rows where recipient_id = auth.uid(). This row policy does not hide sender_id from the recipient.
- A live AFTER INSERT trigger named messages_broadcast_insert executes public.broadcast_message_to_inbox(). That SECURITY DEFINER trigger function calls realtime.broadcast_changes('inbox:' || NEW.recipient_id, 'INSERT', 'INSERT', 'messages', 'public', NEW, NULL). It broadcasts the complete NEW row, including sender_id and recipient_id. This is the concrete peer-UUID disclosure path to replace for v2.
- The live public.get_pairwise_contacts_v1() currently returns only (contact_surrogate text, conversation_context text). It does not yet return a deterministic call-role bit or display-name metadata.
- Historical snapshot (2026-12-19): private schema contained device_registrations, device_registration_nonces, and push_permissions; this was before the 2026-12-20 local-only push-permission correction. The push_permissions table has since been dropped.
- Live public.recipient_counters has 19 rows. Keep the current UUID counter/table path untouched while v2 is built.
- Supabase migration history currently lists five applied migrations: device registration attestation, its JSONB fix, pairwise surrogate identity, server-issued invitation/redemption, and directional push-permission storage. The original messages schema and live messages_broadcast_insert trigger/function are not represented in that migration history. Capture the real live baseline in source before planning any trigger replacement; do not assume the checked-in initial_direct_signaling.sql is a complete description of the deployed schema.
- Current Supabase docs recommend Broadcast for database-triggered realtime delivery. The database Broadcast path uses realtime.send(payload,event,topic,is_private) or realtime.broadcast_changes; the latter sends NEW/OLD records and is therefore unsuitable when the row contains raw peer UUIDs. For v2, use a private server-only table plus a trigger that calls realtime.send with a hand-built sanitized payload. Keep the durable inbox rows in the private table; Realtime Broadcast is only the low-latency notification, not the source of truth.
- Supabase locked the realtime schema against object modifications in July 2026; existing RLS policies on realtime.messages remain supported. Do not attempt to create custom tables/functions in the realtime schema. Use the supported realtime.send API and RLS topic policies.
- Realtime Broadcast messages are retained for a short window (currently 3 days); the durable cursor RPC remains required for recovery. Realtime Replay GA can supplement reconnect behavior but must not replace the durable recipient_seq inbox.

References checked: [Supabase Broadcast](https://supabase.com/docs/guides/realtime/broadcast), [Subscribing to Database Changes](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes), and [Realtime schema lock-down changelog](https://supabase.com/changelog/realtime-schema-locked-down-against-modification).


## 10. Pairwise Inbox v2 SQL implementation on the branch

- Supabase CLI generated migration: supabase/migrations/20261218234034_pairwise_inbox_v2.sql.
- Added private recipient counters and private durable inbox rows, viewer-specific contact resolution, v2 contact metadata with complementary call-role bit, one-time legacy UUID mapping that returns only input indexes, idempotent submit, sanitized durable fetch/cursor RPCs, and a database trigger that calls realtime.send() with a hand-built record. The trigger never broadcasts the private NEW row.
- Added tests/pairwise-inbox-v2-postgres-test.sql and branch-only workflow .github/workflows/pairwise-inbox-v2-sql-test.yml. PostgreSQL 17 contract workflow run [50412457528](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50412457528) completed successfully: migration syntax, pairwise surrogate asymmetry, shared context, complementary role bits, ordered legacy mapping, idempotency/no sequence gaps, sanitized private Broadcast, durable fetch/cursor, no direct client table grants, and both message directions.
- The existing production-migration workflow was skipped on this feature branch by its explicit main-only guard. No DDL was applied to the live Supabase project. The old public.messages trigger and UUID inbox remain untouched.
- This is the first server-side v2 contract draft, not yet ready for production apply. Before applying, verify live Realtime private-topic authorization with disposable users and review the E2EE v2 envelope/size contract. The next branch task is to test the migration against a real Supabase-compatible staging environment if one is available without adding paid services, then implement the client adapter and IndexedDB v8.

- Live Supabase Realtime primitive verified without schema changes in branch workflow [50413739045](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50413739045): a disposable anonymous user subscribed to its own private inbox topic, received a realtime.send() Broadcast, and was denied subscription to a different user's inbox topic. The payload contained no Auth UUID. The script deleted its temporary auth.users row and Broadcast row; a read-only query confirmed zero remaining PAIRWISE_PRIVATE_BROADCAST_PROBE rows.
- Live Realtime facts: realtime.send(jsonb,text,text,boolean) is SECURITY INVOKER and owned by supabase_realtime_admin; postgres has EXECUTE and INSERT privileges, so the v2 trigger function must remain SECURITY DEFINER and execute as postgres. The existing realtime_read_own_inbox_topic SELECT policy authorizes only realtime.topic() = 'inbox:' || auth.uid(). The Realtime service filters messages by the subscribed topic; direct SQL SELECT from realtime.messages is not equivalent to a channel subscription.

- The branch SQL contract was rerun after adding partial legacy mapping: PostgreSQL 17 workflow [50414107946](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50414107946) passed, including linked and unlinked mapping results; browser module syntax workflow [50414107922](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50414107922) also passed.

## 11. IndexedDB v8 additive migration implementation

- Raised local IndexedDB schema from v7 to v8. Added pairwise-native stores for conversation events, call history, outgoing queue, per-contact sequence state, inbox quarantine, pending call-cancel controls, and global pairwise metadata/inbox cursor. The legacy UUID-keyed stores are retained; the schema upgrade does not delete or rewrite them.
- Added `migrateLegacyDataToPairwise()`: it accepts only an authenticated server mapping result, copies linked contact data and conversation/call history to surrogate-keyed stores, strips UUID fields from copied records, transfers sequence/cursor/quarantine/call-cancel state, and marks old queued envelopes `legacy_requires_reencrypt`. Old encrypted envelopes are never marked sendable under the new protocol.
- Unlinked contacts and their legacy data are left untouched. Migration is idempotent; repeated calls overwrite the same stable keys rather than duplicating events.
- Added `mapLegacyPairwiseContacts()` in the pairwise identity client. It calls `map_legacy_pairwise_contacts_v1` in batches of up to 200; the RPC returns ordered indexes and pairwise metadata only, and the browser locally re-associates each index with the UUID it originally submitted.
- Added `migrateCurrentDeviceLegacyDataToPairwise()` as an explicit orchestrator. It does not run automatically and does not delete legacy stores.
- Browser test workflow [50468218735](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50468218735) passed: v7→v8 schema, linked/unlinked mapping, migration repeat/idempotency, conversation and call history, outbox quarantine-for-re-encryption, per-contact sequences, inbox cursor, quarantine and pending call cancellation, plus preservation of legacy records.
- Syntax/unit workflow [50468316644](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50468316644) passed, including pairwise identity mapping adapter validation.
- This remains a branch-only additive migration. It is not wired into the main VoiceLink UI, not applied to live Supabase, and not deployed to the production Pages app. The UUID-based runtime remains unchanged.

- Kept the production SharedWorker's read-only IndexedDB version in sync at v8 and updated its browser integration fixtures/probes. The first v8 browser test exposed the stale v7 Worker open; after correction, full Chromium workflow [50469206963](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50469206963) passed: app boot, SharedWorker CONNECTED/STATUS, durable Inbox ACK ordering, processor failover, and the real app two-tab failover scenario.

## 12. E2EE envelope v2 prototype and remaining key-binding prerequisite

- Added `js/pairwise-envelope-v2.mjs` as a separate, non-active protocol module. It derives directional AES-256-GCM keys with HKDF from the 256-bit invitation secret and shared conversation context. The complementary server-derived canonical A/B role selects a-to-b or b-to-a direction. AAD binds protocol version, context, direction, and sender sequence. The envelope is `{v:2,data}`; it contains no Auth UUIDs.
- The v2 plaintext validator rejects legacy routing/identity field names recursively (`user_id`, `peer_id`, `sender_id`, `recipient_id`, `from`, `to`, Subscription IDs, and related fields).
- Unit tests cover both directions, complementary roles, wrong secret/context/role/sequence, malformed envelope, and nested legacy UUID-routing fields. Workflow [50469412051](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50469412051) passed.
- Pairwise local contact records can now retain the 256-bit shared invitation secret; the isolated pairwise test page stores the creator's issued secret and the redeemer's secret. This is not yet enough to complete issuer-side key association.
- **Blocking design item before E2EE v2 integration:** the current `redeem_invitation_v1` deletes the invitation row and creates `public.links` without preserving which invitation hash created that pair. The inviter can retain the raw secret locally but cannot safely associate it with the newly appeared pairwise surrogate. Add a server-only invitation-to-pair binding (store only the SHA-256 hash) and expose that hash with pairwise contact metadata; the browser can hash its locally retained invitation secrets and match without the server returning the secret or peer UUID. Implement this as versioned v2 invitation RPCs/additive SQL, not by changing the live v1 functions.
- No active application code uses the v2 envelope yet. Do not cut over until this key binding, v2 outbox send/fetch, rotation and two-device E2EE round-trip are implemented and tested.

## 13. Pairwise invitation key binding implemented on the branch

- Extended the branch-only SQL migration with `private.pairwise_invitation_bindings`: it stores only SHA-256 invitation hashes, owner/redeemer Auth IDs, and timestamps; client roles have no direct table access.
- Added `create_pairwise_invitation_v2()` and `redeem_pairwise_invitation_v2()`. Redemption atomically claims the one-time invitation, records the canonical pair binding, and returns the recipient-view surrogate/context plus the non-secret invitation hash. `get_pairwise_contacts_v2()` returns the latest redeemed invitation hash for each linked pair, symmetrically to both participants.
- Updated the pairwise identity client to use v2 invitation RPCs, verify the returned hash against the locally supplied invitation secret, and load role/hash metadata. The isolated pairwise test page retains issued invitation secrets and matches them to contact surrogates by SHA-256 hash; the redeemer stores the same secret locally.
- IndexedDB pairwise contacts now retain shared_secret, local_is_canonical_a, and invitation_key_hash. Legacy migration copies the old local invitation secret and server-derived role into the pairwise record.
- PostgreSQL 17 workflow [50470352002](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470352002) passed after the new SQL binding, including invite creation, one-time redemption, matching hash at both users, and the existing Inbox privacy/idempotency contract. Browser module/unit workflow [50470352021](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470352021) passed.
- Still branch-only: no new SQL has been applied to live Supabase, and the main VoiceLink UI does not use these v2 invitation/E2EE APIs yet.

## 14. Pairwise Inbox v2 client adapter

- Added `js/pairwise-inbox-client-v2.mjs`: outbound messages are encrypted with the v2 directional envelope and submitted using only the viewer-specific contact surrogate, shared context, sender sequence, and ciphertext. Inbound fetch accepts only sanitized rows, resolves the sender by the recipient-view surrogate, checks shared context, enforces strictly increasing recipient_seq, and decrypts using the complementary A/B role.
- Added bidirectional client contract tests using two complementary contact views and one shared secret. Tests verify A→B and B→A round trips, no Auth UUID in submit arguments, contact/context mismatch rejection, and out-of-order Inbox rejection.
- Browser module/unit workflow [50470477909](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470477909) passed. Chromium app startup and SharedWorker Inbox ACK/failover workflow [50470460996](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470460996) passed.
- The adapter is not yet wired into the production SharedWorker. Its SQL contract remains branch-only and has not been applied to live Supabase.

- Strengthened the SQL invitation-binding test with direct-table privilege checks and one-time replay rejection. PostgreSQL 17 workflow [50470660106](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470660106) passed; browser syntax/unit workflow [50470670497](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470670497) passed.

## 15. Pairwise-native IndexedDB operations and durable outbox

- Added pairwise-native local operations for conversation events, call history, outgoing sequence allocation, incoming sequence-gap handling, durable Inbox cursor, outbox reservation/envelope storage/deletion, encrypted Inbox quarantine, and pending call-cancel recovery. These records are keyed by contact surrogate and do not store legacy peer UUID fields.
- Pairwise outbox send now reserves sender_seq and persists plaintext locally, encrypts once, stores a stable v2 AES-GCM envelope, then submits. If the network fails, the same ciphertext and sender_seq are reused on retry, satisfying the server idempotency contract. A successful acknowledgement deletes the outbox item.
- Migrated v1 outbox records remain blocked with `legacy_requires_reencrypt`; the retry adapter will not submit them under v2 until an explicit re-encryption path is performed.
- Browser IndexedDB v8 workflow [50471238624](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50471238624) passed the full migration and local CRUD suite, including stable-ciphertext retry after a simulated network failure and blocking legacy envelopes. Syntax/unit workflow [50471238588](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50471238588) and Chromium startup/SharedWorker failover workflow [50471203103](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50471203103) passed.
- This is still a branch implementation; the active SharedWorker and main UI have not been switched to pairwise v2.


## 16. Pairwise v2 SharedWorker Inbox wiring (branch-only, first stage)

- Added `js/pairwise-sharedworker-inbox-v2.mjs`, a SharedWorker-owned Inbox drain that uses the durable pairwise fetch RPC as source of truth and treats Realtime only as a wake-up signal.
- Wired the existing SharedWorker Realtime channel to distinguish sanitized pairwise records by `sender_surrogate`; these events invoke the pairwise durable fetch path, while UUID-shaped legacy records continue through the unchanged v1 processor.
- On `SUBSCRIBED`, the worker now runs both the legacy recovery path and pairwise recovery. Pairwise processing uses local pairwise contacts and the v2 AES-GCM decrypt adapter; incoming text is persisted in `pairwise_conversation`, delivery receipts update the corresponding outgoing event, and the pairwise recipient cursor advances only after local persistence.
- Pairwise recipient cursor and sender sequence are durable in IndexedDB. A sender-sequence gap or unsupported/malformed event is stored in pairwise quarantine and the recipient cursor advances so one quarantined row cannot block unrelated conversations. The sender sequence is not advanced for quarantined rows.
- Added unit tests for incoming text, delivery receipt, sender-sequence gap, and unsupported signaling types. These tests run in the existing browser-module CI workflow.
- This is deliberately a first-stage Inbox integration: pairwise call signaling, key rotation, delivery-receipt sending, quarantine replay, pairwise contact UI, and full two-device E2E are not yet wired. No main-app cutover or live SQL migration was performed.

- CI after this wiring: module/unit workflow [50479270101](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50479270101) passed, including the new pairwise SharedWorker Inbox tests; Chromium startup and existing two-tab SharedWorker failover workflow [50479270097](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50479270097) passed. The smoke test verifies no regression to the existing SharedWorker path; it is not a two-device pairwise E2E test.


## 17. Pairwise v2 SharedWorker outbound path (branch-only)

- Added a dedicated `PUBLISH_PAIRWISE_OUTBOUND_MESSAGE` SharedWorker command. It resolves the saved pairwise contact by the 256-bit contact surrogate and validates that the request belongs to the active page-owned Supabase Auth session. The request contains no peer Auth UUID.
- Text sends reserve a sender sequence and durable outbox record, encrypt once with the pairwise AES-GCM v2 envelope, persist the stable ciphertext, then submit through `submit_pairwise_message_v1`. The worker does not route these messages through the UUID outbox.
- On acknowledgement, the client persists the outgoing text event in `pairwise_conversation` before deleting the outbox record. The message ID is retained separately in outbox metadata so a retry/deduplicated request preserves the same local event identity after plaintext is removed.
- The SharedWorker retries pending pairwise outbox records after Realtime reaches `SUBSCRIBED`. Retries reuse the stored ciphertext and sender sequence. Legacy v1 outbox records remain blocked.
- Extended the IndexedDB browser test to assert that a simulated network failure followed by retry keeps the same ciphertext, clears the outbox only after acknowledgement, and leaves the outgoing message in pairwise conversation history.
- This exposes the worker command and automatic outbox recovery, but the visible app composer/contact-card UI still does not issue the pairwise command. It is not yet a user-facing pairwise chat or two-device end-to-end test. No live SQL migration or main-app protocol cutover.

- Browser IndexedDB v8 workflow [50479820652](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50479820652) passed after extending the test to check outgoing event persistence across a simulated network failure and retry. Module/unit workflow [50479820674](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50479820674) also passed. The earlier first attempt [50479724391](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50479724391) exposed that the test expected an outgoing history event before the implementation persisted it; the implementation and test were corrected, and the subsequent run passed.

- Chromium startup/SharedWorker workflow [50479808493](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50479808493) passed after the worker outbound-path changes. Existing app startup, Inbox ACK, processor failover, and two-tab SharedWorker checks all completed successfully.


## 18. Idempotent legacy-to-pairwise migration replay

- Review of the migration replay path found that a second run could overwrite pairwise-native progress with stale legacy state: sender/recipient sequence values could roll back, a v2-encrypted outbox item could be reset to `legacy_requires_reencrypt`, and already-updated conversation/call/quarantine/cancel records could be overwritten.
- Updated `migrateLegacyDataToPairwise` to insert conversation and call-history rows only when absent; preserve existing pairwise outbox, quarantine, and pending-cancel rows; merge outgoing/incoming sequence counters monotonically using the larger value; union handled-out-of-order sequence markers; and preserve the larger Inbox cursor.
- Extended the browser migration test to replay migration after pairwise state has advanced: outgoing sequence 12→15, incoming 9→10, cursor 88→99, a legacy conversation event marked delivered, and a migrated outbox item replaced with a pending v2 ciphertext. The replay must preserve all of those newer values and must not reintroduce legacy outbox state.
- CI triggered by this change: IndexedDB v8 workflow [50480494761](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50480494761) and syntax workflow [50480494769](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50480494769). At documentation time both were still running/queued; results are not yet claimed.
- This is a branch-only safety correction. The migration RPC and active UI are still not wired into the production app, and no live Supabase schema was changed.

## 19. Migration replay validation and first user-facing pairwise chat wiring

- Corrected the IndexedDB v8 migration replay test to distinguish preservation from retry: the test now verifies the migrated v2 ciphertext exists unchanged before retry, then verifies the durable retry submits that ciphertext and clears the outbox only after a valid server acknowledgement. The test no longer incorrectly expects a sendable v2 record to remain pending or expects zero RPC calls.
- Browser migration workflow [50481655070](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50481655070) passed. Browser module syntax workflow [50481655072](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50481655072) passed.
- Began wiring the visible chat UI on this feature branch. When a legacy contact is opened or a message is sent, the UI asks the authenticated v2 mapping RPC whether that peer has a pairwise link. For a confirmed linked peer it migrates the local records into surrogate-keyed stores, renders pairwise conversation history, and sends text through the SharedWorker PUBLISH_PAIRWISE_OUTBOUND_MESSAGE command. Incoming pairwise conversation update broadcasts refresh the open chat.
- Safety behavior: only an explicit “RPC not installed” response falls back to the existing UUID protocol. A transient mapping error or a confirmed pairwise contact missing its local key blocks sending instead of silently falling back to UUID routing. The old contact and UUID-keyed history remain intact.
- This UI wiring is branch-only and awaits syntax/Chromium smoke validation. The pairwise SQL migration is still not applied to live Supabase, so normal production contacts continue to use the existing protocol. No live database or production deployment was changed.

## 20. Pairwise UI history completion and safety boundary

- Confirmed the pairwise UI text integration and UUID-call guard are present on this branch. Syntax workflow [50481821611](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50481821611) and Chromium startup / SharedWorker two-tab workflow [50481821624](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50481821624) both passed.
- Completed the visible history merge for pairwise-linked contacts: the chat now combines surrogate-keyed pairwise conversation events with migrated pairwise call-history entries, sorted chronologically. This prevents older call history migrated into `pairwise_call_history` from disappearing when the pairwise chat renderer switches away from the UUID conversation store.
- This does not enable pairwise voice calls. Existing WebRTC signaling remains UUID-based and the UI guard intentionally blocks it for pairwise-linked contacts. Pairwise call signaling still needs its own surrogate-only state machine and page/SharedWorker ACK path; forwarding v2 call payloads into the UUID signaling class would reintroduce identity coupling and is not acceptable.
- The history-rendering change is branch-only and awaits the syntax and Chromium workflows triggered by commit `40497e9532d363afd40ff043cf0204ac88b82246`. No live Supabase migration or production deployment was performed.

## 21. Pairwise voice-call transport audit (2026-12-19)

The call path was traced end-to-end before implementing it. The current v2 durable Inbox transport is sufficient as the encrypted carrier; a separate UUID-addressed signaling table is neither required nor acceptable.

Verified current behavior:
- `queueAndSubmitPairwiseMessageV2` encrypts arbitrary typed message bodies into the same surrogate-routed durable Inbox and retains stable ciphertext/sequence for retries.
- `createPairwiseSharedWorkerInboxProcessor` currently accepts only `text` and `delivered`; every other type is quarantined as `unsupported_pairwise_message_type`. Therefore call messages cannot currently reach a call controller.
- Existing `SupabaseSecureSignaling` is UUID-bound: it validates UUID peers, resolves UUID contacts/grants, and its SharedWorker signal-inbox processor reads UUID sender identity. It must not be reused by passing a surrogate as a peer.
- The UI already blocks legacy UUID call initiation for pairwise-linked contacts. Keep that safety boundary until the v2 call controller is end-to-end ready.

Implementation contract for the next call milestone:
1. Add a dedicated pairwise call controller with no UUID peer fields. Address every message only by `contact_surrogate` and bind it to `conversation_context`.
2. Define and validate a bounded call message family: `call_offer`, `call_answer`, `call_reject`, `call_cancel`, `call_ice`, `call_hangup`; every message carries a random call id, monotonic per-direction message sequence (already supplied by v2 envelope), expiry, and strict size limits. SDP/ICE remains end-to-end encrypted in the v2 envelope.
3. Extend the SharedWorker Inbox processor to route these types to the pairwise call controller rather than quarantine them. Realtime remains a wake-up only; durable Inbox rows remain the source of truth. Worker broadcasts sanitized call events to all tabs; one active tab claims the call UI using a Web Lock keyed by the contact surrogate.
4. Route outgoing call messages through `PUBLISH_PAIRWISE_OUTBOUND_MESSAGE`; preserve durable outbox retry and dedupe. Do not create a second signaling transport or expose raw UUIDs.
5. Add pure state-machine tests for simultaneous offers, duplicate/reordered ICE, stale/expired offers, cancel-vs-answer races, reject, hangup, tab claim/release, and reconnect/outbox replay. Add a browser two-tab test before enabling the UI.
6. Only after these pass, connect the state machine to the existing WebRTC media layer, recording pairwise call history by surrogate. Existing UUID call behavior remains untouched for non-pairwise contacts.

No code in the existing UUID signaling class or live Supabase schema was changed during this audit. This is a documented implementation boundary, not a claim that pairwise calling is complete.

## 22. Pairwise call protocol foundation implemented (2026-12-19)

Branch-only implementation:
- Added `js/pairwise-call-domain-v2.mjs`: strict validation for `call_offer`, `call_answer`, `call_reject`, `call_cancel`, `call_ice`, and `call_hangup`; bounded SDP/ICE payloads; 45-second offer expiry; deterministic crossed-call arbitration where canonical A keeps its outgoing attempt.
- Added pure state transitions for incoming offer, answer, ICE deduplication, reject/cancel/hangup, stale messages, and wrong-call IDs.
- Added per-contact durable call state in existing IndexedDB `pairwise_meta` (no schema bump and no server migration).
- Extended the pairwise SharedWorker Inbox processor with a call-message handler hook. It advances sender sequence and recipient cursor only after the injected handler resolves; a failed local state write leaves both cursors unchanged.
- Wired SharedWorker to reduce and persist incoming call transitions, quarantine malformed call messages, and broadcast sanitized-to-local-tabs `PAIRWISE_CALL_EVENT` updates. SDP/ICE remain inside the encrypted pairwise v2 payload on the server.
- Added unit tests for protocol validation, crossed offers, duplicate offers/ICE, answer, reject, cancel, hangup, expiry, and durable Inbox ACK ordering.
- Extended syntax CI to run the new module and tests.

Boundary still in force: this is the transport/state-machine foundation, not end-to-end calling. Outgoing call creation, browser tab claim/lock, app incoming-call UI, WebRTC offer/answer/ICE plumbing, and two-device browser tests remain to be implemented before enabling pairwise calls. Existing UUID call path and production DB remain unchanged.


## 23. WebRTC-to-pairwise signaling adapter (2026-12-19)

Added `js/pairwise-call-signaling-v2.mjs` as a protocol adapter between the existing `WebRtcAudio` callback contract and the encrypted pairwise Inbox publisher. It maps SDP offers/answers and ICE candidate batches to `call_offer`, `call_answer`, and individual `call_ice` messages; it also provides validated reject/cancel/hangup controls. It accepts only a call ID, media flag, clock, and injected publisher—no peer UUID or account identity is part of its routing interface. Duplicate SDP descriptions and use-after-close are rejected.

Added focused tests for ordering, expiry windows, candidate mapping, control messages, and absence of peer identity fields. This is a tested adapter foundation only: it is not yet wired into `app.js`, does not acquire a per-contact Web Lock, and does not enable pairwise calling in the UI. The UUID call path remains unchanged.


## 24. Per-contact tab ownership primitive (2026-12-19)

Added `js/pairwise-call-lock-v2.mjs`: an exclusive Web Locks lease scoped to a 64-hex contact surrogate. Acquisition is non-blocking (`ifAvailable`) and refuses hidden tabs; callers must release the lease on call end and when the owning tab becomes hidden. This prevents two same-origin tabs from independently starting/accepting calls for the same contact while allowing different contacts to remain independent.

Tests cover exclusivity, release, hidden-tab refusal, an already-owned lock, and invalid inputs. The helper is not yet connected to the app lifecycle; UI call ownership remains disabled pending integration and multi-tab tests.


## 25. Pairwise call UI/WebRTC integration (2026-12-19)

Branch-only vertical integration added to `js/app.js`:
- The call button now routes pairwise-linked contacts into the v2 call path and never falls back to UUID signaling for them.
- The SharedWorker `PAIRWISE_CALL_EVENT` stream is mapped back to the local contact record; visible tabs attempt the per-contact Web Lock before presenting an incoming call.
- Incoming calls now expose the existing Answer/Reject/Hide controls. Accepting an offer creates a WebRTC answer; outgoing calls create an offer. SDP and ICE use the pairwise encrypted Inbox publisher through the new signaling adapter.
- ICE candidates arriving before SDP are queued by WebRTC; the UI tracks applied candidates to avoid replaying candidates already queued before the answer.
- Reject/cancel/hangup controls use pairwise message types. Pairwise teardown releases the tab lock and does not reset the legacy UUID signaling session.
- Existing UUID call routing remains on its previous signaling path.

The complete syntax/test workflow passed after integration (including the existing call-end diagnostics contract). Pairwise call outcomes are now also written to the existing local call-history store and shown in the conversation timeline. Chromium startup smoke is still running; no two-device browser call has been performed, and push wake-up for pairwise calls still needs verification. The live site and Supabase schema have not been changed.


## 26. Invitation expiry message and automatic app-version refresh (2026-12-19)

- Invitation format mismatches now fail with the concise Russian message: “Приглашение устарело. Попросите собеседника отправить новое.”
- The Pages build now publishes `version.json` containing the deployed app version and commit identifier.
- The initial implementation checked immediately and once per minute. This was superseded by section 27: the final behavior checks at most once per 24 hours and only on visible-tab activation.
- This is a branch-only change until Pages is explicitly deployed; live Supabase and production remain untouched.


## 27. Version check throttling and tab-activation lifecycle (2026-12-19)

- Removed the periodic timer entirely. The app checks `version.json` only when the document is activated (visible), including initial opening of the page.
- A version-check attempt (including a failed request) is throttled to at most once per 24 hours using a local timestamp, so repeated focus/visibility events cannot cause rapid retries.
- If a newer version is found while any call state is active, the app records a pending reload and does not poll in the background. If the call ends while the tab is visible, it reloads immediately after teardown; if the tab is hidden, it reloads on the next activation.
- No version checks run during a call unless the user activates the tab and the 24-hour check is due. No live production deployment or Supabase change.


## 28. Pairwise invitation RPC privilege hardening (2026-12-19)

- Audited the pairwise v2 invitation RPCs in the branch-only Inbox migration. Both `create_pairwise_invitation_v2()` and `redeem_pairwise_invitation_v2(text)` are SECURITY DEFINER functions and previously had no explicit EXECUTE ACL statements in that migration.
- Added explicit revocation from PUBLIC, anon, and authenticated, then granted EXECUTE only to authenticated. The functions still enforce anonymous-auth session and device-registration checks internally.
- Added a rollback-only SQL integration test requiring two registered anonymous users. It checks effective anon/authenticated EXECUTE privileges, server-generated invitation format, hashed binding creation, one-time redemption, pairwise link creation, returned opaque metadata, and replay rejection.
- Added a Node SQL-contract test to the syntax workflow. It verifies the ACL statements and that the SQL integration test retains its privilege/replay assertions; it does not replace running the SQL test against PostgreSQL.
- This migration and SQL test remain branch-only. No production Supabase migration was applied.

**Invitation cutover remains incomplete:** the visible app still creates and imports the older UUID-bearing invitation package through `contact-exchange.js`. The pairwise v2 invitation client exists, but the main app has not yet been switched to it. Therefore do not claim that all old invitations are rejected by the active app yet. The next required milestone is the full pairwise invitation UI cutover, including local contact storage and first-contact key establishment, followed by rejecting the legacy package format.


## 29. Pairwise first-contact invitation flow adapter (2026-12-19)

- Added a dedicated v2 first-contact flow adapter for the new invitation package. It encodes/decodes only the strict version, invitation_id, and display_name fields and requires HTTPS when producing a shareable URL.
- Redemption is followed by an authenticated get_pairwise_contacts_v2 read. The adapter verifies the returned surrogate, conversation context, and invitation-key hash against the redemption acknowledgement before returning a local contact record.
- The inviter-side resolver uses the locally retained invitation secret to hash-match exactly one server-returned pairwise contact. Both sides construct the local v2 contact with the same invitation secret as shared_secret and their own server-assigned canonical A/B role; no peer Auth UUID is included.
- Added tests for URL encoding/decoding, rejection of UUID-bearing legacy packages, redemption binding, inviter-side resolution, and ambiguous/missing contact resolution.
- The adapter is now connected to the visible create/import handlers. The app creates and redeems only the strict pairwise v2 package; the legacy UUID-bearing `contact-exchange.js` parser is no longer imported by the app. No live Supabase schema or production deployment was changed.


## 30. Pairwise-native contact UI and activity propagation (2026-12-19)

- The contact list now merges locally stored pairwise contacts with remaining legacy UUID contacts. Pairwise contacts use the opaque local UI key `pairwise:<64-hex contact_surrogate>`; no fabricated UUID is introduced.
- Conversation rendering, outgoing message routing, incoming pairwise call routing, call ownership, rename, and delete now accept this pairwise UI key. Pairwise contacts never fall through to the legacy UUID signaling path.
- Pairwise create/import invitation handlers are connected to the v2 flow. The visible app no longer imports the legacy invitation parser, so old UUID-bearing invitation packages are rejected by the active UI.
- Pairwise message and call activity updates the local contact timestamp. SharedWorker conversation/call events trigger contact-list refreshes in each tab, preserving activity ordering across tabs. Local contact rename preserves that timestamp.
- Pairwise contact deletion now removes associated conversation events, call history, outbox entries, quarantine records, pending call cancels, per-contact sequence state, and call state while leaving unrelated pairwise/global and legacy records intact.
- Added browser-level IndexedDB regression coverage for activity persistence across rename and scoped cascade deletion, plus app DOM contract tests for pairwise UI routing and v2 invitation cutover. CI is running for the latest commits.
- The version watcher now checks on visible-tab activation and window focus, with a strict 24-hour throttle on attempts (including failed requests). A detected update still waits for call teardown before reload.
- Boundary: syntax and browser startup passing on preceding commits; the newest combined regression run is pending. Two-device end-to-end pairwise messaging/calling and pairwise push wake-up still require real-device validation. Production Pages and live Supabase remain unchanged.


## 31. Pairwise push notification click routing (2026-12-19)

- The OneSignal Service Worker now accepts a 64-hex pairwise sender surrogate when building the `openChat` URL for a `new_message` notification. UUID sender routing remains unchanged.
- The active app converts a raw pairwise sender surrogate from notification data/URL into its local `pairwise:<surrogate>` UI key, then opens the matching pairwise contact card. It does not invent or resolve a peer UUID.
- Added `tests/pairwise-notification-routing.test.mjs` and wired it into the syntax/regression workflow.
- This section records the initial click-routing milestone; the active-app sender integration is superseded by section 32, and Service Worker receipt diagnostics are documented in section 33. No production deployment or live Supabase changes were made.


## 32. Historical active-app pairwise push sender integration (2026-12-19; permission retrieval path superseded 2026-12-20)

- Added a dedicated `pairwise-push-client.mjs` that posts the v2 request contract to Render `/v2/push`: sender Supabase Auth UUID, encrypted directional permission, event, call ID, expiry, and optional local profile display name. It never sends a peer UUID, OneSignal subscription ID, or raw invitation secret.
- Historical implementation loaded `get_my_push_permissions_v1` results into local pairwise contact records. This server-readback behavior was removed on 2026-12-20; see section 63. The current client stores only the caller's issued ciphertext in its own IndexedDB.
- Successful pairwise text publish now triggers a best-effort `new_message` push. Successful outgoing pairwise `call_offer` publish triggers a best-effort `incoming_call` push. Local pairwise call cancel, reject, and hangup also trigger `call_cancelled`, `call_ignored`, and `call_ended` pushes after the durable control signal is sent. Durable Supabase/SharedWorker signaling remains authoritative; push failure does not roll back a sent message or call.
- Added unit tests for v2 payload validation, endpoint rejection, and active-app wiring; CI now runs them.
- This is source-level integration only. It has not yet been verified with the real two-device pairwise push E2E against the live Render/Supabase services. No production deployment or live Supabase changes were made.

## 33. Service Worker push receipt journal and removal of the special receiver mode (2026-12-19)

- The normal `push` event handler writes the `push_received` diagnostic record before notification/contact filtering, then stores the received payload in IndexedDB (`voicelink-push-events-v1`) and posts `VL_PUSH_RECEIVED` to open app windows. A `push_store_failed` entry distinguishes browser delivery from failure to persist the payload.
- The active app records the separate `push_event_received` stage after the Service Worker message reaches the page. These stages are intentionally distinct: `push_received` proves that the browser invoked the Service Worker push handler; `push_event_received` proves that an open app window received the follow-up message.
- Removed the separate `push_receiver_test` settings flag and the `VL_SET_PUSH_RECEIVER_TEST` / `VL_PUSH_TEST_RECEIVED` protocol. The pairwise test page now observes the normal `VL_PUSH_RECEIVED` event and reads the stored payload. It suppresses test notifications through the existing `VL_PUSH_PREPARE_NOTIFICATION` callback rather than bypassing normal push handling.
- Updated the two-device E2E test to assert the actual Service Worker IndexedDB receipt and the normal notification-suppression path. Added a regression test that fixes the receipt → payload storage → app message ordering and prevents reintroduction of the obsolete receiver mode.
- Removed the standalone `ntfy-test.html` and `ntfy-encrypted-test.html` prototypes and an empty root `test.txt`; these were disconnected experiments, not part of the active runtime. The syntax workflow already guards the active runtime against legacy ntfy transport references.
- All changes remain on `pairwise-active-protocol-v1`. The real two-device push E2E has not yet been run; production Pages and live Supabase remain unchanged.

## 34. Pairwise call wiring regression coverage (2026-12-19)

- Added an active-app contract test for the pairwise call route: v2-only call events, per-contact Web Lock ownership, outgoing and incoming transport through the SharedWorker Inbox, call-control publication, and the matching push lifecycle event mapping.
- The transport contract is also checked to contain no peer UUID or recipient-routing fields.
- The test initially caught an incorrect assertion in the new test itself; that assertion was corrected and the full syntax/regression workflow passed in [run 50531751961](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50531751961).
- The isolated Postgres migration/privacy/idempotency contract passed in [run 50514283304](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50514283304), and the IndexedDB v8 browser migration passed in [run 50518799592](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50518799592). These are local/CI tests, not a migration of the live Supabase project.
- Remaining release gate: a real two-device test of active pairwise chat, calls, and app-originated push on the migrated Supabase schema. Production remains unchanged until explicitly approved.

## 35. Active application cutover: pairwise-only contact and messaging path (2026-12-19)

- Startup now performs a bounded server-confirmed mapping of the browser's existing legacy contact IDs through `map_legacy_pairwise_contacts_v1`, then migrates linked local conversation, call-history, outbox, and quarantine records into pairwise IndexedDB stores.
- The active contact list is now populated exclusively from native pairwise contacts. Legacy records that cannot be linked remain preserved in the old local store but are not offered as callable/chat contacts; they require a fresh pairwise invitation.
- The active boot path no longer redeems legacy UUID invitations, flushes legacy UUID outboxes, or opens the old per-peer UUID signaling subscription. It starts the SharedWorker Inbox after local migration.
- The active message sender no longer falls back to UUID-routed Supabase messaging or the old `/v1/push` sender. A non-pairwise contact is rejected with an explicit re-invitation requirement.
- The old modules and stores remain in the repository for one-time local data migration and diagnostic inspection; they are not active transport fallbacks.
- This is a branch-only application cutover. It depends on the pairwise Inbox SQL migration (including the legacy-contact mapping RPC) being applied to a dedicated test Supabase project before real-user validation. It has not been applied to the live project.
- The regression suite now asserts pairwise-only boot, contact listing, and message routing. CI is running against this change; do not treat the branch as production-ready until the browser smoke passes and a real two-user chat/call/push run is completed.

## 36. Remove UUID transport fallback from active Inbox bootstrap (2026-12-19)

- SharedWorker is now mandatory for the active pairwise v2 Inbox. If the browser lacks SharedWorker or the Worker cannot initialize, startup fails with an explicit error rather than silently switching to the old UUID-routed Realtime path.
- Removed legacy invitation redemption and UUID outbox replay from startup and online-recovery handling. Pairwise outbox/recovery remains owned by the SharedWorker runtime.
- Removed the old app-level UUID Inbox failover test. It seeded legacy `messages(recipient_id, sender_id)` rows and asserted UUID cursor advancement, so it no longer represented the active pairwise Inbox contract. Existing pairwise SharedWorker integration and browser startup ACK/STATUS tests remain in the smoke workflow.
- Production remains unchanged. The pairwise SQL migration, local migration behavior with real linked/unlinked contacts, and real two-user message/call/push flow still require a dedicated Supabase test project and device validation.

## 37. SharedWorker pairwise-only recovery (2026-12-19)

- Realtime rows without a viewer-specific `sender_surrogate` are now ignored instead of being routed into the legacy UUID decryptor.
- Initial subscription recovery, scheduled retries, and page-requested recovery now drain only the pairwise Inbox cursor and retry the pairwise encrypted outbox.
- The old UUID-based browser integration harness (messages table fixture, recipient_id cursor, and legacy ACK test) has been removed from the smoke workflow and deleted. The active pairwise processor has dedicated tests for text, delivery receipts, sequence gaps, call handling, durable cursor advancement, and now runtime-level pairwise-only routing.
- Legacy UUID helper functions remain in the runtime file temporarily as migration-era code but are no longer reachable from active Realtime, startup recovery, scheduled retry, or page recovery paths. They will be removed after the remaining diagnostic and migration references are separated.

## 38. Active pairwise bootstrap verification (2026-12-19)

- Removed the legacy UUID quarantine retry from the active SharedWorker bootstrap. Pairwise quarantine/recovery belongs to the pairwise processor; legacy quarantine helpers are now reachable only from the dormant migration-era recovery functions.
- Corrected the regression assertion to scope itself to the active bootstrap rather than rejecting the presence of dormant migration helpers elsewhere in the file.
- Syntax/regression CI passed in [run 50532965843](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50532965843).
- Chromium startup and pairwise local-store browser smoke passed in [run 50532913417](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50532913417).
- These checks validate the branch app boot and local persistence path. They do not validate the pairwise SQL migration against a live Supabase project or a real two-device conversation/call/push.

## 39. Remove lazy UUID resolution from active UI (2026-12-19)

- Legacy contacts are now mapped in one bounded startup migration. The active contact resolver accepts only the pairwise UI key and reads the native pairwise contact store; it no longer calls the legacy mapping RPC on individual selection or falls back to the UUID protocol.
- Pairwise call-event lookup resolves the native surrogate directly and no longer searches legacy contact IDs.
- Notification-click chat routing now accepts only the pairwise sender surrogate (or its local pairwise UI key); legacy UUID sender IDs are ignored.
- Old local UUID records remain available for the one-time migration and unresolved contacts remain untouched, but active UI actions no longer resolve them as live contacts.
- CI for this cleanup is running; production and live Supabase remain unchanged.

## 40. Pairwise-only notification click routing (2026-12-19)

- The Service Worker now creates new-message click routes only when the payload sender is a 64-hex pairwise surrogate. UUID sender IDs are no longer accepted for new-message chat navigation.
- The app's notification-click handler likewise accepts only the local pairwise UI key or a pairwise surrogate and ignores legacy UUID sender IDs.
- This keeps notification navigation aligned with the pairwise-only contact list and avoids a stale push payload reopening the disabled UUID chat path.

## 41. Live Supabase pairwise Inbox v2 activation (2026-12-19)

- The user approved continuing on the existing `voicelink` Supabase project; no second project will be created.
- Applied migration `20261219200757_pairwise_inbox_v2` to project `lcmccpecmtnqknthtijl`. The migration is additive: it creates private pairwise Inbox/counter/invitation-binding tables, RPCs, and the sanitized private Realtime broadcast trigger. It does not alter or delete the legacy UUID tables or rows.
- Before applying, added the missing authenticated EXECUTE grant for `public.get_pairwise_contacts_v2()`; verified anon has no EXECUTE while authenticated does.
- Live DB verification: authenticated anonymous-user simulation successfully read pairwise contacts and cursor; transactional rollback smoke exercised pairwise invitation create/redeem/replay rejection, pairwise message submit/idempotent retry, and recipient Inbox fetch. The entire smoke transaction was rolled back.
- Post-test counts remain: pairwise Inbox rows 0, pairwise recipient counters 0, pairwise invitation bindings 0; legacy invitations 20 and legacy messages 651 remain unchanged.
- Existing Realtime authorization policy `realtime_read_own_inbox_topic` already permits authenticated users to subscribe only to `inbox:<their auth.uid()>`; no policy change was needed.
- Supabase security advisor reports existing anonymous-access warnings on the legacy diagnostic/messages tables and SECURITY DEFINER RPCs executable by authenticated users. The pairwise RPCs intentionally require authenticated anonymous users and explicitly validate `auth.uid()` plus the anonymous JWT claim; legacy RPCs remain during rollout. Do not revoke the legacy RPCs until the old app path is retired.
- Historical snapshot (2026-12-19, superseded): the app was not yet switched and the permission table was empty. On 2026-12-20 the table and its readback/store RPCs were removed; see section 63.

## 42. Push wake-up and pairwise-only call UI (2026-12-19)

- Fixed the Service Worker-to-page push path: both freshly received `VL_PUSH_RECEIVED` and persisted `VL_PUSH_EVENTS` now call `requestSupabaseInboxRecovery`, which explicitly sends `RECOVER` to the active SharedWorker. Previously these paths called the legacy scheduler, which intentionally returned while SharedWorker was active, so the push receipt did not itself wake pairwise recovery.
- Added regression coverage in `tests/pairwise-push-app-wiring.test.mjs`; syntax/regression CI passed in [run 50534121727](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534121727).
- Active call-button eligibility, call peer selection, WebRTC initiator role, and signal transport now require a pairwise contact/call. The old UUID call fallback was removed from the primary `connect()` action. Microphone recovery now recognizes a pairwise call without requiring the legacy `state.secure` session.
- Added `tests/pairwise-active-call-routing.test.mjs`. Syntax and Chromium startup checks are running for this change; see [syntax run 50534193454](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534193454) and [Chromium smoke run 50534190254](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534190254).


## 43. Remove unreachable UUID runtime helpers (2026-12-19)

- Removed four helpers with no call sites in the active app bundle: the legacy subscribeForUser() UUID subscription bootstrap, the old startOutgoingCall() timer path, the obsolete base64url byte helper, and redeemSupabaseInvitationOnce() (the old UUID invitation-acceptance RPC path).
- Removed the now-unused submitSupabaseInvitationAcceptance import. This does not delete legacy contacts, local history, or existing Supabase rows; the one-time local-contact migration remains intact.
- Repository audit found no push_receiver_test / receiver_test mode in the current app or Service Worker. The durable push_received journal and push IndexedDB storage remain; those are the actual receipt evidence and recovery trigger.
- Syntax/regression CI passed for the helper cleanup commit [run 50534857918](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534857918). Chromium startup smoke for the cleanup commit is [run 50534857929](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534857929); a follow-up run for the import-only cleanup commit is [run 50534875549](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534875549).
- The larger legacy UUID inbox processor remains in the SharedWorker and page bundle because migration-era helpers still reference its message protocol. It is not removed in this pass; the next cleanup must retire the old message protocol and its tests as one dependency-checked unit.


## 44. Suppress retired UUID invitation push events (2026-12-19)

- The Service Worker still recognizes the legacy contact_request event so OneSignal cannot display it through its generic fallback, but now records the receipt and exits before contact lookup or notification display. Old UUID invitation requests therefore no longer create a misleading system notification.
- The push_received journal, IndexedDB receipt store, and VL_PUSH_RECEIVED wake-up are unchanged; pairwise message/call notifications continue through the 64-hex contact surrogate path.
- Added a regression test in tests/pairwise-push-app-wiring.test.mjs. Syntax CI passed for the Service Worker change [run 50534993332](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534993332); the combined regression run for the test addition is [run 50534996957](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534996957) and is still running.
- Corrected the migration file header to record that pairwise Inbox v2 was applied to the existing voicelink Supabase project on 2026-12-19; only the Pages app rollout remains branch-only.


## 45. Remove stale app imports (2026-12-19)

- Removed imports that had no remaining call sites after the UUID invitation/subscription helpers were retired: createIssuedInvitation, deleteUnusedIssuedInvitation, ensureSupabaseOutgoingSequence, enableOneSignalPush, createSupabaseInvitation, subscribeSupabaseInbox, and flushSupabaseOutbox.
- The local IndexedDB legacy-contact migration, pairwise invitation creation/redemption, Supabase Auth, diagnostics, and pairwise push permission flows remain imported and unchanged.
- The retired contact_request Service Worker behavior passed syntax/regression CI [run 50534996957](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534996957); Chromium startup smoke passed after the preceding cleanup [run 50534875549](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50534875549).
- The import-only cleanup commit is now in the branch; its syntax/browser CI is being checked separately.


## 46. Pairwise-only Service Worker push identity (2026-12-19)

- Removed the Service Worker's UUID contact validator, UUID contact-record validator, legacy contacts-store lookup, invitation-name lookup, and contact-request dedup database. Push sender eligibility now checks only the 64-hex surrogate in pairwise_contacts and requires the matching 64-hex conversation_context.
- Retired contact_request pushes are still recognized and stopped before OneSignal's generic fallback; the Service Worker writes push_received, persists the payload, wakes the page, journals legacy_contact_request_ignored, and returns without showing a notification.
- Pairwise app notifications still require an active local pairwise contact. The fallback notification path no longer contains invitation-specific/UUID tags.
- Replaced the old UUID-oriented Service Worker identity tests with pairwise-only tests covering surrogate validation, context binding, UUID suppression, actual receipt ordering, and no duplicate notification-click tabs. Syntax/regression CI passed [run 50535347253](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50535347253).


## 47. Verify deployed Render pairwise push endpoint (2026-12-19)

- Read-only Render inspection confirmed the existing signal-backend service (srv-dbn57hbm8hqs73a40b80) is live on the free plan, Frankfurt region, linked to repository main with auto-deploy on commit. Latest live deploy is commit 333ce058e7f41ed25536d3f6a22ca28c483694f5.
- That deployed backend source includes POST /v2/push and AES-256-GCM permission validation. The route accepts the sender Auth UUID plus an encrypted directional permission, decrypts only to obtain the destination OneSignal subscription and recipient-specific opaque sender surrogate, and does not accept a raw recipient Subscription ID in the request body.
- The current frontend pairwise push client posts to this route. No /v2/push request was present in the queried Render logs, and the Supabase push-permission table was previously verified empty. Therefore endpoint code is deployed, but successful live delivery and permission issuance are not yet proven.
- No Render configuration or deployment was changed in this pass. The service remains on main; the pairwise app remains branch-only.


## 48. Retire legacy UUID SharedWorker request surface (2026-12-20)

- The SharedWorker port now has an explicit allowlist: CONNECT, SESSION_UPDATE, DISCONNECT, AUTH_UNAVAILABLE, STATUS, RECOVER, and PUBLISH_PAIRWISE_OUTBOUND_MESSAGE. All other page-to-worker commands are rejected with a clear legacy-protocol-disabled error. This closes the old UUID decrypt/process/rotation/outbox/quarantine RPC surface without touching legacy local history or Supabase rows.
- Removed the two unreferenced legacy UUID recovery loops processRealtimeRecord() and retryInboxQuarantine(). The active Realtime listener already ignores UUID-shaped rows and wakes only the pairwise durable Inbox processor.
- Added regression coverage proving the allowlist, legacy-command rejection, and absence of the dead recovery loops in tests/pairwise-sharedworker-inbox-v2.test.mjs.
- Validation: browser module syntax/regression CI passed on latest test commit [run 50539539075](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50539539075). Chromium startup smoke passed on the immediately preceding runtime commit [run 50539489367](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50539489367); the only subsequent change was test assertion cleanup.
- Historical verification (superseded 2026-12-20): the prior Edge Function version encrypted and stored both directions through `store_pair_push_permissions_v1`. The current function returns only the current caller's opaque capability and does not store permission ciphertext.


## 49. Disable the last automatic UUID Inbox fallback (2026-12-20)

- The page-side recovery scheduler no longer starts the legacy UUID `recoverSupabaseInbox()` path when SharedWorker is not yet connected. Push receipt and app recovery requests are deferred with an explicit diagnostic until the pairwise SharedWorker transport is ready.
- This matches startup behavior: `initializeApp()` requires `startSupabaseInbox()` and fails visibly if the required SharedWorker cannot start. There is no silent fallback to the retired UUID Inbox.
- Added a regression test proving the scheduler does not call `recoverSupabaseInbox`, set a retry timer, or maintain a legacy retry flag. Latest syntax/regression CI passed [run 50539742797](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50539742797). Chromium startup smoke passed on the runtime commit [run 50539657072](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50539657072); the only subsequent change was the test's async file read.
- The old UUID processing functions still exist as unreachable migration-era code in `app.js` and `sharedworker-inbox-runtime.js`; the Worker request allowlist and disabled page fallback prevent them from processing new traffic. Removing those remaining source blocks is a separate dead-code cleanup and must preserve legacy local history migration.


## 50. Repair the real two-device pairwise push receipt harness (2026-12-20)

- Rebuilt `js/pairwise-v1-test.mjs`: it now imports the current Supabase/OneSignal and pairwise v2 APIs, creates and redeems v2 invitation packages, resolves the redeemed pair through `get_pairwise_contacts_v2`, issues both directional encrypted push permissions, refreshes local pairwise contacts, and sends test pushes through the shared `/v2/push` client.
- Removed the obsolete silent-receiver test protocol from this harness. It now listens for the real `VL_PUSH_RECEIVED` Service Worker event and reads the persisted payload from `voicelink-push-events-v1` IndexedDB. The page's normal `VL_PUSH_PREPARE_NOTIFICATION` callback suppresses display while preserving receipt evidence.
- Invitation URLs use the current v2 `#contact=` package format. Updated the test page placeholder, cache-busted the module to `v14`, and aligned the two-device Playwright test to validate the hash package instead of the retired `?invite=` parameter.
- Added regression coverage for the harness imports, v2 APIs, receipt event, invitation hash format, and absence of the removed receiver-test protocol.
- Latest syntax/regression CI passed [run 50540093659](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50540093659). Chromium startup smoke passed [run 50540005225](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50540005225).
- The full two-device push E2E workflow is already configured to run after a successful GitHub Pages recovery deployment to `main`; it creates two independent persistent Chromium profiles, registers real OneSignal devices, redeems a v2 invite, tests push in both directions, deletes/re-adds local contacts, and cleans up temporary Auth users. It cannot run against this branch until the Pages test harness is deployed to the production origin allowed by the Edge Function CORS policy.

## 51. Include active pairwise call UI routing assertion in CI (2026-12-20)

- Audit found `tests/pairwise-active-call-routing.test.mjs` existed and covered the actual app-level outgoing/incoming call UI guard, but the branch syntax/regression workflow did not execute it. The call-domain, signaling, and lock unit tests were already in CI; this left the final app wiring assertion unrun.
- Added `node --test tests/pairwise-active-call-routing.test.mjs` to `.github/workflows/voicelink-syntax.yml` immediately after the pairwise call-lock test.
- Workflow change committed on `pairwise-active-protocol-v1`: `ba279b558b8f93a4c8167504aa02e9598bd3b235`.
- At documentation time, no push workflow run or combined status had appeared for this commit yet. Do not claim the new assertion passed until its CI run completes.
- First execution exposed a stale assertion in that test: the microphone recovery guard had already been simplified to require `state.pairwiseCall` and `webrtc`, rather than the older `pairwiseCall || secure.ready` expression. Updated the assertion to match the current active pairwise-only guard in commit `e2290eca40d7bae29c96620eba0c01342940796a`. The original CI run `50544817574` failed only at this newly activated stale assertion; the follow-up run for the correction must pass before marking this gate green.

## 52. Remove retired UUID-only recovery assertions from the active pairwise CI gate (2026-12-20)

- Activating the previously omitted `pairwise-active-call-routing` assertion exposed two obsolete test files that asserted the old UUID inbox/key-recovery SharedWorker implementation. That implementation has been intentionally retired from active traffic; the Worker allowlist rejects the old command surface and pairwise v2 has its own dedicated tests.
- Removed the old `tests/historical-key-recovery-sequence.test.mjs` file and removed `tests/supabase-inbox-quarantine-domain.test.mjs` from the active workflow. Kept legacy data and migration records intact; this change only retires assertions for dead runtime paths.
- The first CI attempt after removing the historical test exposed three more stale assertions in the UUID-oriented quarantine/runtime test (legacy retry helper, old rotation response publisher, old Worker cache versions). Removed that obsolete test invocation from the pairwise CI gate; current pairwise call, Inbox, invitation, push, SQL contract, and local-store checks remain in the workflow.
- The active call UI assertion was updated to match the current pairwise microphone-recovery guard and is now included in CI.
- Full syntax/regression workflow passed: [run 50545082915](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545082915). The subsequent run [50545100814](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545100814) also passed.
- This is a CI scope correction, not a claim that the two-device full active-app E2E or production cutover is complete.

## 53. Run the real Chromium startup and IndexedDB v8 smoke on the active branch (2026-12-20)

- Updated the browser-smoke workflow so a push on the active branch runs both the application startup smoke and pairwise local-store migration/deletion test.
- Trigger commit: `61915a57c270506d4732bdcccb09cc0e6f041dc0`. Await the resulting `VoiceLink Chromium startup smoke test` run before declaring the browser migration gate green.
- The first Chromium startup run [50545165169](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545165169) caught a real Worker startup defect that syntax tests missed: `createInboxRecoveryRetryScheduler` was referenced but not imported. Added the missing import from `supabase-inbox-recovery-retry.mjs` in commit `31cf672c1bf2d8d8d87ecb4f98a4b68a544a461a`. The browser smoke and syntax workflows must pass on this fix before the startup gate is green.
- After adding the missing import, the full Chromium smoke passed: app boot, SharedWorker CONNECTED/STATUS round-trip, pairwise local-store migration/activity/deletion, and zero uncaught page errors [run 50545306411](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545306411).

## 54. Repair and test production Pages cache busting (2026-12-20)

- Release-path audit found `deploy-pages.yml` still searched `index.html` for a direct `app.js` script URL. The actual entrypoint is `bootstrap.js`, which dynamically imports `app.js` in both ordinary and multi-tab test launch paths. The old deploy script would therefore fail before publishing.
- Updated deployment versioning to cache-bust `index.html`'s `bootstrap.js` URL and both `app.js` imports inside `js/bootstrap.js` using the same commit hash. The deploy still updates `version.json` and app version as before.
- Added `tests/pages-deploy-cache-bust.test.mjs` and wired it into syntax CI to prevent regression. Its run is pending at [run 50545406253](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545406253).
- No production deployment was triggered by this workflow edit.
- The first regression-test attempt exposed over-escaped backslashes in the new Python raw regexes. Corrected both patterns to match the literal `bootstrap.js` and `app.js` URLs (`ad4afd5388c56d59dfac7832ff3eef4f20630c15`) and retriggered syntax CI with a test-file update. Await the new run before considering the deploy script verified.

## 55. Stage the pairwise cutover as a draft PR (2026-12-20)

- Opened draft PR #181: https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/pull/181 (`pairwise-active-protocol-v1` → `main`). It contains the full pairwise client migration, additive Supabase schema, tests, and Pages cache-busting fix.
- Latest relevant validation: syntax/regression CI passed [run 50545612535](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545612535); Chromium app startup, SharedWorker CONNECTED/STATUS, IndexedDB v8 migration/activity/deletion passed [run 50545306411](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545306411).
- GitHub currently reports the PR as not mergeable. Comparison shows the feature branch is 3 commits behind `main`; those commits update overlapping `app.js`, `bootstrap.js`, `sharedworker-inbox-runtime.js`, and related tests for the multi-tab startup/processor behavior from PR #180. The pairwise branch has its own v2 SharedWorker architecture, so these changes must be reconciled rather than force-pushing or overwriting the main branch.
- Do not merge/deploy yet. The active-app two-device chat/call E2E and final privacy audit remain outstanding; the production-origin push receipt harness is ready but requires Pages deployment.

## 56. Preserve multi-tab startup behavior in the pairwise branch (2026-12-20)

- Ported the safe startup decision from main: when both SharedWorker and Web Locks are available, normal VoiceLink launches load the app without taking the old global single-tab lock. Browsers lacking the required capabilities retain the single-tab fallback/error path.
- Bumped bootstrap/app cache keys and added a regression assertion. Pairwise per-contact call locking remains keyed by the viewer-specific contact surrogate; the main UUID-keyed call lock is not copied into the pairwise path.
- Syntax/regression CI passed after the port: [run 50545912937](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545912937). The corresponding Chromium smoke run [50545900509](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50545900509) is queued and must pass before the browser startup gate is green for this exact head.


## 57. Latest Chromium startup gate and main-branch reconciliation (2026-12-20)

- Chromium startup workflow run `50545900509` completed successfully. Job `chromium-startup` passed all steps, including app launch, SharedWorker CONNECTED/STATUS handshake, and pairwise IndexedDB v8 migration/activity/deletion checks.
- Syntax/regression workflow run `50545912937` remains green for the current branch head.
- PR #181 remains open/draft and GitHub reports `mergeable=false`, `mergeable_state=dirty`. Compare against main: pairwise branch is 379 commits ahead and 3 commits behind; the three main-side commits are the SharedWorker multi-tab feature and its cache/source-contract follow-ups. The main-side delta touches `js/app.js`, `js/bootstrap.js`, `js/sharedworker-inbox-runtime.js`, `index.html`, adds `js/sharedworker-tab-routing.mjs`, and updates verification/tests/docs.
- Pairwise branch has ported the safe bootstrap multi-tab admission behavior and retains surrogate-keyed call locks and its v2 worker-owned Inbox path. Do not blindly transplant the main UUID-keyed tab processor/call-lock implementation. The remaining overlap must be reconciled deliberately and re-tested before merge.
- No production Pages deployment was triggered. The active-app two-device chat/call E2E and final privacy audit remain release gates; the existing push-receipt E2E is not a substitute.


## 58. Two-user harness mismatch identified on reconciled head (2026-12-20)

- Reconciled branch head: `451149fdef2d9ce97c986ba298019ec1440c4c1b`; PR #181 is mergeable with zero commits behind main.
- Chromium startup + pairwise IndexedDB v8 migration smoke passed on this head: [run 50546397941](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50546397941).
- Two-user WebRTC workflow [run 50546402837](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50546402837) failed at the old harness's `waitForContact(page, peerId)` assertion. The harness still searches `.contact-list-item[data-peer="<raw Supabase UUID>"]`, reads legacy `supabase_sequence:<UUID>` metadata, and inspects legacy UUID quarantine records. The active UI now keys contacts as `pairwise:<viewer-specific contact_surrogate>`; this harness is not a valid pairwise v2 E2E test and must be rewritten before its result can be treated as a protocol failure or success.
- Both independent browser contexts booted, established distinct own Auth identities, connected the pairwise SharedWorker and reached Realtime `SUBSCRIBED`. The harness then timed out waiting for a UUID-keyed contact selector. It did not reach chat/call/audio assertions.
- Do not mark active-app chat/call E2E as passed, and do not merge/deploy based on this run. Next release gate is a pairwise-native two-user harness that discovers each side's own surrogate from `pairwise_contacts`, exercises invitation redemption and bidirectional encrypted chat, and verifies the other user's raw Auth UUID is absent from peer-facing IndexedDB/localStorage/network payloads. Call-path E2E must use the same surrogate-keyed path.


## 59. Pairwise-native two-user E2E harness replaces UUID assertions (2026-12-20)

- Replaced the stale UUID-oriented section of `backend/scripts/test-two-user-browser-call.mjs` in commit `f86af3f510d9aaa77d924c8e9e49017ff0b23f61`.
- The harness now discovers each browser's own directional surrogate from the `pairwise_contacts` IndexedDB store, selects `pairwise:<surrogate>` contact cards, checks that the two directional surrogates differ, and uses `pairwise_sequence` rather than legacy `meta/supabase_sequence:<UUID>`.
- Replaced UUID-only baseline/quarantine mutation with bidirectional active-UI encrypted message delivery. Added a privacy assertion that the peer's raw Supabase Auth UUID is absent from each browser's pairwise contact/conversation/call/outbox/sequence/quarantine stores. The existing real WebRTC connection, bidirectional audio RTP, and hangup assertions now run after pairwise chat.
- The workflow file is path-triggered by this script, but no Actions run/status is yet visible for this commit (combined commit status currently empty). Therefore the rewritten harness is not yet verified; do not claim pairwise two-user E2E passed. Existing production-origin push receipt and broader privacy/network payload audit also remain release gates.

## 60. Fix two-user E2E device-registration fixture (2026-12-20)

- Diagnosed run #148: pairwise invitation creation was correctly rejected because `create_pairwise_invitation_v2()` requires a trusted row in `private.device_registrations`. The browser test had mocked both the Render attestation response and the Supabase attestation RPC, so it never created that server-side prerequisite.
- Added a privileged test-fixture insert for the two isolated CI Auth users. The browser attestation handshake and its registration RPC are mocked only to satisfy client startup; the actual invitation RPC remains real and checks the seeded private.device_registrations prerequisite. Push delivery is not under test in this E2E.
- First rerun confirmed the server-side fixture is present but the client handshake mock also needs to return success (the 503 intentionally prevented the UI flow from continuing). Updated the mock accordingly. The next two-user E2E must still prove invitation redemption, bidirectional encrypted chat, UUID isolation, WebRTC connection, bidirectional audio RTP, and hangup before release.


## 61. Pairwise migration merged and deployed (2026-12-20)

- PR #181, “Complete pairwise invitation and surrogate identity migration”, was merged into `main` at `e13e4d4a34a6e45b0edc963ad72b7cdba7ebf505` (2026-12-19 22:47 UTC).
- Current production branch head is `f660e3b6ccbc577aaceb2bd05dff1dd7fa55d485`. GitHub Pages recovery deployment #1648 completed successfully for that exact SHA: build, upload, and Deploy to GitHub Pages all passed. Production URL: https://aiparticles-jpg.github.io/
- Pairwise-native two-user active-app E2E passed in run #199 (`fe26f6fe0b5e5997954d6b84f3fa388ef4e7dce2)): independent Auth users, pairwise invitation/redeem, encrypted messages, WebRTC, bidirectional audio RTP, and hangup. The only changes from that tested app SHA to deployed SHA `f660e3b` were the pairwise push test page cache version and E2E wait/assertion adjustments; no active application protocol code changed in that delta.
- Real pairwise push receipt E2E passed in run #133 on the exact deployed SHA `f660e3b`. Browser module syntax check #1481 also passed on that SHA.
- The IndexedDB v7-to-v8 additive migration and isolation test passed in run #153 before that run's separate UI-harness assertion failed on an intermediate invitation status. The harness status bug was subsequently fixed; do not interpret the run's overall failure as a local-store migration failure.
- Live Supabase additive v2 migration and rollback smoke were verified earlier: pairwise create/redeem/replay rejection, idempotent message submission, recipient Inbox fetch/cursor, and private Realtime authorization passed. Legacy UUID tables and records were preserved; rollback left the legacy invitation/message counts unchanged.
- Operational cutover is complete and deployed. Legacy data is intentionally retained, not deleted. Contacts that could not be mapped to a pairwise identity remain legacy-only and require a fresh pairwise invitation; do not silently route them through the old UUID protocol.
- Remaining hardening item, not a blocker to the deployed pairwise path: perform a broader production network-payload privacy audit beyond the existing browser-storage assertions and real push receipt E2E. No claim is made that every historical legacy record has been migrated or that legacy tables have been removed.


## 62. Legacy UUID database schema removed (2026-12-20)

- Applied Supabase migration `20261220125557_pairwise_only_schema_cleanup` to project `voicelink`.
- Moved the 22 canonical contact-pair rows from `public.links` to server-only `private.pairwise_contacts`; updated active pairwise contact, Inbox, push-permission and local-contact mapping RPCs to use the private table.
- Pairwise invitation issuance now stores token hashes only in `private.pairwise_invitation_bindings`; redemption atomically claims that binding. The legacy `public.invitations` table (20 rows) was dropped. Old invitation RPCs were removed, so old invitation tokens cannot be redeemed through the new v2 endpoint.
- Dropped legacy `public.messages` (655 rows), `public.recipient_counters` (19 rows), and old UUID messaging/invitation RPCs including `submit_message`, `create_invitation`, `create_invitation_v1`, `redeem_invitation_v1`, and `get_pairwise_contacts_v1`.
- Verified after migration: old public tables `invitations`, `links`, `messages`, and `recipient_counters` are absent; `private.pairwise_contacts` retains all 22 contact pairs; `private.pairwise_inbox_messages` retains all 88 new Inbox rows; two device registrations remain.
- `public.diagnostic_sessions` is retained because it is diagnostics, not the legacy messaging protocol. `map_legacy_pairwise_contacts_v1` is temporarily retained as a narrow local-browser migration bridge: it maps residual UUID-keyed local contact records against the new private pairwise contacts and does not accept invitations or send messages. Remove it only after local legacy contact migration is no longer needed.
- Post-cleanup transactional smoke test passed and rolled back its temporary invitation/link writes: active pairwise contact lookup, push-permission lookup, Inbox fetch/cursor, new invitation creation into the private binding table, one-time redemption into the private contact table, and returned surrogate/context/hash validation.
- Historical note: `private.push_permissions` previously had zero rows. It was subsequently dropped entirely in the local-only architecture correction; there is no longer a missing-table-data issue to resolve.


## 63. Pairwise push permissions are browser-local only (2026-12-20)

- Corrected the earlier implementation decision: a permanent `private.push_permissions` table is not part of the intended protocol. The browser that owns a directional permission stores its opaque AEAD ciphertext in its own IndexedDB `pairwise_contacts.permission_ciphertext` field.
- `issue-push-permissions` now derives the two registered devices' routing material server-side, encrypts the current caller's direction, and returns only that caller's opaque ciphertext. It does not persist either direction. The peer obtains its own reverse-direction ciphertext independently from its own browser session.
- The app saves the returned ciphertext through `savePairwisePushPermission`; activation/registration retries issuance only for local contacts that lack a local ciphertext. Sending uses the local contact record and does not fetch permissions from Supabase.
- Dropped `private.push_permissions`, `get_my_push_permissions_v1()`, and `store_pair_push_permissions_v1(...)`. The server-only pair-material and key RPCs remain because the issuer still needs to derive the destination Subscription ID and encrypt the capability for Render. Render still decrypts and validates the capability; it does not query Supabase during push delivery.
- Consequence: deleting/loss of a browser's IndexedDB also loses its locally held push capabilities. This is intentional; no server-side recovery copy is maintained. The browser can obtain a new capability only while it still has its authenticated identity, the pairwise contact, and both device registrations available.
- This change removes the database table and server-side retrieval path; verify Edge Function deployment, browser syntax/CI, and live two-device issuance + push before calling the operational migration complete.


## 64. Documentation aligned with browser-local push capabilities (2026-12-20)

- Updated the current architecture sections in `INVITATION-PACKAGE-REDESIGN.md`: each browser receives only its own directional encrypted capability and stores it in IndexedDB; Supabase stores device-registration/routing material but no permission ciphertext; Render decrypts the caller-supplied local capability without a database lookup.
- Marked the 2026-12-17 server-storage implementation and 2026-12-19 E2E checkpoints as historical evidence for the superseded design, not as current architecture validation.
- Updated this migration plan's current status, security boundaries, and historical checkpoints to distinguish the former table/readback design from the current local-only model.
- Marked the top-level `ARCHITECTURE.md` as a historical pre-pairwise baseline and linked the two current architecture documents, so its old UUID/Subscription-ID contact-package description is not mistaken for the active protocol.
- No runtime code or database changes are made by this documentation-only checkpoint.


## 65. Invitation-scoped Subscription ID custody — mandatory architecture correction (2026-12-20)

This section supersedes the device-registration persistence and re-issuance assumptions in section 64 and 12.18 wherever they conflict.

- A browser retains its own OneSignal Subscription ID locally. No browser may obtain another browser's Subscription ID in plaintext.
- Supabase may hold a Subscription ID only as authenticated ciphertext attached to one specific, unredeemed invitation, solely so the invitation redemption flow can create the recipient's opaque push capability. There is no persistent device-registration or routing directory.
- Both Supabase Edge Functions and Render are trusted decryptors and may use the shared AES-256-GCM service key. Browsers never possess that key and cannot decrypt either an invitation's stored Subscription ID ciphertext or a push capability.
- The invitation-scoped ciphertext is consumed atomically on successful redemption and deleted from Supabase as part of that redemption. It must not be copied to another table, retained for retries/readback, or used for post-redemption permission refresh.
- After redemption, the peer's Subscription ID exists for the receiving browser only inside its opaque Render capability, stored locally in IndexedDB. Render decrypts it only when validating/delivering a push. Supabase must not retain the raw ID or an encrypted copy after redemption.
- The current live schema violates this rule: `private.device_registrations.subscription_id` stores plaintext UUIDs, and `private.device_registration_nonces.subscription_id` also stores plaintext UUIDs. The live `register_device_attestation(text)` function verifies a signed attestation and writes both records. The live `get_push_permission_pair_material_v1(...)` returns both plaintext IDs to the Edge Function. All three paths must be removed/replaced as one coordinated migration.
- The current `create_pairwise_invitation_v2()` does not attach any Subscription ID ciphertext to an invitation, and `redeem_pairwise_invitation_v2(text)` does not consume such ciphertext. The active browser currently calls `issue-push-permissions` after contact creation and can refresh capabilities later from persistent device registrations; that lifecycle is incompatible and must be replaced.
- The internal `realtime.subscription.subscription_id` column is Supabase Realtime infrastructure, not a VoiceLink OneSignal Subscription ID; it is outside this application data rule.
- Do not remove the current registration tables/functions until the invitation-scoped creation and redemption flow, including delivery of the reverse-direction capability to the inviter, is implemented and tested. Preserve the existing active pairwise contact/message/call state during the transition.

Audit status at this checkpoint: live database and current GitHub main sources inspected; implementation has not yet been changed. Required gates: schema audit finds no VoiceLink Subscription ID column outside invitation-scoped encrypted data; atomic one-time redemption deletes the ciphertext; no browser bundle or API response exposes a peer ID or service key; two-browser bidirectional push E2E passes; Render and Edge Function deployments match the new protocol.


## 66. Remove device-registration nonce mechanism (2026-12-20)

The obsolete `private.device_registration_nonces` replay table and nonce payload field have been removed.

- Applied Supabase migration: `20261220170000_remove_device_registration_nonces.sql`.
- Dropped `private.device_registration_nonces`.
- Updated `public.register_device_attestation(text)` to validate the signed payload without a nonce and without any nonce-table read/write.
- Updated `backend/device-registration.js` so Render no longer generates or signs a nonce.
- Kept HMAC signature validation, authenticated-user binding, Subscription ID validation, and the five-minute attestation age check.
- Verified live DB: `to_regclass('private.device_registration_nonces')` returns NULL; current RPC definition contains no nonce reference.

This removes only the replay-nonce mechanism. It does not by itself complete the invitation-scoped Subscription ID migration or remove the legacy `private.device_registrations` table and registration RPC; those remain separate migration work and must be retired when the invitation-scoped flow replaces them.


## 67. Pairwise invitation creation does not require device registration (2026-12-20)

- Removed the `private.device_registrations` existence check from `public.create_pairwise_invitation_v2()`.
- Creating an invitation now requires only a valid anonymous Supabase Auth identity. It generates a cryptographically random one-time invitation secret and stores only its hash in `private.pairwise_invitation_bindings`.
- This change does not register a device, read or store a OneSignal Subscription ID, or weaken the one-time invitation claim.
- The redemption-side device-registration check and the existing push-permission issuer still depend on `private.device_registrations`; they are separate remaining dependencies and are not represented as removed by this change.
- Applied live migration: `20261220142024_pairwise_invitation_no_device_registration.sql`.


## 68. Device registration removal (2026-12-20)

- Dropped `private.device_registrations` from the live Supabase project. Its two plaintext Subscription IDs were removed with the table.
- Dropped `public.register_device_attestation(text)`, `public.get_push_permission_pair_material_v1(uuid,text)`, and the obsolete service-key lookup RPC.
- Pairwise invitation redemption no longer checks device registration. The invitation binding has a nullable `owner_subscription_ciphertext` slot for the agreed temporary invitation-scoped encrypted value; the invitation package remains unchanged.
- Removed the browser registration client, Render `/v1/register-device` route, backend attestation module, recurring `issue-push-permissions` client API, and old Edge Function implementation. The deployed `issue-push-permissions` endpoint now returns HTTP 410.
- Existing local opaque push capabilities remain usable through Render `/v2/push`; the app no longer tries to refresh or re-issue them from a device registry.
- Live verification: `to_regclass('private.device_registrations')` is NULL; the registration and pair-material RPCs are absent; invitation binding ciphertext column exists; invitation table currently has 0 rows.
- **Not yet complete:** encrypted Subscription ID handoff on invitation creation/redemption and the reverse handoff in the first pairwise message are not yet wired end-to-end. New contacts therefore do not automatically acquire fresh push capabilities through the new two-way exchange. Do not mark the push migration complete until both handoffs and real two-browser tests pass.


## 69. One-time encrypted invitation push bootstrap (2026-12-20)

Implemented and deployed the first direction of the one-time capability exchange.

- Invitation creation now calls the trusted `create-pairwise-invitation` Edge Function. The browser supplies its own optional OneSignal Subscription ID only to that function; invitation creation proceeds when the ID is absent or unavailable.
- The Edge Function authenticates the anonymous Supabase user, encrypts the optional ID with the existing Vault AES-256-GCM key, and calls a service-role-only RPC. The browser receives only the one-time invitation package.
- Redemption now calls `redeem-pairwise-invitation`. The service RPC locks and claims the invitation, captures its ciphertext, clears the ciphertext in the same transaction, and creates the pairwise link. The Edge Function decrypts the creator's ID and returns only an opaque directional Render capability to the redeemer.
- The browser stores that capability in the existing local pairwise contact record. No Subscription ID or shared service key is returned to browser code.
- Restored the Vault key lookup only for `service_role`; service-only RPCs create and redeem the invitation. Direct browser grants on the previous invitation RPCs are revoked.
- Updated client tests and removed stale deleted-device-registration entries from the syntax workflow.

Live DB verification: `private.device_registrations` is absent; service-only RPCs exist; no public/anon/authenticated grants exist for the new service RPCs; no outstanding invitation ciphertexts or invitation rows existed at verification time.

**Still incomplete:** reverse direction (redeemer Subscription ID returned to the creator through the first pairwise message), full two-browser end-to-end push test, and confirmation that the latest Pages build and CI suite pass. Do not treat push migration as complete until those pass.


## 70. Reverse one-time push bootstrap through the first pairwise message (2026-12-20)

Implemented the reverse direction using the first normal pairwise Inbox message, without creating a device registry or a permanent Subscription ID store.

- When a local contact has not yet sent its own push bootstrap, the app obtains the already-available OneSignal Subscription ID without prompting for notification permission.
- The SharedWorker submits the normal pairwise E2EE message and the sender's Subscription ID to the trusted `submit-pairwise-push-bootstrap` Edge Function. The Edge Function validates the anonymous Supabase session, encrypts the ID with the existing Vault AES-256-GCM key, and calls a service-role-only RPC to insert the ordinary E2EE Inbox envelope plus the separate service-encrypted bootstrap envelope atomically.
- The browser never receives the service key or plaintext peer Subscription ID. The encrypted bootstrap is stored only on the corresponding Inbox message.
- The recipient's SharedWorker sees a boolean bootstrap marker in the sanitized Inbox row and calls `consume-pairwise-push-bootstrap`. The Edge Function atomically consumes and clears the ciphertext, decrypts it server-side, creates a directional Render push capability, and returns only that opaque capability.
- The recipient stores the capability in the existing local pairwise contact record. The sender separately records locally that its own bootstrap was sent; this is deliberately distinct from the peer capability it has received.
- A failed consume does not advance the durable Inbox cursor, allowing recovery to retry. Message IDs and sender sequences remain decimal strings across Edge requests to avoid precision loss.

Live DB verification: new service-only submit/consume RPCs and the updated fetch RPC exist; the temporary ciphertext column exists; `private.device_registrations` remains absent. The new Edge Functions are active.

**Remaining verification:** automated syntax/contract workflows and real two-browser push exchange must pass before declaring the reverse direction fully validated. The service-encrypted bootstrap ciphertext is cleared on consumption; no persistent Subscription ID registry was added.


Validation update (2026-12-20): the latest browser module syntax/contract workflow completed successfully after the reverse bootstrap wiring and cache-bust changes. Live SQL checks confirm the corrected consume RPC returns the sender surrogate from the recipient's perspective, exposes no execute grants to browser roles, and remains service-role-only. GitHub Pages build succeeded; its deploy job is still queued. A real two-browser reverse push exchange has not yet been observed, so the end-to-end behavior remains pending device validation.


Directional binding correction (2026-12-20): both capability directions now bind `allowed_sender_user_id` to the browser that will actually call Render, not the owner of the Subscription ID. Invitation redemption authorizes the redeemer and derives that redeemer's surrogate from the creator's view. Reverse bootstrap authorizes the message recipient and derives that recipient's surrogate from the message sender's view. Both service RPCs expose the necessary direction-specific surrogate; browser roles have no execute grants.


Final validation update (2026-12-20): the GitHub Actions **VoiceLink pairwise push receipt end-to-end** workflow passed on commit `2663e2525c0c41cf8280d24c17eed084e9f8143a`. That harness now exercises first-message bootstrap in both directions, bidirectional push delivery, and local-delete suppression. The browser module syntax/contract workflow and GitHub Pages deployment also passed on commit `6acd524852e89da9a1a59cb5f78fb3df9fcdbc45`. The latest repeat of the pairwise E2E workflow is running separately.


End-to-end completion checkpoint (2026-12-20): the production pairwise push receipt workflow passed on commit `233a73148cc9e1b64fe666ffe85bd49d7c3c14e1`. Two independent anonymous browser contexts enabled OneSignal, created/redeemed a real invitation, and verified both directions. The redeemer received the creator's capability during redemption. The creator then sent the first ordinary pairwise message carrying the redeemer's Subscription ID only in the service-encrypted bootstrap envelope; the redeemer consumed it and stored the returned opaque capability locally. Both real push deliveries were received and journaled by the Service Worker. The test also verified local-contact deletion suppresses display and refresh restores the stable surrogate/capability. Temporary Auth users were removed. GitHub Pages recovery deployment for the same commit succeeded. Render remains on the live backend deployment; no backend change was required for this reverse exchange.


## 71. Invitation bindings are anonymous one-time claims (2026-12-20)

- Removed `redeemer_id` and `redeemed_at` from `private.pairwise_invitation_bindings`. The table now contains only `token_hash`, `owner_id`, `created_at`, and the optional `owner_subscription_ciphertext` needed for the one-time push bootstrap.
- Successful redemption locks the invitation row, reads the owner's temporary ciphertext, deletes the invitation row, and creates the contact pair in the same database transaction. A second redemption fails because the binding no longer exists.
- The invitation token hash needed by the existing pairwise contact-key flow is moved onto `private.pairwise_contacts.invitation_key_hash`; it is not retained in an invitation or redemption-history row.
- Updated `get_pairwise_contacts_v2()` to read the hash from the contact pair, not the invitation binding.
- Removed the obsolete `create_pairwise_invitation_v2()` and `redeem_pairwise_invitation_v2(text)` RPC wrappers. Active clients use the trusted Edge Functions and service-role RPCs.
- Updated the SQL integration test and JavaScript contract test to assert invitation-row deletion, replay rejection, contact hash retention, and absence of redeemer metadata. The live SQL integration test ran successfully and rolled back its temporary contact/invitation writes.
- Migration filenames are aligned with the live Supabase migration history: `20261220161745_pairwise_invitation_ephemeral_redemption_v1` and `20261220161945_remove_obsolete_pairwise_invitation_v2_wrappers`.
- Live Supabase verification: the binding table has exactly four columns listed above; the contact-linked Realtime trigger is attached to `private.pairwise_contacts`; the old v2 wrappers are absent. Existing anonymous Auth identities remain intact.

## 72. Final push-permission architecture — current source of truth (2026-12-20)

This section supersedes the earlier device-registration, recurring issuance, and separate bootstrap endpoint checkpoints (sections 63–70) wherever they differ.

- The active Supabase Edge Function set for this flow is exactly: `create-pairwise-invitation`, `redeem-pairwise-invitation`, and `submit-pairwise-message`.
- Invitation creation does not require device registration or notification permission. The creator's own OneSignal Subscription ID is optional. If supplied, the Edge Function encrypts it and stores the ciphertext only on the one-time invitation binding.
- Successful redemption atomically consumes and deletes the invitation ciphertext. The redemption Edge Function decrypts it in the trusted server environment and returns the redeemer's opaque Render push capability. The invitation binding does not retain a redeemer ID.
- The reverse capability is carried by the first ordinary pairwise message. The submit Edge Function encrypts the sender's own Subscription ID and attaches the opaque `push_permission_ciphertext` as metadata inside the existing JSONB `payload`. No separate bootstrap endpoint, bootstrap column, consume RPC, or bootstrap marker is used.
- The E2EE envelope remains client-encrypted and client-decrypted. Supabase and Render may decrypt the separate push-routing ciphertext; browsers cannot.
- Browsers persist only opaque permission ciphertext locally. Render decrypts it when handling `/v2/push`. No device-registration directory or persistent push-permission table exists.
- `issue-push-permissions`, `consume-pairwise-push-bootstrap`, and `submit-pairwise-push-bootstrap` are retired HTTP 410 endpoints with no source files or active call sites in the repository. Their Supabase registry entries remain pending physical deletion.
- Do not reintroduce a standalone permission issuance/consumption flow or a second storage channel for reverse-direction permission metadata.


## 73. Extensible one-time invitation payload envelope (2026-12-20)

- Replaced the invitation-specific `owner_subscription_ciphertext` column with `invitation_payload jsonb` on `private.pairwise_invitation_bindings`.
- The column is a JSON object envelope with a default of `{}`. Its serialized representation is limited to 128 characters by a database CHECK constraint.
- The current field is `push_subscription_ciphertext`, containing the same server-encrypted Subscription ID ciphertext. Future invitation-scoped metadata can be added as additional object properties within the existing size limit, without adding database columns.
- Invitation creation now calls `create_pairwise_invitation_with_payload_v1`; redemption calls `redeem_pairwise_invitation_for_service_v2`, which returns the opaque JSON envelope to the trusted Edge Function. The Edge Function reads only the known push field and ignores unrelated future fields.
- The one-time lifecycle is unchanged: the entire invitation row and its payload are deleted atomically on redemption. No redeemer ID or post-redemption payload copy is stored.
- The current 128-character limit is intentional and can be raised later with a constraint migration if the envelope needs to grow.


## 74. Random 64-bit directional contact aliases and contact reset (2026-12-22)

- Replaced invitation-derived 256-bit contact aliases with two independent server-generated random 64-bit values (16 lowercase hexadecimal characters) per newly created pair.
- The values are generated with `extensions.gen_random_bytes(8)` only when a permanent pair row is first inserted. Reissued invitations reuse both stored directional aliases.
- Invitation preview returns the existing alias for an existing pair and `null` for a pair not yet created; preview never predicts a random alias.
- Redemption reads and decrypts the one-time invitation payload before consuming it, then atomically redeems the invitation and returns the new directional aliases. The Edge Function creates the push permission afterward using the returned owner-view alias.
- Added `invitation_key_hash` (SHA-256 of the original invitation secret) to the permanent pair row. The authenticated contact-list RPC returns this hash. Both sides retain the original invitation ID locally when issuing or redeeming it; either side can match that ID's hash to the pair row and recover the E2EE secret after deleting the local contact. The hash does not reveal the invitation secret.
- Removed `created_at` from `private.pairwise_contacts`; it is not part of contact identity or protocol state.
- Reset all existing pairwise contact rows. This intentionally invalidates old contact aliases and requires users to add those contacts again. Supabase Auth identities remain unchanged; existing Inbox messages were absent at reset time.
- IndexedDB schema v11 clears local contact, conversation, call-history, outbox, sequence, and pending-Inbox stores. Issued invitation records are retained for secret recovery on newly established pairs.
- E2EE message encryption is unchanged: clients encrypt/decrypt, and Supabase transports ciphertext.


## 75. End-to-end alignment for random 64-bit aliases (2026-12-22)

The first live two-browser run exposed stale 256-bit alias validators that had not been included in the initial schema/client cutover. They were corrected before declaring the migration complete:

- `js/pairwise-inbox-client-v2.mjs` now accepts only 16-character lowercase hexadecimal contact aliases.
- `js/pairwise-sharedworker-inbox-v2.mjs` and the SharedWorker sender-head diagnostics use the same 16-character format.
- `supabase/functions/submit-pairwise-message/index.ts` validates the 16-character alias before resolving and submitting an encrypted Inbox message; the updated Edge Function is active.
- The SharedWorker, Inbox client, and E2E page cache keys were bumped so deployed clients do not reuse the old 64-character validators.
- Backend push-permission validation and the Service Worker already used the 16-character format and were checked against the same contract.

Verification after these corrections:

- Live Supabase schema inspection confirms `private.pairwise_contacts` contains only `user_a`, `user_b`, the two directional surrogate columns, and `invitation_key_hash`; `created_at` is absent. The reset left zero pair rows and zero pairwise Inbox messages.
- The transactional SQL integration test passed against live Supabase. It checked random 16-hex directional aliases, independent directional values, SHA-256 invitation hash retention, one-time invitation deletion, and stable aliases on repeat invitation redemption; its test writes were rolled back.
- The full repository regression workflow passed: 307 tests, including the contact-import browser scenarios.
- Browser module syntax validation and GitHub Pages deployment passed.
- The real two-browser push-receipt E2E passed. Both anonymous sessions created/redeemed a pair, exchanged the reverse push bootstrap through the first ordinary message, delivered pushes in both directions, verified local-delete suppression, and restored the same alias and permission after refresh.

No old contact rows or old local contact records are migrated. Users must add contacts again; this is the explicitly accepted reset boundary.

## Pairwise contact-linked message moved into encrypted Inbox — 2026-12-22 (backend and client deployed)

- Agreed event contract: the ordinary encrypted pairwise message has type `PAIRWISE_CONTACT_LINKED`; its body contains exactly one field, `invitation_id`. No sender surrogate, UUID, role bit, or other application data is placed in that body.
- The event is sent through the existing SharedWorker outbound message path (`publishPairwiseTypedMessageInWorker` → `queueAndSubmitPairwiseMessageV2` → `submit_pairwise_message_v1`) only after `savePairwiseContact` succeeds in the explicit contact Add/Update action. A failed local save never sends the event.
- The standalone Supabase Realtime `PAIRWISE_CONTACT_LINKED` Broadcast and redemption-time SQL send are removed. Realtime remains subscribed only to `INSERT` notifications for durable Inbox rows; those notifications are transport wake-ups, not application messages.
- On the receiving device, the Inbox row's `sender_surrogate` identifies the local contact alias. For an unknown sender, the SharedWorker tries the device's locally stored issued invitation secrets with both valid canonical roles; AES-GCM authentication selects the matching secret/role. It accepts only a decrypted `PAIRWISE_CONTACT_LINKED` message whose body contains only a locally known `invitation_id`.
- Inbox rows from an unknown sender are retained in the pending queue rather than discarded. If earlier messages precede the link event, they can be processed in sender-sequence order after the event creates the local contact record.
- Repeat invitation redemption preserves an existing local pair's original E2EE shared secret and canonical role. The server redemption result now reports only whether the pair was newly created and the redeemer's canonical role; a new pair uses the invitation ID as its initial shared secret. A repeat redemption with no local existing secret still fails closed.
- The obsolete server contact-list/hash restoration path is removed: `get_pairwise_contacts_v2` and `private.pairwise_contacts.invitation_key_hash` are dropped, and stale local hash properties are cleaned from IndexedDB. Contact identity is matched by the exact local shared secret for a previously consumed invitation or by the non-consuming invitation preview's directional surrogate for a re-issued invitation.
- `PAIRWISE_CONTACT_LINKED` may still appear as a local SharedWorker-to-tab UI notification after Inbox processing; it is not a Supabase Realtime Broadcast.
- Branch: `pairwise-contact-linked-inbox-20261222`. Supabase migration `20261222002915` is applied and Edge Function version 18 is active. The client was merged to `main` in commit `087a19a` and Pages deployment completed successfully at `https://aiparticles-jpg.github.io/`. The dedicated two-user WebRTC E2E workflow remains under verification.
- Process rule: changes to database schema, protocol semantics, or application functionality require explicit agreement before implementation. A proposal or discussion alone is not authorization to make those changes.
