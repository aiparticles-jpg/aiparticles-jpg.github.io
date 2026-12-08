# VoiceLink multi-tab architecture: SharedWorker coordinator

**Decision record:** 2026-12-07  
**Status:** architecture direction agreed; isolated browser primitives test passed in Firefox Android; production implementation not started.

## Goal

Allow VoiceLink to be open in multiple tabs of the same browser while preventing the same contact conversation from being open in more than one tab. Different contacts may be open in different tabs. Shared messaging infrastructure must not be independently duplicated by each UI tab.

## Confirmed by the isolated Firefox test

The page `/sharedworker-test.html` was opened in two Firefox tabs on the same browser/device.

- Both tabs reported the same SharedWorker instance ID: `23059f71-618d-44e7-b24f-cc9888160444`.
- Both tabs were visible to the worker (two connected tabs).
- Messages sent from either tab were received in both tabs, including the sender.
- A Web Lock held for `contact-A` in one tab caused the other tab's attempt for the same lock to report `LOCK BUSY`.
- Locks for `contact-B` and `contact-C` could be acquired and released independently.

This confirms the browser primitives work in this test on Firefox. It does **not** yet prove that Supabase Auth, Realtime, IndexedDB processing, E2EE, Push recovery, or VoiceLink's call/signaling lifecycle can safely be moved behind a SharedWorker.

## Target responsibilities

- **SharedWorker:** candidate owner of shared application services and, subject to the authentication/session spike, the single Supabase Realtime inbox subscription and serialized inbox processing. It coordinates connected tabs through per-tab MessagePorts.
- **Web Locks:** one exclusive lock per stable contact identity (Supabase Auth UUID, not the editable contact name). A tab holds the lock while that conversation is open and releases it on close/navigation/unload. Different contacts remain independently available.
- **BroadcastChannel:** optional auxiliary tab-to-tab notifications only. It is not the source of truth and must not become a second message-processing path.
- **Service Worker / OneSignal:** retain the existing Push-notification and wake/recovery role. Do not turn the Service Worker into a permanently running message broker or replace the existing `OneSignalSDKWorker.js`.
- **UI tabs:** render their own screens and send explicit commands to the shared service. UI-only operations (DOM updates, focus, navigation, rendering) remain in the owning tab.

## Invariants that must not change

1. Supabase Anonymous Auth UUID remains the canonical VoiceLink `user_id`.
2. Existing contacts, invitation grants, E2EE key rotation and AES-GCM envelopes remain intact.
3. Supabase `messages` inbox remains durable truth. Realtime is a wake-up/delivery signal; recovery reads durable rows.
4. `recipient_seq` remains monotonic and must never be advanced past a row that has not been safely processed or quarantined.
5. One inbox row must not cause duplicate side effects when several tabs are open, Realtime and recovery overlap, or a worker restarts.
6. Existing outbox ordering, deduplication, retries, and per-recipient locks must remain correct.
7. Push notification behavior and notification-click routing must continue to work.
8. No secrets, raw invitation tokens, private keys, access tokens, or message plaintext may be written to diagnostic logs or broadcast indiscriminately to tabs.

## Current-code findings (baseline before implementation)

- `js/bootstrap.js` currently acquires one origin-wide Web Lock named `voicelink-app-instance-v1`. If held, a second tab is rejected before `app.js` loads. This is the global restriction to replace only after the new coordination path is proven.
- `js/app.js` initializes Supabase Auth, local contact migration, pending invitation redemption, outbox flush, and `startSupabaseInbox()` during each application startup. Today each allowed app instance therefore owns its own startup and inbox path.
- Inbox serialization currently uses `createSerialTaskQueue()` in the page's `app.js` module. This queue is local to one JavaScript realm; it does not serialize work across independent tabs.
- `js/supabase-client.js` obtains the Supabase SDK from the page global `globalThis.supabase` and configures Auth persistence through browser `localStorage` using storage key `voicelink-supabase-auth-v1`. A SharedWorker has no `window` or `localStorage`; this is an explicit design blocker to resolve, not something to work around by creating a second anonymous identity.
- `js/local-store.js` uses IndexedDB database `voicelink-local` (schema version 6), with contacts, conversation, outbox, quarantine, and metadata/cursor stores. IndexedDB is available to workers, but the existing module must be checked for worker-safe assumptions and concurrent transaction semantics.
- `js/supabase-client.js` contains the Supabase Realtime subscription and durable inbox fetch/decrypt helpers. The page-level inbox processing in `app.js` also has UI-facing side effects, so it cannot simply be imported wholesale into a worker.
- `OneSignalSDKWorker.js` is the existing push worker and must remain untouched by this migration.

## Staged implementation plan

### Stage 0 — record and baseline (current)

- Record this architecture decision.
- Keep the isolated SharedWorker test page and worker separate from the production application.
- Do not change the production bootstrap, app, Supabase schema, or Service Worker yet.

### Stage 1 — extract a worker-safe protocol/service core

- Map inbox row validation, decrypt/key selection, sequence/cursor rules, quarantine, deduplication, outbox, and invitation operations.
- Separate protocol/storage work from DOM, screen navigation, and UI rendering.
- Identify every dependency on `window`, `document`, `localStorage`, timers, and page-only globals.
- Define a narrow typed message protocol between tabs and the worker (connect/ready, request/response IDs, command, event, error, disconnect).
- Define worker restart and port reconnect behavior; tabs must be able to reattach and request current service state.

### Stage 2 — authentication and storage spike (isolated test only)

- Prove how the existing anonymous Supabase session can be reused without creating a new UUID or exposing tokens in messages/logs.
- Evaluate Supabase SDK loading in SharedWorker and a worker-compatible Auth storage adapter. Do not silently switch the Auth storage key or migrate session storage until persistence and recovery are proven.
- Verify the worker can open the existing IndexedDB database and safely read/write the existing stores.
- Test token refresh, page reload, worker restart, and two-tab startup.
- No production app changes in this stage.

### Stage 3 — single-owner inbox spike

- In an isolated test, connect one SharedWorker to Supabase Realtime for the authenticated UUID.
- Route Realtime notifications and durable recovery through one serial queue.
- Test duplicate Realtime deliveries, overlapping recovery, worker termination/restart, offline/online transitions, and Push-triggered recovery.
- Verify cursor progression and quarantine behavior against the existing protocol; no database schema changes unless a separately reviewed requirement proves one is necessary.

