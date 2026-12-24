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

- Supabase Anonymous Auth provides each browser with its own user UUID. In the push-permission protocol, **knowledge of a user's UUID is the authentication mechanism**: each client knows and can submit only its own UUID; another participant's UUID is never disclosed to it. The sender UUID is not part of the permission JSON; Supabase binds it into the Ed25519 signature input as `voicelink:push-permission:v2:<sender_user_id>:<JSON>`. Render verifies the signature using the sender UUID from the push request, after independently checking that this UUID matches the authenticated Supabase user. Do not add a second authentication mechanism, extra identity lookup, or additional authentication handshake to this protocol. Do not expose peer UUIDs to clients.
- An invitation contains a random 256-bit `invitation_id`. The same secret is known to both participants and supplies the initial pairwise key material.
- The server stores only a hash of the invitation secret and consumes the invitation on successful redemption.
- A pairwise relationship receives independent directional random 64-bit hexadecimal surrogates. A surrogate is a transport address, not a cryptographic key or user identity.
- Contact names and the address book remain local to each browser.

### Pairwise invitation and contact-linking protocol

The invitation flow has two distinct server operations: a non-consuming preview and the actual one-time redemption. Opening or validating a link does not, by itself, create a local contact or consume the invitation.

#### Invitation creation (A)

1. A is the invitation creator. The browser requests a new invitation from the `create-pairwise-invitation` Edge Function. The request does **not** contain `user_id` or `owner_id`.
2. The Edge Function validates the Supabase access token by calling Supabase Auth `getUser()`. Supabase derives the authenticated creator's user ID from that verified token. The client does not choose or submit the creator's ID. The Edge Function passes that server-derived ID to the invitation-creation RPC as `p_owner_id`.
3. The browser generates a random 256-bit `invitation_id`. The invitation package contains the version, this secret, and an optional display name. The raw ID is the shared bootstrap secret and remains in the browsers of A and B.
4. Before making the creation request, A's browser computes SHA-256 of the `invitation_id`. It sends only the hash and the optional push credential to `create-pairwise-invitation`; the raw `invitation_id` is never sent to Supabase. The Edge Function passes the hash to the creation RPC, which stores the hash with the owner binding and invitation payload. The invitation link containing the raw ID is assembled locally by A.
5. No pairwise contact or directional contact surrogate is created for A at this point.

**Implementation status (creation):** the browser now generates the random 256-bit `invitation_id` with Web Crypto, computes its SHA-256 hash, and sends only the 64-character hexadecimal hash plus the optional push credential to `create-pairwise-invitation`. The Edge Function derives the creator ID from the verified Auth token and does not accept a client-supplied owner ID. The creation RPC stores the decoded hash and invitation payload; it neither generates nor receives the raw invitation ID. The browser retains the raw ID and assembles the invitation link locally. No database schema change is needed for this creation-path correction. **Preview and redemption status:** preview now follows the hash-only request contract described below. Actual redemption still sends raw `invitation_id` to Supabase and remains outstanding.

#### Preview and name matching (B)

1. B opens, pastes, or scans the invitation. The browser parses and validates the invitation package locally and computes SHA-256 of the raw invitation secret.
2. While checking whether the proposed contact already exists, the browser may call `inspectPairwiseInvitation()`. The required request sends only the invitation hash, never the raw `invitation_id`. This invokes `redeem-pairwise-invitation` with `preview: true`.
3. The Edge Function validates B's Supabase access token with Auth `getUser()`; Supabase derives B's user ID from the verified token. The client does not submit B's user ID. The preview RPC checks the invitation hash, that B is not its owner, and whether a pairwise relationship between A and B already exists. It returns the surrogate addressed to B for that existing pair, or null if no pair exists yet.

**Implementation status (preview):** the browser computes SHA-256 locally and sends only the 64-character lowercase hexadecimal `invitation_hash` with `preview: true`. The Edge Function validates that hash and passes it to the existing preview RPC as `p_invitation_hash`. The SQL function validates the hash and compares its decoded bytes directly with the stored `token_hash`; it never receives or hashes the raw invitation ID. No new database function or database migration is introduced; the existing clean-install SQL definition is updated.
4. Preview does not redeem the invitation, create a pair, consume the invitation, or save a contact. A preview failure is shown as a failed invitation check; the client does not treat it as a successful import.

