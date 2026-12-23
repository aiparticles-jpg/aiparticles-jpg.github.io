# VoiceLink architecture

This document describes the active Pairwise v2 application. Retired UUID-era contact packages, ntfy signaling, and the abandoned Cloudflare Worker transport are not part of the current design.

## iOS Home Screen Web App and Push

- The app serves `/manifest.webmanifest` with `id` and `start_url` set to the site root, `scope: /`, and `display: standalone`. The manifest provides the 512px app icon; the HTML head provides the 180px Apple touch icon and iOS web-app metadata.
- iOS/iPadOS Web Push requires version 16.4 or later and the site to be added to the Home Screen and launched from that icon. A normal browser tab on iOS cannot request Web Push permission.
- In an iOS browser tab, the invitation screen explains how to add VoiceLink to the Home Screen and hides the push-enable action. In the installed Home Screen app, the existing `Включить уведомления` action requests permission through the existing OneSignal SDK; no separate iOS push transport or native APNs credentials are used.
- The OneSignal service worker remains the existing root `/OneSignalSDKWorker.js`; no second service worker is registered.

## Components

### Browser application

The frontend is a static application served from GitHub Pages. It owns presentation, local contact names, local conversation history, invitation handling, cryptography, and WebRTC media.

The active local database is `voicelink-local-pairwise-v2`. Startup does not migrate the retired local database or import old contacts.

### Identity and contact addressing

- Supabase Anonymous Auth provides the authenticated session identity used for database authorization.
- An invitation contains a random 256-bit `invitation_id`. The same secret is known to both participants and supplies the initial pairwise key material.
- The server stores only a hash of the invitation secret and consumes the invitation on successful redemption.
- A pairwise relationship receives independent directional random 64-bit hexadecimal surrogates. A surrogate is a transport address, not a cryptographic key or user identity.
- Contact names and the address book remain local to each browser.

### Pairwise invitation and contact-linking protocol

The invitation flow has two distinct server operations: a non-consuming preview and the actual one-time redemption. Opening or validating a link does not, by itself, create a local contact or consume the invitation.

#### Invitation creation (A)

1. A is the invitation creator. The browser requests a new invitation from the `create-pairwise-invitation` Edge Function.
2. The invitation package contains the version, the random 256-bit `invitation_id`, and an optional display name. The invitation ID is the shared bootstrap secret.
3. A stores the issued invitation ID in the local issued-invitations store and keeps the invitation URL locally. The server stores a hash of the invitation ID and the invitation binding/payload; it does not store the raw invitation secret.
4. No pairwise contact or directional contact surrogate is created for A at this point.

#### Preview and name matching (B)

1. B opens, pastes, or scans the invitation. The browser parses and validates the invitation package locally.
2. While checking whether the proposed contact already exists, the browser may call `inspectPairwiseInvitation()`. This invokes `redeem-pairwise-invitation` with `preview: true`.
3. The preview RPC checks that the invitation binding exists, that B is not its owner, and whether a pairwise relationship between A and B already exists. It returns the surrogate addressed to B for that existing pair, or null if no pair exists yet.
4. Preview does not redeem the invitation, create a pair, consume the invitation, or save a contact. A preview failure is shown as a failed invitation check; the client does not treat it as a successful import.

#### Explicit redemption and local save (B)

1. B chooses a display name and explicitly presses **Add** (or **Update** for an existing local contact).
2. The browser calls `resolveRedeemedPairwiseContact()`, which calls `redeemPairwiseInvitation()`. This invokes the same Edge Function without `preview: true`.
3. The Edge Function validates B's anonymous Auth session, obtains the invitation payload needed for redemption, and calls the redemption RPC. The RPC consumes the one-time invitation binding and creates the pair if it does not already exist. The response supplies B's contact surrogate, the canonical-side flag, whether the pair was newly created, and any encrypted push permission.
4. The browser reconciles the result with its latest local contacts. If this is a new pair, the invitation ID becomes the initial local shared secret. If the pair already exists, the existing local shared secret and canonical-side role are retained; a newly returned push permission may replace the old one. A missing local record for a server-existing pair is not silently reconstructed with a new secret.
5. B saves or updates the local contact first. Only after that local save succeeds does the browser enqueue the ordinary encrypted Pairwise Inbox message `PAIRWISE_CONTACT_LINKED`, with the exact body `{ "invitation_id": "<the invitation ID B redeemed>" }`. It is not a plaintext database event and is not a chat text message.
6. If local contact persistence fails, this encrypted linking message is not sent. If the send is temporarily unavailable, it follows the normal Pairwise Outbox/Inbox delivery path.