### Stage 4 — per-chat locks and UI command routing

- Replace the origin-wide startup lock with per-contact locks only after the shared service is reliable.
- Lock names use normalized Supabase contact UUIDs, not local names.
- A tab that cannot acquire a contact lock must not open that conversation; it may still show other screens and other contacts.
- Release locks deterministically on navigation/close and recover safely after tab termination.
- Route chat actions to the shared service; return UI events only to the owning tab.

### Stage 5 — rollout and regression

- Test Firefox Android first, then Chrome Android and desktop browsers.
- Verify calls, incoming-call overlays, Push click handling, contacts, invitation redemption, text delivery receipts, E2EE rotation/recovery, offline recovery, and multi-tab scenarios.
- Remove the global lock only in the final integrated change, with a tested fallback for browsers without SharedWorker.
- Keep the production app on the current single-tab behavior until the rollout passes.

## Immediate next task

Complete a focused dependency map of `app.js` inbox processing and `supabase-client.js` Auth/Realtime initialization. Then design and implement a separate Stage 2 authentication/storage spike. Do not start moving production code before that spike passes.

## Explicit non-goals

- Do not move Push handling into SharedWorker.
- Do not change the Supabase schema or inbox protocol merely to support multiple tabs.
- Do not duplicate Auth sessions or create one Supabase identity per tab.
- Do not allow two tabs to process the same inbox record independently.
- Do not rewrite WebRTC/call signaling as part of this work unless the dependency map shows a specific requirement.


## Stage 1 dependency-map findings — 2026-12-07

### Startup ownership

`initializeApp()` currently performs all of the following in the page:
1. obtains the Supabase Anonymous Auth identity;
2. migrates the local contact book to that UUID;
3. redeems pending invitations and flushes pending outboxes;
4. refreshes contact UI;
5. subscribes the user to push/signaling;
6. starts the Supabase inbox Realtime subscription;
7. initializes OneSignal and reports push state to the page.

This startup is not yet separable as one worker entry point: several steps are explicitly UI- or page-bound.

### Inbox processing boundaries

The current inbox path is:
- `subscribeSupabaseInbox()` receives private Realtime broadcast rows in `js/supabase-client.js`;
- the page callback passes each row to `enqueueSupabaseInboxRecord()`;
- `createSerialTaskQueue()` serializes tasks only inside that page's JavaScript realm;
- `processSupabaseInboxRecord()` validates `recipient_seq`, resolves contacts/invitation secrets, decrypts AES-GCM envelopes, validates sender sequence, handles key recovery, updates contact/invitation state, routes protocol messages through `state.secure.handleSupabaseEnvelope()`, and advances durable cursors;
- `recoverSupabaseInbox()` fetches durable rows after the saved cursor and feeds them into the same page-local queue.

The global startup lock currently prevents a second page from running this whole path concurrently. Removing that lock before a single shared queue/owner exists would allow two independent queues to race on the same IndexedDB cursor and protocol side effects. The monotonic cursor write alone is not a substitute for cross-tab serialization: processing includes side effects that occur before the cursor is advanced.

### UI coupling that must be removed from the worker core

The inbox processor directly calls `refreshContactOptions()` when it creates a contact, accesses the page's mutable `state.secure`, and calls `state.secure.handleSupabaseEnvelope()` for call/control/text/receipt/rotation events. These operations need a split:
- worker-safe domain processing and durable storage;
- explicit events/commands delivered to the relevant page;
- page-owned rendering, focus, navigation, and active-call UI.

Some incoming events are not merely chat updates (for example hello/answer/cancel/reject and key rotation). Their routing and call lifecycle must be specified before deciding whether the worker owns only inbox transport/ordering or a larger protocol service.

### Auth and SDK boundary

The current Supabase client is created from `globalThis.supabase.createClient`, supplied by the Supabase JS browser CDN script in `index.html`. Auth persistence is configured with `persistSession: true` and storage key `voicelink-supabase-auth-v1`, which uses the browser's localStorage by default. SharedWorker does not have `window.localStorage` and does not automatically inherit the page's global Supabase SDK.

Therefore the Stage 2 spike must explicitly test SDK loading and session continuity. Candidate approaches (not yet selected):
- load the SDK in a module SharedWorker and provide a worker-compatible persistent Auth storage adapter backed by the existing IndexedDB;
- keep the existing page Auth owner and securely hand the current session to the worker, with a tested refresh/owner-loss strategy.

Do not create a second anonymous session, change the storage key, or persist/move refresh tokens until the existing session lifecycle and migration behavior are proven. Tokens must never be included in diagnostic output or BroadcastChannel messages.

### Current implementation safety conclusion

**Do not remove `voicelink-app-instance-v1` yet.** It currently prevents two page-local inbox processors and two page-local protocol state machines from racing. The Firefox primitive test proves SharedWorker and per-contact Web Locks are available, but production multi-tab enablement depends on first establishing one authoritative inbox queue and a safe Auth/session strategy.


## Stage 2 preparation — current platform documentation reviewed

- Supabase JS documentation explicitly supports a custom Auth `storage` adapter for environments without `localStorage`. This makes an IndexedDB-backed worker storage adapter technically plausible, but does not itself solve safe migration of the already-existing page session.
- MDN documents module workers, including module imports from the worker entry point. A module SharedWorker is therefore a candidate for loading a modular Supabase SDK, subject to the CDN/module compatibility test in the target browsers.
- The current production page loads `@supabase/supabase-js@2` as a browser-global script without an exact minor/patch pin. The worker spike must not silently introduce a different SDK version. SDK version alignment and a deliberate pinning strategy are prerequisites to production adoption.
- The Supabase changelog was reviewed for current Auth/Realtime/JS breaking changes. No item found in the current results changes the custom-storage or module-worker approach directly; this is not a substitute for pinning and testing the exact SDK version selected.