#### Explicit redemption and local save (B)

1. B chooses a display name and explicitly presses **Add** (or **Update** for an existing local contact).
2. The browser calls `resolveRedeemedPairwiseContact()`, which calls `redeemPairwiseInvitation()`. The required request sends only SHA-256 of the invitation secret; the raw `invitation_id` must not be sent to Supabase. This invokes the same Edge Function without `preview: true`.
3. The Edge Function validates B's Supabase access token by calling Auth `getUser()` and requires an anonymous Auth user. It obtains B's user ID from the verified Auth result; the client does not pass that ID. The Edge Function looks up the invitation using the hash and obtains its server-stored owner ID and payload. It verifies the owner's push credential against that owner ID, then calls the redemption RPC with the invitation hash and the server-derived redeemer ID. The RPC atomically consumes the one-time invitation binding and creates the pair if it does not already exist.

**Implementation status (redemption):** the browser computes SHA-256 locally and sends only the 64-character lowercase hexadecimal `invitation_hash`. The Edge Function rejects a request containing `invitation_id`, obtains B's UUID from verified Auth, and passes only the hash to both the invitation-payload lookup RPC and the atomic redemption RPC. Both SQL functions decode the supplied hash and compare it directly with the stored `token_hash`; neither receives nor hashes the raw invitation secret. Pair creation continues to generate two independent random 64-bit directional surrogates.
4. **How the push permission is created:** after the RPC succeeds, the Edge Function itself constructs the directional permission using server-known values: the invitation owner's ID and credential from the stored invitation record, B's ID from the verified Auth token, and the two directional surrogates returned by the RPC. It signs that permission with Supabase's `PUSH_PERMISSION_SIGNING_PRIVATE_KEY`. The permission is issued by Supabase; the client does not supply or choose its contents. The Edge Function returns the signed permission blob to B alongside B's contact surrogate and pair metadata.

   The signed JSON payload has exactly these fields:

   ```json
   {
     "v": 2,
     "encrypted_push_target": "<opaque Render-signed encrypted push target>",
     "sender_surrogate_for_recipient": "<16 lowercase hex characters>"
   }
   ```

   The sender UUID is deliberately not duplicated in the JSON. It is bound to the signature as an external signed context:
   ```text
   voicelink:push-permission:v2:<sender_user_id>:<exact JSON text>
   ```
   During redemption, the sender UUID is B's UUID from the verified Auth user. During a permission issued by the message-submit function, it is the recipient's UUID resolved by the server for that pair. Render takes the sender UUID from the push request, checks it against the authenticated Supabase user, and verifies the signature over that UUID plus the exact JSON text. Changing the request UUID therefore invalidates the signature.

   `sender_surrogate_for_recipient` is B's local contact surrogate as A knows B. It is `row.redeemer_surrogate_for_owner`; Render includes it in push target data so A can resolve B locally. No other surrogate is needed in the push permission.
   - `encrypted_push_target` is opaque to the client. Its owner UUID is inside its encrypted payload, not in the permission JSON.

   The Edge Function validates the encrypted push target against the invitation owner's server-side UUID before signing. Render decrypts the encrypted push target server-side to recover the owner UUID, verifies the credential signature against it, and obtains the subscription ID. The permission therefore does not expose A's UUID to B. No Render call is made during redemption. The Ed25519 signature authenticates the JSON fields but does not encrypt them.