#### Automatic local contact creation (A)

1. A's SharedWorker receives B's first Inbox row even though B is not yet in A's local contact list. The normal Inbox processor calls its unknown-sender resolver before processing the row as a known contact.
2. The resolver loads A's locally stored issued invitation IDs. For each issued secret, it attempts to decrypt the incoming envelope under both possible canonical-side roles.
3. It accepts a candidate only when the decrypted message type is `PAIRWISE_CONTACT_LINKED`, its body contains exactly one `invitation_id` field, and that ID is one of A's locally issued invitations. Exactly one matching decrypt candidate is required.
4. A's SharedWorker then creates A's local contact record using the incoming row's sender surrogate, the matched issued invitation secret, and the matched canonical-side role. It does not fetch A's address book from the server.
5. The Inbox processor validates the linking message against A's issued-invitation list, advances the normal incoming sequence, and removes the pending row. The app refreshes its contact list after the worker reports the link.
6. A does not need to click an acceptance button. The contact is created locally when the valid encrypted linking message is received and processed.

#### Important distinctions

- **Preview is not redemption.** A link can be opened and checked without consuming it. Redemption occurs only after B explicitly chooses Add/Update and the redemption request succeeds.
- **Local persistence precedes notification.** B's contact is saved before B queues `PAIRWISE_CONTACT_LINKED`; a failed local save must not produce the notification.
- **The linking notification is an encrypted Inbox message.** It uses the existing Pairwise message transport and Outbox, not a separate contact-link table or plaintext contact event.
- **The invitation owner is identified locally.** A recognizes B by decrypting with an issued invitation secret; the server does not send A a peer contact list.
- `PAIRWISE_CONTACT_LINKED` is only an encrypted Pairwise Inbox message. There is no separate plaintext contact-link Broadcast or server-side contact-list event.

### Encrypted Inbox

- User messages and call-control events use Pairwise v2 AES-GCM envelopes.
- Supabase stores durable Inbox rows and enforces authenticated routing and recipient-only reads.
- The database Realtime Broadcast contains the complete inserted Inbox record (`message_id`, `inbox_seq`, sender identifiers/sequences, encrypted `payload`, and `created_at`). It is the primary delivery path, not merely a wake-up signal.
- Database Broadcast rows are also persisted by Supabase in `realtime.messages`. The private Inbox channel uses Supabase Broadcast Replay to redeliver events missed during a channel reconnect.
- Per-contact directional sequence numbers provide message ordering and duplicate detection. The Inbox row's `inbox_seq` is the recipient-wide transport cursor; physical pair deletion may leave legitimate holes in that sequence.
- The durable Pairwise Inbox table is a recovery source only when Realtime/Replay reports a real continuity problem. It is not polled as a precaution after ordinary Realtime events or every reconnect.

### Realtime delivery and minimal Inbox reads

The design goal is to minimize database reads. An Inbox read must have a specific, observed reason; it must never be issued as a duplicate or precautionary action.