References:
- Supabase JS Auth storage behavior: https://supabase.com/docs/reference/javascript/auth
- Supabase JS client initialization options: https://supabase.com/docs/reference/javascript/initializing
- Supabase JS/Auth storage adapter types: https://github.com/supabase/auth-js/blob/master/src/lib/types.ts
- Supabase changelog / breaking changes: https://supabase.com/changelog?types=breaking-change
- MDN modules in workers: https://developer.mozilla.org/en-US/docs/Web/JavaScript/Guide/Modules/Modules_on_the_web
- MDN SharedWorker constructor: https://developer.mozilla.org/en-US/docs/Web/API/SharedWorker/SharedWorker

## Stage 1 status

**Dependency map completed at first-pass level.** The next coding task is an isolated Stage 2 probe that verifies:
1. module SharedWorker can load the selected, explicitly pinned Supabase JS SDK in Firefox Android;
2. a worker-safe IndexedDB storage adapter correctly implements `getItem`, `setItem`, and `removeItem` using a test-only storage namespace;
3. page and worker can exchange non-secret status/diagnostic messages and recover after a worker restart;
4. the probe does not call `signInAnonymously()`, does not overwrite `voicelink-supabase-auth-v1`, and does not create or alter a real VoiceLink identity.

Only after these checks should we design the controlled handoff/reuse of the existing Auth session. A test-only storage namespace is mandatory for the first probe.


## Stage 2 — existing Auth identity probe design (2026-12-07)

The initial SDK/storage smoke test passed in Firefox Android: module SharedWorker loaded Supabase JS 2.120.0, the isolated IndexedDB adapter completed a get/set/remove round-trip, and the SDK client initialized without error. That test used a dummy URL/key and an empty test namespace, so it did not test the real VoiceLink identity.

The next isolated probe now reads the existing `voicelink-supabase-auth-v1` value in the page (same origin as VoiceLink) and sends it only to the connected SharedWorker for an in-memory test:

- Worker creates a Supabase client using the production project URL, publishable key, and exact existing storage key.
- The session payload is held only in a worker-memory storage adapter. It is not copied to IndexedDB or written back to production localStorage.
- A custom fetch rejects every network request before it leaves the worker. This prevents refresh-token rotation or any other Auth/network side effect during this identity check.
- The probe calls `auth.getSession()` only. It never calls `signInAnonymously()`, `setSession()`, `refreshSession()`, or `signOut()`.
- The page and worker report only whether the returned UUID matches the original UUID, whether the user is anonymous, storage operation counts, and blocked network attempt count. Access tokens and refresh tokens are never logged or displayed.
- Any SDK writes/removals are confined to the temporary in-memory adapter and disappear when the test finishes.

This proves whether the pinned SDK can parse and recover the same existing Auth identity inside SharedWorker without changing the real session. It does **not** yet prove durable worker-owned session persistence, safe token refresh, or recovery after worker restart. Those require a separate reviewed design because the current production session is still owned by page localStorage.

### Running the isolated identity check

Open `/sharedworker-supabase-probe.html` on the same browser/origin where VoiceLink has an existing Auth session, then press **Проверить существующую Auth-сессию**. A missing storage key means the probe page cannot see an existing VoiceLink session on that origin; do not create a new anonymous user just to make this test pass.


## Stage 3 — isolated single-owner Inbox transport probe (2026-12-08)

Added a separate read-only test page and module SharedWorker:

- `/sharedworker-inbox-probe.html`
- `/js/sharedworker-inbox-probe.js`

The probe is intentionally not the production inbox processor. It validates the transport/ownership boundary before any attempt to move decryption or protocol handling:

1. Two tabs pass their existing `voicelink-supabase-auth-v1` session to the same SharedWorker. The first tab initializes one Supabase JS 2.120.0 client with an in-memory Auth storage adapter; later tabs must present the same anonymous UUID and reuse that client.
2. The worker creates one private `inbox:<uuid>` Realtime channel, not one channel per tab.
3. The worker reads the current durable cursor from the existing `voicelink-local` IndexedDB `meta` store in a readonly transaction.
4. Manual recovery reads `messages` rows after the observed cursor, ordered by `recipient_seq`, and sends them through one worker-owned FIFO queue. Realtime rows use that same queue.
5. Repeated sequence numbers are counted as duplicates; sequence gaps are reported and do not advance the in-memory observed cursor.
6. A synthetic duplicate test exercises the FIFO/deduplication path without changing the real cursor or database.

Safety limits:

- The worker's Auth session exists only in worker memory. Auto-refresh is disabled; the probe never signs in, refreshes, signs out, or writes to production localStorage.
- The only IndexedDB operation is a readonly lookup of the existing cursor. The probe does not create/upgrade the production DB, write a cursor, quarantine rows, decrypt payloads, update contacts, or invoke protocol/call handlers.
- Realtime payloads and message contents are not logged or forwarded to tabs; only sequence/status/count metadata is reported.
- This probe does not prove safe token refresh, durable Auth ownership, worker-restart continuity, E2EE decryption, quarantine semantics, or exactly-once protocol side effects. A worker restart requires a live page to reconnect and provide its existing session again.

### Stage 3 probe run instructions

1. Open `/sharedworker-inbox-probe.html` in two tabs on the same browser/origin where VoiceLink is already signed in.
2. Press **Подключить существующую Auth-сессию** in both tabs. Both should show the same Worker instance ID and the same shared service state. The second tab must not create a second client/channel.
3. Confirm Realtime reaches `SUBSCRIBED` and compare the Worker status in both tabs.
4. Press **Прочитать Inbox (recovery)** in either tab. The result is broadcast to both tabs. Repeating recovery should not increase accepted count for already observed rows; duplicate count may increase.
5. Run the synthetic duplicate test using any positive sequence label. It should report first `ACCEPTED`, second `DUPLICATE`; this test does not touch the actual inbox cursor.
6. Close both tabs, reopen one, reconnect and run recovery. This exercises worker recreation/re-attachment, not background recovery while no page is alive.

Do not remove the production origin-wide lock based on this probe. After it passes, the next task is a separate worker-safe protocol-core design covering decryption, sender sequence validation, quarantine, durable cursor writes, and UI/call event routing. Those operations must be ported as one coherent transaction/side-effect boundary, not approximated by this transport-only test.

## Stage 1 — proposed production ownership boundary (2026-12-08)

This is the implementation design derived from the current code. It does not change production behavior yet.

### Ownership split

**SharedWorker becomes the single owner of shared messaging state:**