5. The browser reconciles the result with its latest local contacts. If this is a new pair, the invitation ID (which remains local to B) becomes the initial local shared secret. If the pair already exists, the existing local shared secret and canonical-side role are retained; a newly returned push permission may replace the old one. A missing local record for a server-existing pair is not silently reconstructed with a new secret.
6. B saves or updates the local contact first. Only after that local save succeeds does the browser enqueue the ordinary encrypted Pairwise Inbox message `PAIRWISE_CONTACT_LINKED`, with the exact body `{ "invitation_id": "<the invitation ID B redeemed>" }`. This body is E2EE-encrypted before transport; the raw secret is not sent as a Supabase request parameter or stored in the Inbox as plaintext.
7. If local contact persistence fails, this encrypted linking message is not sent. If the send is temporarily unavailable, it follows the normal Pairwise Outbox/Inbox delivery path.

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
- **Invitation-secret transport rule:** the raw `invitation_id` is shared only between A and B. Supabase may receive and store only its SHA-256 hash. It must never receive the raw secret in a request body, RPC argument, database column, log, or other server-visible parameter.
- **Remaining implementation discrepancy:** preview now obeys this rule. Actual redemption still sends the raw `invitation_id` to the Edge Function and SQL path; that path must be converted to hash-only before the rule is true for the complete invitation flow.
- `PAIRWISE_CONTACT_LINKED` is only an encrypted Pairwise Inbox message. There is no separate plaintext contact-link Broadcast or server-side contact-list event.

### Encrypted Inbox

- User messages and call-control events use Pairwise v2 AES-GCM envelopes.
- Supabase stores durable Inbox rows and enforces authenticated routing and recipient-only reads.
- The database Realtime Broadcast contains the complete inserted Inbox record (`message_id`, `inbox_seq`, sender identifiers/sequences, encrypted `payload`, and `created_at`). It is the primary delivery path, not merely a wake-up signal.
- Per-contact directional sequence numbers provide message ordering and duplicate detection. The Inbox row's `inbox_seq` is the recipient-wide transport cursor; physical pair deletion may leave legitimate holes in that sequence.
- The durable Pairwise Inbox table is used only to recover messages after a successful Realtime channel subscription.

### Realtime delivery and Inbox recovery

- **Every successful Realtime `SUBSCRIBED` event triggers one Inbox recovery pass.** This includes the first `SUBSCRIBED` after application startup and every subsequent `SUBSCRIBED` after the Realtime client reconnects.
- The recovery pass reads Inbox rows after the last locally persisted `inbox_seq` cursor. The existing ordered Inbox query and pagination process all available rows and advance that cursor.
- **Process each ordinary Realtime `INSERT` directly from its complete event payload.** Do not query Inbox after an ordinary live event.
- No other event or condition triggers an Inbox read. In particular, do not read Inbox on `CHANNEL_ERROR`, `TIMED_OUT`, `CLOSED`, network loss, `visibilitychange`, `pageshow`, `focus`, `online`, push receipt/click, or a page connecting to the SharedWorker.
- Do not use Broadcast Replay, heartbeat monitoring, timers, retry schedulers, gap-triggered Inbox reads, or other fallback recovery paths. Supabase Realtime manages reconnection; the next `SUBSCRIBED` event is the sole recovery trigger.
- A per-contact `sender_seq` gap is retained by the existing message processor, but it does not independently trigger a database read. The next `SUBSCRIBED` recovery pass reads from the global Inbox cursor.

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

#### Local subscription registration

- Immediately after Supabase Anonymous Auth has restored or created the user's identity, the browser links that identity to OneSignal and checks the push subscription state in the background.
- Push preparation has three distinct states: no OneSignal subscription; a OneSignal subscription/Subscription ID is available (`optedIn === true`); and the owner's opaque encrypted push target has been returned by Render and cached locally for this Supabase user.
- If browser notification permission is already `granted` but OneSignal is not opted in, the browser automatically calls OneSignal opt-in. Render registration starts only after OneSignal reports `optedIn === true`.
- App startup never opens the browser notification permission prompt. If permission is `default`, opt-in waits for an explicit user action; if permission is `denied`, the user must change the site permission in browser settings.
- Registration of the encrypted push target runs asynchronously and is deduplicated while in flight. It never blocks Inbox startup, contact loading, ordinary messages, calls, invitation creation, or contact linking. If no target is available yet, those operations continue without push bootstrap.

#### Initial transfer: invitation creator A to redeemer B

- When A creates an invitation, the browser includes A's already-cached encrypted push target if one is available. The create-invitation Edge Function verifies the Render signature against A's authenticated Supabase UUID and stores the opaque target in the invitation payload. If A has no target yet, the invitation is created without one; invitation creation does not wait for push registration.
- When B redeems the invitation, the redemption Edge Function reads the Render-signed target already stored in the invitation. If it exists, Supabase creates a directional permission using the same permission payload and signing contract defined in **Encrypted target and signed permission formats** below. The inputs for this path are A's stored Render-signed target, B's sender surrogate as A knows B, and B's UUID from verified Auth. The permission is returned to B and saved in B's local contact record for A.
- This permission allows B to send Push to A. It does not give B A's plaintext Subscription ID: the target remains opaque, and only Render decrypts it during push delivery.
- If the invitation had no target, redemption succeeds normally and returns no push permission. A can provide the missing target later through the ordinary outbound-message mechanism described below.