- **Process each Realtime `INSERT` directly from its event payload.** The event already contains the complete encrypted Inbox row. Do not query the Inbox table after an ordinary live `INSERT`, and do not query it once per replayed event.
- **Configure Broadcast Replay on the private `inbox:<user-id>` channel.** Database Broadcast events are stored automatically. Replay uses an epoch-millisecond `since` cursor and a maximum `limit` of 100. Supabase retains these Broadcast rows for up to 72 hours.
- Advance the Replay cursor from the timestamp of the latest event that has been safely persisted locally. Keep a small overlap when updating the timestamp because the Inbox row timestamp and the Realtime Broadcast insertion timestamp are not guaranteed to be identical. Duplicate overlap events are harmless and must be deduplicated by the existing Inbox identity/sequence checks.
- After a successful channel join with no replayed events, advance the Replay boundary to approximately the current time while retaining a one-minute overlap. This prevents an idle-but-healthy connection from leaving a stale cursor indefinitely. A short 1.5-second in-memory quiet window groups Replay callbacks to determine whether the 100-event cap was reached; that timer does not query or write to the database and is not a watchdog.
- Supabase's JavaScript client reuses the configured `since` when a channel rejoins. It can therefore replay events already received; deduplication is required. Update the channel's join payload as the local Replay cursor advances so future reconnects do not replay the entire session.
- If the Replay cursor is older than the 72-hour retention window, or Replay returns the full 100-event limit (so older events may have been truncated), perform one durable Inbox recovery pass. A detected per-contact `sender_seq` gap also permits one Inbox recovery pass.
- A recovery pass is not a polling loop. If a single Inbox pass does not resolve a pending gap, retain the pending state and wait for a later Realtime/Replay event or a new connection cycle. Do not schedule repeated five-second Inbox reads for the same unresolved gap.
- Never read Inbox merely because the worker starts, a tab connects to the worker, a channel reports `SUBSCRIBED`, a tab becomes visible, `pageshow` fires, a push notification arrives/is clicked, or the browser reports `online`. Those are not proof that an Inbox event was missed.
- Do not add a periodic database watchdog/heartbeat table. The SharedWorker owns the Realtime socket while referenced by open pages; a hidden tab does not by itself mean that the connection was lost. The browser may suspend or terminate workers, and a later channel rejoin is handled by Replay. The Service Worker is event-driven (push/fetch), not the owner of the persistent Realtime connection.
- Log actual Realtime subscribe errors and available close/error details. `CHANNEL_ERROR` and `TIMED_OUT` are connection diagnostics; they are not themselves reasons to read Inbox when Replay can recover the missed events.

### Permanent contact deletion and silent sends

- Deletion begins by blocking the contact in the SharedWorker and waiting for active Inbox processing to settle. The server then atomically removes the pair identity, pair messages, directional sender counters, and matching Realtime events. The SharedWorker then atomically erases the local contact, shared secret and retained invitation secret, and clears the current own invitation URL only when it contains that same secret. Once that transaction succeeds, it broadcasts deletion so other tabs refresh. Conversation/call history, Outbox, pending Inbox/quarantine rows, per-contact sequences, and call state are erased in the same local transaction.
- The recipient-wide Inbox counter and cursor are shared across contacts and are not deleted with one pair. Because physically deleting one pair's Inbox rows leaves sequence holes, the client advances over missing global Inbox sequence values while processing the ordered authoritative Inbox query. Per-contact sender sequences still enforce message ordering and gap detection.
- Sending to an unknown or deleted pair returns the ordinary successful submit acknowledgement but stores no message, creates no pair marker, emits no Realtime event or push, and creates no delivery state. There is no deletion tombstone or retained deleted-pair record. The sender therefore sees an ordinary send acknowledgement, while no delivery receipt arrives.

### Multi-tab processing

A SharedWorker coordinates Inbox and Realtime processing across open tabs. Tabs keep independent UI state while receiving conversation and call activity updates from the shared worker. Call ownership is coordinated separately so one contact's call is not duplicated across tabs.

### Pairwise contact deletion

Deletion is silent to the other participant. It does not send a contact-deleted event or create a tombstone. A sender who still has the contact receives the ordinary submit acknowledgement, but no Inbox row or push is created; without an incoming message there is no delivery receipt.

The operation is ordered as follows:

1. The SharedWorker synchronously places a temporary per-contact barrier. It waits for the current Inbox drain to settle. During the barrier, incoming encrypted rows are still persisted and the global Inbox cursor can advance, but the rows are not decrypted, displayed, or acknowledged as delivered.
2. The authenticated Supabase deletion RPC runs as one transaction. It locks the pair against concurrent message submission, deletes both directions of durable Inbox messages and pair-specific sender counters, removes matching Realtime Broadcast records, then deletes the pair identity row last. If this transaction fails, the browser removes the temporary barrier and resumes Inbox processing.
3. After the server confirms the commit, the SharedWorker promotes the temporary barrier to a final in-memory block and atomically erases the local contact, conversation, call history, outbox, per-contact sequence state, pending Inbox rows, quarantine, pending call cancellations, call state, and that contact's invitation secret. Other tabs are notified only after local cleanup completes.