- the single Supabase client, Auth session lifecycle, and private Realtime subscription;
- one FIFO inbox processing queue shared by all tabs;
- durable Inbox recovery and retry scheduling;
- row validation, AES-GCM decryption/key-slot selection, sender-sequence checks, and recipient cursor progression;
- quarantine persistence and retry eligibility;
- contact/invitation/key-state mutations caused by authenticated Inbox records;
- durable text/conversation and delivery-receipt writes;
- serialized outbox flushing, using existing outbox records and per-recipient ordering.

The worker must not create a new anonymous identity. Its Auth lifecycle must be made authoritative and restart-safe before production ownership is switched. Refresh-token rotation must have exactly one owner; access/refresh tokens must never be broadcast to tabs or written to logs.

**Each page remains the owner of its UI and live browser interaction:**

- DOM, rendering, focus, navigation, contact-screen state, and diagnostics UI;
- WebRTC/RTCPeerConnection and media-device/audio lifecycle;
- active call UI and the page's SupabaseSecureSignaling call-session instance;
- per-chat Web Lock acquisition/release.

A SharedWorker does not take over DOM or microphone/camera work. It sends verified, typed events to the appropriate page. The page reports UI/call lifecycle changes back as commands or registrations.

### Inbox pipeline — one ordered path

All Realtime notifications and recovery rows enter the same worker queue. The worker processes each row in this order:

1. Validate recipient UUID, sender UUID, timestamp, payload presence, and positive recipient_seq.
2. Compare recipient_seq with the durable cursor. Ignore already-processed rows; do not skip a gap.
3. Resolve the sender contact or a valid outstanding one-time invitation.
4. Try the existing key slots in the current order: pending_secret, invitation_id, previous_secret, then historical_secrets; preserve the existing AES-GCM envelope and fingerprint rules.
5. Validate the decrypted protocol envelope and sender sequence using existing protocol rules. Key-recovery and rotation changes must be committed through the worker-safe domain layer.
6. Persist the row's durable effects: conversation/receipt state, contact or invitation changes, sender sequence state, or encrypted quarantine record.
7. Advance supabase_inbox_cursor:<user UUID> only after the row is safely handled or durably quarantined. A temporary failure or unresolved sequence gap must leave the cursor before that row.
8. Emit a sanitized event to tabs after durable processing. UI delivery is repeatable; durable side effects are not.

The current implementation sometimes performs quarantine cursor advancement inside quarantineSupabaseInboxRecord() and otherwise advances it at the end of processSupabaseInboxRecord(). The extracted worker service must preserve this intentional distinction: quarantine is a durable terminal handling outcome, while transient errors and unresolved sender-sequence gaps are not.

### Protocol and call routing boundary

SupabaseSecureSignaling.handleSupabaseEnvelope() currently combines two different responsibilities: processing authenticated chat/control envelopes and interacting with a page-local call state machine.

Split that boundary rather than moving the class wholesale:

- Worker-safe protocol code performs envelope validation, key/grant checks, key rotation/recovery state changes, and durable chat/receipt processing.
- text and delivered produce durable conversation updates in the worker; tabs receive UI refresh events.
- Call-control and WebRTC signaling envelopes (hello, answer, cancel, reject, data) are validated by the shared protocol layer, then routed to the one tab that owns the relevant call/contact session. The page continues to execute WebRTC actions.
- A call-owner registration/lease is separate from the per-chat lock. Only one page may own microphone, audio, and the active WebRTC call at a time. If that page disappears, the worker must not silently duplicate the call in every tab; it must apply the explicit call recovery/timeout policy.

Do not broadcast decrypted message bodies, shared secrets, invitation tokens, or Auth tokens to every tab. Deliver only the minimum event to the owning tab; other tabs receive non-sensitive state-change notifications where needed.

### Tab ↔ worker command contract

Use a versioned message envelope with protocolVersion, tabId, requestId, type, and payload. The initial command/event set should stay small:

- Commands: ATTACH, DETACH, GET_STATE, REGISTER_CHAT, UNREGISTER_CHAT, SEND_MESSAGE, FLUSH_OUTBOX, REQUEST_RECOVERY, REGISTER_CALL_OWNER, RELEASE_CALL_OWNER, CALL_ACTION.
- Replies: READY, RESPONSE, ERROR, STATE.
- Events: CONTACTS_CHANGED, CONVERSATION_CHANGED, DELIVERY_CHANGED, INCOMING_CALL, CALL_SIGNAL, SERVICE_STATUS.

Every request that expects a result carries a unique request ID and receives one response. Worker restart invalidates in-memory ports/registrations; reconnecting tabs reattach and re-register the chat/call state they still own. IndexedDB remains the durable source of truth; in-memory worker maps are coordination metadata only.

### Extraction order

1. Extract a worker-safe Inbox domain module from the current app.js processor without changing its behavior or imports in production.
2. Add unit/fixture tests for key-slot order, malformed rows, recipient gaps, sender-sequence gaps, quarantine, replay, and duplicate delivery.
3. Move the isolated probe from transport-only to a test-only real-row processing harness using the same extracted module and a separate test namespace. Do not write production cursor/quarantine/contact data during this step.
4. Add worker-owned durable Auth/session persistence and refresh coordination; prove page reload and worker restart continuity without creating a new UUID.
5. Integrate the worker service behind a disabled-by-default production feature switch. Keep the current global app lock until all inbox and Auth invariants pass.
6. Only then route UI/call events through the worker and replace the global lock with per-contact locks plus one call-owner lease.

### Explicit implementation constraints

- Do not rewrite the message schema, E2EE envelope, Supabase tables, or RLS for this migration.
- Do not import app.js or the current page-bound SupabaseSecureSignaling class into SharedWorker.
- Do not advance the cursor before durable side effects complete.
- Do not treat an in-memory seen set as durable deduplication.
- Do not let Realtime and recovery use separate queues.
- Do not remove voicelink-app-instance-v1 until the integrated worker path is proven in Firefox Android and Chrome Android.


## Cross-tab UI synchronization and incoming-call arbitration — 2026-12-08

This section records the agreed UI behavior for multiple tabs. It changes event routing, not the durable Inbox protocol or message-processing ownership.

### Message and contact-activity updates: fan out to every tab