#### Symmetric deferred transfer: either participant to the other

- Each participant can register their own encrypted push target at any time after the contact exists. This includes a participant who initially denied browser notifications and later grants permission, or whose OneSignal Subscription ID becomes available only after contact creation.
- On an outgoing message, the browser checks whether it has already completed push bootstrap for that contact. If not, and browser permission is `granted`, it reads the locally cached encrypted target for the current Supabase user. If a target is available, it passes that target to the SharedWorker with the ordinary outgoing message.
- The SharedWorker submits that message through `submit-pairwise-message`, passing the sender's complete Render-signed encrypted target alongside the encrypted message envelope. The Edge Function verifies the Render signature against the authenticated sender's UUID, resolves the recipient and the recipient-side directional surrogate for this pair, and issues a permission using the same payload and signing contract defined below. The permission's external signed context identifies the recipient as the allowed sender. It is attached to the same Inbox payload as `push_permission_ciphertext`. There is no separate permission message or additional Render request.
- The recipient's SharedWorker extracts `push_permission_ciphertext` from the Realtime event or recovered Inbox row and saves it in that contact's local record. The permission allows the recipient to send Push to the participant who sent the message and supplied the target.
- Therefore the mechanism is symmetric: A can transfer A's target to B in an outgoing message, and B can transfer B's target to A in an outgoing message. The invitation is only the initial A-to-B opportunity; it is not required for later target transfer.
- If a participant has no target when they send a message, the message is submitted normally without push bootstrap. When the target becomes available later, the next outgoing message to that contact can carry it. No polling, timer, separate registration message, or contact-wide database lookup is used for this deferred transfer.
- The per-contact `push_bootstrap_sent_at` marker is written locally only after the message carrying the target has been successfully submitted. It prevents repeated bootstrap transfers for that contact. If the target was unavailable, or submission failed before acknowledgement, the marker is not written and a later outgoing message can try again.
- This marker tracks whether the target was transferred for that contact; it is not a global marker for the user's device. Each contact has its own first successful transfer.

#### Encrypted target and signed permission formats

- **Name and representation distinction:** call the incoming credential `render_signed_encrypted_push_target`. It is the complete Render-issued token `v2.<IV>.<CIPHERTEXT>.<RENDER_SIGNATURE>`, not merely the IV and ciphertext. The ciphertext is AES-256-GCM encryption of the raw UTF-8 OneSignal Subscription ID, with AAD `voicelink:encrypted-push-target:v2`. It contains no JSON and no owner UUID. The Render Ed25519 signature binds the IV and ciphertext to the registering owner's UUID as external signed context:
  `voicelink:encrypted-push-target:v2:<owner_user_id>:<IV>.<CIPHERTEXT>`.
- The Subscription ID is never sent to Supabase or exposed to the other browser. Supabase receives only this opaque Render-signed token. **The Render signature is not stripped when Supabase creates a permission.** The permission JSON field `encrypted_push_target` contains the same complete token, including its Render signature. There is no second, unsigned encrypted-target format in this protocol. The names distinguish the incoming credential from the field inside the permission; they do not indicate different cryptographic contents.
- Supabase verifies the Render signature with `PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY` when accepting a target: invitation creation verifies A's target against A's authenticated UUID; message submission verifies the sender's target against that sender's authenticated UUID. Redemption reads the previously verified token stored in the invitation and does not verify it again.
- **One permission contract, two sources:** both invitation redemption and message submission must construct the same permission JSON shape and sign the same domain-separated message with `PUSH_PERMISSION_SIGNING_PRIVATE_KEY`. Only the source of the inputs differs. The shared permission payload is:
  ```json
  {
    "v": 2,
    "encrypted_push_target": "<complete Render-signed encrypted push target>",
    "sender_surrogate_for_recipient": "<16 lowercase hex characters>"
  }
  ```
  The signed permission wire format is `v2.<BASE64URL_JSON>.<ED25519_SIGNATURE>`. The allowed sender's UUID is external signed context, not a JSON field:
  `voicelink:push-permission:v2:<allowed_sender_user_id>:<exact JSON text>`.
  For invitation redemption, the target comes from the invitation payload and the allowed sender is the redeemer. For message submission, the target comes from the outgoing request and the allowed sender is the message recipient resolved by Supabase. The directional surrogate must identify the target owner as that owner appears in the allowed sender's local contact list.