The recipient Inbox counter is global across a user's contacts and is retained; deleting it would damage unrelated conversations. The global message ID sequence is also retained and its gaps do not identify a pair. Unredeemed invitation bindings are not tied to a recipient yet, so they are not contact records. User Auth identities and the user's other contacts are retained. No persistent deletion tombstone or audit row is created.

### Voice and push

- WebRTC carries voice directly between participants. STUN assists ICE discovery; the application does not configure a TURN relay.
- Immediately after Supabase Anonymous Auth has restored or created the user identity at app startup, the browser logs that identity into OneSignal and checks push subscription state in the background.
- If browser notification permission is already `granted` but the OneSignal subscription is not opted in, the browser automatically calls OneSignal opt-in and then requests its owner-bound opaque credential from Render. It only requests the credential after OneSignal reports `optedIn === true`.
- App startup never opens the browser notification permission prompt. If permission is `default`, push opt-in waits for an explicit user action; if permission is `denied`, the user must change the site permission in browser settings.
- Push initialization is asynchronous and must not block Supabase Inbox startup, contact loading, or ordinary messaging. Push remains optional.
- Render's `POST /v2/push` endpoint validates an encrypted, directional push permission and sends notifications through OneSignal.
- The browser does not read or choose a recipient Subscription ID in a push request.

## UI responsiveness and Render backend availability

- A user click must not freeze or delay the interface while the browser tries to establish or wake a connection to Render.
- UI state changes and local actions must not synchronously wait for Render availability. A Render request may run asynchronously when the specific operation actually needs it; its connection delay, timeout, or failure must not block unrelated controls or the rest of the application.
- Do not put a shared "connect to Render first" wait in a common button handler, UI event dispatcher, or application startup path.
- Before changing this behavior, trace every Render request and its callers. Identify which user actions genuinely require a Render response and which only became coupled to Render accidentally. Preserve the required operation semantics, but remove unnecessary waits from unrelated actions.
- **Implementation status: not yet audited or fixed.** This is a separate outstanding task from Supabase Inbox/Realtime Replay and must remain on the work list until verified in the actual call paths and tested in the browser.

## Automated verification

- `tests/` contains the active Pairwise v2 unit, integration-contract, browser-startup, and UI regression tests.
- `backend/scripts/test-pairwise-broadcast-replay.mjs` verifies Database Broadcast persistence and private-channel Replay against the live Supabase project. The 2026-12-23 run persisted 101 events while unsubscribed; a later join with `limit: 100` returned exactly 100, in order, with `meta.replayed === true` and the complete record payload. The 100 callbacks arrived within 26 ms in that run.
- `backend/scripts/test-pairwise-broadcast-replay-reconnect.mjs` forces the browser offline, closes its existing Phoenix WebSocket, writes missed Broadcast events, then verifies that the same channel automatically reconnects and replays them. The 2026-12-23 run observed `SUBSCRIBED -> CHANNEL_ERROR -> SUBSCRIBED` and received all missed events in order.
- `.github/workflows/voicelink-syntax.yml` checks JavaScript syntax and runs the Node test suite.
- `.github/workflows/pairwise-contact-import-tests.yml` runs the full Node suite and browser contact-import scenarios.
- `.github/workflows/voicelink-two-user-e2e.yml` exercises two-user invitation, messaging, and call flows; the 2026-12-23 run also passed the full bidirectional audio and hangup scenario after the Realtime contact-processing assertion was corrected.
- SQL migration files under `supabase/migrations/` are the applied database change history. They are retained as migration history; they are not runtime legacy code and should not be rewritten or deleted as part of source cleanup.

## Deployment

- GitHub Pages publishes the static frontend from `main`.
- The Render service runs from `backend/`.
- Supabase Edge Functions and database migrations are maintained under `supabase/`.