A message is **received and processed once** by the SharedWorker, but the resulting contact-activity update is delivered to **every attached VoiceLink tab**.

This is required because every tab has the main contact screen. When any contact has the latest activity, that contact's card must move to the top in every tab and display the same latest-activity time. The contact list must not depend on which conversation happens to be open in a particular tab.

The flow is:

1. Realtime and durable recovery feed the one worker-owned FIFO queue.
2. SharedWorker validates/decrypts/processes the Inbox row once and commits its durable effects, including conversation state, unread/delivery state, and the contact's last-activity metadata as applicable.
3. After durable processing, the worker emits a sanitized, idempotent contact-activity/state-change event to **all currently attached tabs**, not only the tab that has that contact's conversation open.
4. Each tab updates its own in-memory UI projection: reorder the contact card, update the displayed activity time, and refresh any relevant unread/delivery indicators.
5. If a tab is disconnected or a worker restarts, that tab reattaches and requests the current contact-list state from the durable local store; it must not rely on having received every transient event.

The event should carry only the fields needed to refresh the list, for example: stable contact UUID, last-activity timestamp, activity category, unread/delivery summary, and a monotonic event/Inbox sequence identifier for idempotency. Do not broadcast Auth tokens, key material, invitation secrets, or plaintext message bodies merely to update the contact list. If the existing UI needs a message preview, define its delivery separately and expose only the minimum required data to tabs that are authorized to display that conversation.

The worker remains the sole owner of Inbox ordering, deduplication, decryption, durable writes, and cursor progression. Tabs do **not** independently subscribe to or process the same Inbox rows. UI event fan-out is intentionally many-recipient; durable message processing is single-owner.

### Incoming calls: whichever tab is active may present and accept

An incoming call is not bound in advance to the tab that currently displays the caller's conversation. The SharedWorker keeps the pending incoming-call state and notifies all attached tabs that a call is waiting.

- Each tab reports focus/visibility changes to the worker.
- The worker identifies the currently active, visible VoiceLink tab as the preferred tab for the full incoming-call UI. The UI must also be recoverable from shared pending-call state if browser focus reporting is delayed or unavailable.
- If the user switches tabs before answering, the newly active tab presents the pending call and can accept it.
- **Activation does not auto-answer.** The user explicitly presses Accept.
- Accept is an atomic claim operation in the worker. Only one tab can win the claim and create/own the WebRTC and media session. Other tabs update to show that the call has been accepted elsewhere.
- Reject is a call-level action and clears the pending call for all tabs. Hiding/dismissing the banner is local to that tab and must not reject the call.
- If the claiming tab disappears before WebRTC setup completes, release/recover the claim only under a tested signaling retry policy. Once connected, do not automatically transfer the live microphone/audio/WebRTC session merely because another tab becomes active. Other tabs mirror call status; the tab that accepted remains the media owner until the call ends or an explicit, separately designed transfer occurs.
- Expiry, remote cancellation, or a global reject clears the pending-call state and is fanned out to all tabs.

The Service Worker/OneSignal push and notification-click path remains in place. SharedWorker coordinates already-open tabs; it does not replace Push or assume it can directly focus a particular browser tab. Focus/visibility arbitration and fallback behavior must be tested separately in Firefox Android and Chrome Android.

### Contract additions

Add the following to the tab/worker protocol when implementing this behavior:

- Commands: SET_TAB_ACTIVITY, CLAIM_INCOMING_CALL, REJECT_INCOMING_CALL, DISMISS_INCOMING_CALL.
- Events broadcast to all attached tabs: CONTACT_ACTIVITY_UPDATED, CONTACT_LIST_STATE, INCOMING_CALL_PENDING, INCOMING_CALL_CLEARED, CALL_STATE_CHANGED.
- CONTACT_ACTIVITY_UPDATED is emitted only after the corresponding durable Inbox effects have committed. It is safe to replay; tabs apply it idempotently and can always rebuild from CONTACT_LIST_STATE after reconnect.
- CLAIM_INCOMING_CALL must be serialized/atomic in the SharedWorker so two tabs cannot both acquire media ownership.
- SET_TAB_ACTIVITY is coordination metadata only; stale/disconnected tab registrations must expire when their MessagePort closes or the worker restarts.

### Acceptance criteria for multi-tab UI

1. Send or receive a message while two or more tabs are open. Every tab's main contact list shows the same contact at the top with the same latest-activity time and consistent unread/delivery indicators.
2. Verify the Inbox row is decrypted and durably processed once, even though the UI event is delivered to every tab.
3. Close a tab while another remains open; the remaining tab continues receiving updates and can reconstruct current state after reconnect.
4. Receive a call while multiple tabs are open. The active tab presents it; switching active tabs before answering moves the presentation to the newly active tab.
5. Confirm that no tab auto-answers and only the tab that wins the explicit Accept claim owns WebRTC/microphone/audio.
6. Verify Reject clears the pending call globally, while local dismissal does not.
7. Run the focus/visibility and Push-click scenarios on Firefox Android and Chrome Android independently.


### Browser-specific incoming-call tab targeting policy — 2026-12-08

Use one shared call-acceptance protocol with a browser-specific presentation strategy:

- **Firefox Android:** do not attempt to force-switch to the tab that has the caller's conversation open. The observed Firefox behavior makes that redirection unreliable for this app. Keep the incoming call globally pending and present it in whichever VoiceLink tab is active/visible; that tab can explicitly accept it.
- **Chrome Android:** when a call arrives, first look for an attached tab registered as displaying the caller's stable contact UUID. Make a best-effort request to focus that tab and present the incoming-call UI there. If no matching tab exists, the focus request fails, or the browser does not actually switch, fall back to the active-tab presentation path. Never let a failed focus attempt delay or lose the pending call.
- **All browsers:** focus is a presentation preference, not call ownership. The SharedWorker retains the pending call and its expiry. The tab that actually receives the user's explicit Accept action must atomically claim the call; only that tab owns WebRTC and media. No automatic answer and no duplicate call sessions.

Implementation note: SharedWorker itself does not directly focus a WindowClient. If a focus attempt is implemented, use the existing Service Worker as a narrow bridge to enumerate window clients and request focus of the matching registered tab; keep Push/OneSignal behavior intact. Treat the WindowClient.focus() API as best-effort because browser focus policies and user-activation requirements can prevent switching. Verify the actual behavior on the target Firefox Android and Chrome Android versions rather than inferring it from API availability.