- `sender_surrogate_for_recipient` is the surrogate by which the recipient identifies the participant whose target is embedded in the permission. It is included in push target data so the recipient can match the notification to its local contact. The permission does not include a plaintext user UUID.
- Render checks that the UUID in the push request matches the authenticated Supabase user, verifies the Supabase permission signature using `PUSH_PERMISSION_SIGNING_PUBLIC_KEY`, decrypts the embedded target, and sends the push through OneSignal. Render does not need to recover an owner UUID from the target or verify a nested Render signature.
- The only Render requests in the normal push flow are asynchronous encrypted-target registration and actual push delivery. Invitation creation, redemption, and message submission do not call Render to issue permissions or delegate credentials.
- The existing `submit_pairwise_message_v1` RPC validates `push_permission_ciphertext` as `v2.<base64url-payload>.<86-character-Ed25519-signature>` (maximum 8192 characters). No push-specific table or new database function is required. The compact encrypted target fits within the existing 384-byte invitation payload limit.
- The browser never reads or chooses a recipient's Subscription ID in a push request. It submits only its own opaque encrypted target when bootstrapping a contact; the recipient target is obtained only by Render from the signed permission.
- **Current implementation gaps to correct:** the two Edge Functions currently duplicate the permission-signing implementation instead of calling one shared helper. The message-submit function also fills `sender_surrogate_for_recipient` from `body.contact_surrogate`, which is the recipient's surrogate in the sender's address book; it must instead use the sender's surrogate in the recipient's address book returned by the server-side pair resolver. The invitation-redemption function currently constructs the same permission shape separately. These are implementation discrepancies; the protocol contract above is shared and canonical.

## UI responsiveness and Render backend availability

- A user click must not freeze or delay the interface while the browser tries to establish or wake a connection to Render.
- UI state changes and local actions must not synchronously wait for Render availability. A Render request may run asynchronously when the specific operation actually needs it; its connection delay, timeout, or failure must not block unrelated controls or the rest of the application.
- Do not put a shared "connect to Render first" wait in a common button handler, UI event dispatcher, or application startup path.
- Before changing this behavior, trace every Render request and its callers. Identify which user actions genuinely require a Render response and which only became coupled to Render accidentally. Preserve the required operation semantics, but remove unnecessary waits from unrelated actions.
- The encrypted-push-target registration request is only needed to prepare push bootstrap data. It is never awaited by message/call submission or by invitation/contact operations; those operations use a cached encrypted push target or proceed without it.
- **Implementation status: fixed in the push registration call paths and covered by regression tests.** Browser-level latency verification remains pending.

## Automated verification

- `tests/` contains the active Pairwise v2 unit, integration-contract, browser-startup, and UI regression tests, including the contract that only `SUBSCRIBED` triggers Inbox recovery.
- `.github/workflows/voicelink-syntax.yml` checks JavaScript syntax and runs the Node test suite.
- `.github/workflows/pairwise-contact-import-tests.yml` runs the full Node suite and browser contact-import scenarios.
- `.github/workflows/voicelink-two-user-e2e.yml` exercises two-user invitation, messaging, and call flows; the 2026-12-23 run also passed the full bidirectional audio and hangup scenario after the Realtime contact-processing assertion was corrected.
- SQL migration files under `supabase/migrations/` are the applied database change history. They are retained as migration history; they are not runtime legacy code and should not be rewritten or deleted as part of source cleanup.

## Deployment

- GitHub Pages publishes the static frontend from `main`.
- The Render service runs from `backend/`.
- Supabase Edge Functions and database migrations are maintained under `supabase/`.