Acceptance tests:
1. Firefox Android: with the caller's contact open in a background tab, receive a call; do not depend on tab redirection. The active VoiceLink tab must show the pending call and accept it.
2. Chrome Android: with the caller's contact open in another tab, receive a call; verify that the app attempts to focus that matching tab and displays the call there when focus succeeds.
3. Chrome Android fallback: if focus is denied or the matching tab is unavailable, the active tab still shows the pending call and can accept it.
4. In both browsers, verify that only the tab that explicitly accepts wins the atomic call claim and owns the media session.


## First production-code extraction — Inbox pure rules (2026-12-08)

The first behavior-preserving extraction is committed:

- `js/supabase-inbox-domain.mjs` contains pure functions for validating a durable Inbox row, comparing its positive `recipient_seq` against a cursor (including replay mode and BigInt-safe comparison), and returning the current decryption key candidates in the exact existing precedence: `pending_secret`, `invitation_id`, `previous_secret`, then `historical_secret_N`.
- `js/app.js` now calls these helpers from the existing page-owned Inbox processor. Realtime subscription, decryption, contact/invitation mutations, sender-sequence updates, quarantine, protocol dispatch, and cursor writes remain in their original page-owned path. This commit does not enable multi-tab behavior and does not change the global startup lock.
- `tests/supabase-inbox-domain.test.mjs` characterizes malformed rows, wrong recipient, duplicate and gap handling, replay behavior, large sequence values beyond Number precision, and key-slot order/filtering.
- `.github/workflows/voicelink-syntax.yml` runs the new tests and checks the new module's syntax.

CI result for commit `d151a453675609ac590872abcc7931739a4782c8`: **VoiceLink browser module syntax check passed** (run 412). The GitHub Pages deployment triggered by the same push was still queued when this note was written; do not assume the new import is live until that deployment completes.

### Next extraction boundary

The remaining high-risk coupling is now explicit: `processSupabaseInboxRecord()` still owns persistence and calls the page-local `state.secure.handleSupabaseEnvelope()`. That method in `js/supabase-signaling.js` routes text and delivery receipts through durable conversation inspection, but routes call-control and WebRTC data through the page's active call state machine; it can also promote a pending key after an authenticated envelope. The next extraction must split these domain effects from page callbacks without duplicating or changing the existing protocol validation, invitation-grant checks, key-rotation transitions, conversation event IDs, or receipt behavior.

Do not yet create a production SharedWorker entry point or remove the global lock. First extract and test the signaling envelope routing boundary (text/delivered persistence versus call-control/media callbacks), then build a test-only worker harness against the same extracted modules.


## Second production-code extraction — protocol envelope routing (2026-12-08)

The next behavior-preserving boundary is now extracted:

- `js/supabase-envelope-routing.mjs` validates the decrypted Inbox envelope/contact relationship and builds the same v1 event object previously assembled inline by `SupabaseSecureSignaling.handleSupabaseEnvelope()`.
- The helper classifies `text` and `delivered` as chat events; all other currently accepted envelope types retain the existing signaling path. This is a routing classification only: it does not authenticate, decrypt, persist, advance sequences/cursors, or perform WebRTC work.
- `js/supabase-signaling.js` now calls this helper, then retains the existing calls to `inspectIncoming()` for chat/receipt events and `handle()` for signaling events. Pending-key promotion and the existing error/seen-set behavior remain in the class.
- `tests/supabase-envelope-routing.test.mjs` covers event construction, case-insensitive sender/contact matching, chat-versus-signaling routing, malformed input rejection, and non-mutation of the decrypted body.
- The syntax workflow checks the new module and runs its tests.

Verification:
- The envelope-routing test workflow passed on commit `0a1b2bc3064088ff75a1f9f095d3e30a11d0f4d6`.
- The integrated signaling syntax/test workflow passed on commit `fd46302b6a0b6638abf5316584017b87d10fdb92`.
- The complete workflow including the updated CI definition passed on commit `47ee62749d58d685b9cc3839d52d80b4076ede0f`.
- GitHub Pages deployment for `47ee62749d58d685b9cc3839d52d80b4076ede0f` completed successfully (Actions run 865).

This is still not a SharedWorker migration. The current page-owned Inbox processor and its single-tab startup lock remain in force. The next meaningful extraction is to separate authenticated chat/receipt domain effects from page UI callbacks, then isolate call-control signaling from WebRTC/media ownership. Do not transfer the Auth lifecycle, Inbox cursor, or production Realtime subscription until those effects have explicit worker-safe interfaces and regression coverage.


## Third production-code extraction — durable conversation effects vs page UI (2026-12-08)

The conversation persistence/UI boundary is now separated while preserving the existing page-owned transport:

- `SupabaseSecureSignaling` now receives distinct callbacks for durable conversation writes and UI notifications: `onConversationEvent` / `onConversationEventStored`, `onConversationDelivery` / `onConversationDeliveryUpdated`, and `onConversationSent` / `onConversationSentUpdated`.
- `js/app.js` keeps IndexedDB writes and read-after-write verification in the durable callbacks. DOM rendering of the currently open conversation is performed only by the corresponding UI notification callbacks.
- `js/supabase-conversation-events.mjs` provides the worker-safe `persistThenNotify()` boundary: durable persistence is awaited first and its failure propagates; a UI notification failure is reported but cannot undo a durable write or block Inbox cursor progress.
- `tests/supabase-conversation-events.test.mjs` verifies callback ordering, no UI notification after persistence failure, and isolation of UI/logger failures after durable success.
- The existing message verification, delivery receipt authentication, local IndexedDB schema, and Inbox cursor rules are unchanged. No worker, new Realtime subscription, multi-tab processing, or lock removal has been enabled.

Verification:
- VoiceLink browser module syntax and all configured tests passed on commit `009aff2ffa70a0963c9e763675be79a9cfb7a197` (Actions run 47997534200).
- GitHub Pages deployment for the same commit was running when this note was recorded; verify its final status before treating the version as live.

Next: move the durable conversation write/read-after-write verification behind a Worker-safe repository interface, and separately extract contact-activity metadata updates so every tab can rebuild the same contact ordering from durable state. Only after that should the SharedWorker own the Inbox processor. Preserve the current sender/recipient sequence, quarantine, key rotation, and receipt semantics.


## Fourth production-code extraction — contact activity persistence and ordering (2026-12-08)

The contact activity write and list ordering now have explicit reusable boundaries:

- `js/local-store.js` exports `touchContactActivity(userId, activityAt)`. It validates the Supabase UUID and timestamp, performs a read/modify/write in one IndexedDB readwrite transaction, updates only `last_interaction_at` and `updated_at`, and returns the updated record. It does not require page DOM state.
- `onSecureReady()` now calls `touchContactActivity()` rather than routing this one-field change through the general `updateContact()` API. The existing page still refreshes its contact UI afterward.
- `js/supabase-contact-activity.mjs` exports `sortContactsByActivity()`; both page and a future Worker can use the same descending timestamp/name tie-break rule. The helper does not mutate its input.
- The local-store module has no direct references to `window`, `document`, `localStorage`, `sessionStorage`, or `navigator` at module scope. Its IndexedDB dependencies (`indexedDB`, `IDBKeyRange`) are available in dedicated/shared worker contexts. This is a useful compatibility finding, not yet proof that the entire import graph and every store operation have been exercised inside the production SharedWorker.
- Tests cover deterministic ordering, invalid dates, input immutability, and invalid arguments. The existing IndexedDB transaction semantics and schema version remain unchanged.

Verification:
- Browser-module syntax checks and all configured tests passed on commit `709f2ac174494015236d157a30812ee606a284e5` (Actions run 47997913144).
- GitHub Pages deployment for that commit completed successfully (Actions run 47997913116).

Next: create a minimal SharedWorker harness that imports the actual `local-store.js` module and exercises read/write/readback against the existing `voicelink-local` database using the same browser identity. Keep it isolated and read-only except for a dedicated test contact/activity field, then verify worker restart and two-tab consistency before moving production ownership. Do not change contact activity semantics or begin fan-out until this harness passes.


## Fifth stage — isolated SharedWorker import of the real local store (2026-12-08)

Added an isolated browser probe:

- `/sharedworker-local-store-probe.html`
- `/js/sharedworker-local-store-probe.js`

The Worker first checks `indexedDB.databases()` and requires the existing `voicelink-local` database at exactly schema version 6, including the expected stores. It fails closed if the database is absent, at another version, or if the browser cannot enumerate existing databases. It opens the database without requesting a version upgrade and aborts if an upgrade event is observed.

After preflight, the Worker dynamically imports the actual `js/local-store.js` module and exercises `getContact()`, `touchContactActivity()`, `getContact()` read-after-write, `listContacts()`, and `deleteContact()`. The fixture uses a random UUID and a reserved marker, has no invitation key and therefore does not satisfy the app's active-contact filter, and is deleted in a `finally` block. The probe does not access Supabase Auth or read/write tokens, conversations, invitation secrets, outbox, Inbox, quarantine, or cursor. It does not alter the database schema.

Two tabs should display the same SharedWorker instance ID. A run requested from either tab is broadcast to all connected tabs. Close both probe tabs before reopening the page to observe a fresh Worker instance; this tests a new Worker lifetime against the same durable database, not token-refresh or production ownership continuity.

### User-run verification still required

Open `https://aiparticles-jpg.github.io/sharedworker-local-store-probe.html` in two tabs on the same browser/profile. Confirm both show the same Worker instance ID, run the storage test once, and verify both tabs receive `PROBE_DONE` with all steps. Then close both probe tabs, reopen the page, and run once more. Report the browser and full result log. Do not use this probe as justification to remove the production origin-wide lock yet.


## Stage 3 implementation — SharedWorker owns Inbox transport (2026-12-08)

The first production integration is now implemented behind the existing single-tab bootstrap lock:

- `js/sharedworker-inbox-runtime.js` creates one Supabase JS 2.120.0 client and one private Realtime channel per browser SharedWorker.
- The page remains the owner of the existing Supabase Auth session and refresh-token lifecycle. Only the current access token is sent to the worker; the refresh token is never transferred. Auth token refresh events update the worker's Realtime authorization.
- Realtime notifications and durable REST recovery enter one worker-owned FIFO queue. The worker reads the existing `supabase_inbox_cursor:<uuid>` value from `voicelink-local` (schema v6), checks sequence continuity, delegates each encrypted row to the existing page-side E2EE/protocol processor, and verifies that the page committed the durable cursor before proceeding.
- Existing quarantine retry runs before the worker connects. The worker does not decrypt messages, alter contacts, update keys, or handle calls; those semantics remain in the already-tested application processor.
- The old page-owned Realtime subscription is retained only as a compatibility fallback when SharedWorker is unavailable or cannot initialize.
- The origin-wide `voicelink-app-instance-v1` lock is intentionally retained. This change establishes one shared transport/queue without yet moving call ownership or enabling multiple application tabs.

This is a transport-ownership migration, not the final multi-tab rollout. The next integrated change must move protocol processing and call-event routing behind explicit per-tab ownership before removing the global startup lock. Firefox Android verification is required before enabling that rollout.


## Stage 4a — AES-GCM decryption moved into SharedWorker (2026-12-08)

The production Inbox path now delegates AES-GCM envelope decryption to the existing SharedWorker runtime:

- The page retains contact/invitation lookup, key-slot precedence, sender-sequence checks, quarantine policy, and protocol side effects.
- For each candidate key, the page sends the encrypted row and that one candidate secret over its private MessagePort. The SharedWorker calls the worker-safe `supabase-inbox-crypto.mjs` boundary and returns the decrypted protocol object only to that requesting port.
- Plaintext is never broadcast to all connected ports and is not written to worker diagnostics. The requesting page continues the existing authenticated protocol validation and durable commit path.
- Browsers without SharedWorker retain the existing page-side decrypt fallback.
- Added a standalone test for successful AES-GCM decryption, wrong-key rejection, malformed routing rejection, and malformed key rejection. The syntax workflow runs this test.
- Fixed the SharedWorker initial recovery retry so it is scheduled only when recovery actually fails.

This is a narrow first extraction: protocol state machines and UI-facing call events remain page-owned. Do not remove the origin-wide startup lock yet. Next, move contact-key lookup/decrypt selection and non-call durable protocol effects into the worker, then route call-related events only to the tab that owns the relevant contact conversation. Remove the global startup lock only after that routing and per-contact ownership are verified on Firefox Android.


## Stage 4b — contact key lookup moved into SharedWorker (2026-12-08)

The SharedWorker reads the sender's contact and issued-invitation key material directly from the existing shared IndexedDB, applies the established key-slot precedence, computes key fingerprints, and attempts AES-GCM decryption. The page sends only the encrypted Inbox row; no shared secret is sent to the Worker or returned from it. The decrypted protocol envelope is returned only to the requesting page port.

The page retains authenticated protocol checks, one-time invitation activation, contact creation, sender-sequence handling, quarantine writes, key-rotation transitions, durable cursor advancement, and UI/call dispatch. Browsers without SharedWorker use the same resolver in the page as a compatibility fallback. The origin-wide startup lock remains enabled.


## Stage 4c — SharedWorker owns the durable recipient cursor (2026-12-08)

For SharedWorker transport, the page no longer commits `supabase_inbox_cursor`. It completes protocol handling (including local quarantine persistence where applicable), then acknowledges the row. The serialized SharedWorker queue monotonically commits the recipient cursor only after that acknowledgement and verifies the committed value before continuing recovery. The legacy no-SharedWorker path retains page-owned cursor writes. Call state and protocol side effects remain page-owned.


## Fifth production-code extraction — durable conversation repository boundary (2026-12-08)

The durable local conversation writes now have a small Worker-compatible repository interface, while all runtime ownership remains unchanged:

- `js/supabase-conversation-repository.mjs` wraps the existing IndexedDB functions for event persistence/read-after-write verification and delivery-status updates. It has no DOM, page, Auth, Realtime, or WebRTC dependency; callers inject the existing local-store operations.
- `js/app.js` now uses that same repository interface for the existing `SupabaseSecureSignaling` callbacks. The current page still performs protocol validation, grant checks, message/receipt publishing, and the UI notification callbacks.
- Text-event verification retains the previous ID/type/direction/text checks. Delivery receipts still update only the existing outgoing message row, and "sent" updates preserve the existing store semantics.
- Added tests for successful persistence/readback, missing or mismatched stored rows, persistence failure propagation, and delivery-status arguments.
- No SharedWorker production code, call routing, Inbox queue, cursor, Auth lifecycle, or startup lock behavior was changed by this extraction.

Next: exercise this exact repository interface from an isolated SharedWorker test harness against a dedicated temporary conversation event in the existing IndexedDB, including Worker restart and two-tab readback. Do not transfer production ownership until that test passes.

## Next protocol-processing boundary — 2026-12-08

The production Inbox transport is already Worker-owned (Realtime, durable recovery, FIFO serialization, recipient cursor commit, local key lookup and AES-GCM decryption). The remaining page-owned work is the protocol state machine in `app.js::processSupabaseInboxRecord()` and `SupabaseSecureSignaling.handleSupabaseEnvelope()`.

### Confirmed page/Worker split

The current page processor performs these durable/domain operations:

- validates the recipient row and recipient cursor ordering;
- resolves a contact or one-time issued invitation;
- validates and activates a first `contact_accept` invitation;
- decrypts and validates the sender sequence;
- handles historical key recovery and per-sender sequence skip state;
- quarantines invalid, unknown, or out-of-order messages and computes key fingerprints;
- promotes a pending key after an authenticated message;
- commits conversation text and delivery-receipt state;
- processes key rotation, including RSA-OAEP response handling and key-slot updates.

The same path also invokes page-bound call behavior through `state.secure.handleSupabaseEnvelope()`. The signaling class is not worker-safe as a whole: it owns call/session state, WebRTC callbacks, incoming-call UI callbacks, retry timers, and current-tab peer state. Moving the class wholesale would incorrectly move UI/call ownership into the Worker.

### Agreed extraction order

1. **Extract a worker-safe protocol domain service** with injected storage and transport dependencies. It must own validation and durable protocol transitions, not DOM or call UI.
2. Move **chat and delivery receipts** first: validate the authenticated payload and invitation grant, persist/read back the conversation event or delivery status, then emit a minimal UI notification to tabs. A UI notification failure must not undo a durable write or block cursor progression.
3. Move **contact acceptance, sender-sequence handling, quarantine, historical key recovery, and key-rotation durable transitions** behind the same service. Preserve current key-slot precedence, invitation single-use semantics, sequence skip limits, and quarantine retry behavior.
4. Keep **call lifecycle events** (`hello`, `answer`, `cancel`, `reject`, `data`) as explicit page-owned commands/events until per-contact ownership and routing are implemented. The Worker may validate transport ordering, but it must not choose a tab by incidental port order or broadcast call payloads to every tab.
5. Only after a deterministic call-owner protocol exists may the global `voicelink-app-instance-v1` lock be removed.

### Required invariants and tests before production ownership changes

- A row's recipient cursor is committed only after its required durable effects succeed, or after its encrypted payload has been saved to quarantine under the existing policy.
- Duplicate delivery/recovery/replay must not repeat contact activation, conversation insertion, receipt updates, key promotion, or rotation transitions.
- A failed IndexedDB write or protocol validation must leave the cursor at the previous contiguous row.
- A UI port closing or failing to render must not roll back a completed durable chat/receipt write.
- Invitation activation remains one-time and tied to the exact issued invitation and sender UUID.
- Sender sequence gaps and the bounded out-of-order key-recovery skip behavior remain unchanged.
- Rotation response retries must reuse the same persisted response ciphertext and must not generate a second pending secret for the same rotation ID.
- No plaintext, shared secret, private key, access token, or raw invitation token may be broadcast or written to diagnostics.
- Tests must cover worker restart, two tabs, duplicate Realtime/recovery overlap, quarantine retry, and page disconnect during a durable operation.

### Implementation guardrail

Do not replace the current processor in one large edit. First extract pure validation and storage-independent transition helpers with unit tests; then move one message family at a time behind the existing Worker queue. Keep the current page processor as the compatibility fallback until the Worker path passes the same regression suite. Do not change the Supabase schema, local IndexedDB schema, inbox envelope, cursor format, or key-rotation protocol for this extraction.
