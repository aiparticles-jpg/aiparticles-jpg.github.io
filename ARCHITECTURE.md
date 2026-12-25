# VoiceLink architecture

This document describes the active Pairwise v2 application. Retired UUID-era contact packages, ntfy signaling, and the abandoned Cloudflare Worker transport are not part of the current design.

## Design principles

- **Absolute service boundary:** Render must never make requests to Supabase (including Supabase Auth). Supabase must never make requests to Render. Neither service may use the other as an identity-verification endpoint. This is a hard architectural invariant.
- Render validates push requests locally using the supplied `user_id`, the signed permission, its configured cryptographic keys, and the request fields. It must not obtain or confirm that UUID by forwarding a Supabase access token to Supabase.
- Supabase may verify a Render signature locally using the configured Render public key. This is cryptographic verification inside Supabase, not a request to Render.

- At equal correctness and security, minimize bytes stored or transmitted and minimize the number of network transfers.
- Do not duplicate information or add optional acknowledgements, checks, fallbacks, or defensive layers without a distinct requirement.
- A successful verification step establishes its stated invariant. Do not repeat it later unless a later step receives a new, independently untrusted value.
- Prefer the smallest protocol and implementation that meet the required behavior. Every field, request, state, and check must have a concrete purpose.

## iOS Home Screen Web App and Push

- The app serves `/manifest.webmanifest` with `id` and `start_url` set to the site root, `scope: /`, and `display: standalone`. The manifest provides the 512px app icon; the HTML head provides the 180px Apple touch icon and iOS web-app metadata.
- iOS/iPadOS Web Push requires version 16.4 or later and the site to be added to the Home Screen and launched from that icon. A normal browser tab on iOS cannot request Web Push permission.
- In an iOS browser tab, the invitation screen explains how to add VoiceLink to the Home Screen and hides the push-enable action. In the installed Home Screen app, the existing `Включить уведомления` action requests permission through the existing OneSignal SDK; no separate iOS push transport or native APNs credentials are used.
- The OneSignal service worker remains the existing root `/OneSignalSDKWorker.js`; no second service worker is registered.

## Components

### Browser application

The frontend is a static application served from GitHub Pages. It owns presentation, local contact names, local conversation history, invitation handling, cryptography, and WebRTC media.

The active local database is `voicelink-local-pairwise-v2`. Startup does not migrate the retired local database or import old contacts. `getLocalPairwiseContacts()` reads the address book only from browser IndexedDB. There is no Supabase RPC or SQL function that enumerates or returns contact lists. `private.resolve_pairwise_contact_v1` resolves one already-known local surrogate for one server operation; it is not a contact-list API.

### Database function scope and push-key ownership

- Invitation creation is performed by the service-only SQL RPC `create_pairwise_invitation_with_payload_v1(uuid, text, jsonb)`. The browser creates the raw 256-bit invitation bootstrap key and its SHA-256 hash; the Edge Function passes only the lowercase 64-character hash to SQL. SQL decodes that hash into the 32-byte `token_hash` primary key and stores the payload. SQL does not generate, receive, or return the raw invitation bootstrap key.
- The RPC returns `void`. Its only execution grant is to `service_role`; `anon`, `authenticated`, and `PUBLIC` cannot execute it.
- `get_pairwise_sender_heads_v1()` was removed. The current Inbox recovery contract does not use a separate sender-head query.
- `get_push_permission_key_for_service_v1()` was removed. The Render backend reads `PUSH_PERMISSION_AES256GCM_KEY` from its own environment; it does not fetch the AES key from Vault through SQL.
- The obsolete Vault entry `voicelink-push-permission-aes256gcm-v1` was deleted after confirming that no active code reads it. The AES-256-GCM key remains only in Render's `PUSH_PERMISSION_AES256GCM_KEY` environment. Render does not fetch it from Supabase Vault. Ed25519 signing keys are separate.

### Identity and contact addressing

- Supabase Auth access tokens identify the authenticated user to Supabase; database functions derive the caller with `auth.uid()` wherever possible. The server may use both participants' Supabase Auth UUIDs internally because they are stored in the private pair relationship table. **A client must never receive or be able to query the other participant's Supabase UUID.** Do not put peer UUIDs in browser-visible RPC results, Edge Function responses, message payloads, Realtime records, or push payloads. Client-facing contact addressing uses only the viewer-specific random pairwise surrogate.
- The browser knows its own Supabase UUID; it must never learn another participant's UUID. The own UUID is deliberately supplied as `user_id` in the `/v2/push` request and is required for verification of the signed permission context. Render uses the supplied value as the candidate identity context and verifies the permission against it; it must not obtain the UUID from Supabase or validate a Supabase access token. The browser must never supply a peer UUID.
- An invitation contains a random 256-bit `invitation_id`. The same secret is known to both participants and supplies the initial pairwise key material.
- The server stores only a hash of the invitation bootstrap key and consumes the invitation on successful redemption.
- A pairwise relationship receives independent directional random 64-bit hexadecimal surrogates. A surrogate is a transport address, not a cryptographic key or user identity.
- Contact names and the address book remain local to each browser.
- Each local contact retains the SHA-256 fingerprint of the invitation that established the pair. This is a non-secret local association identifier, not key material; it remains unchanged when bootstrap and directional encryption keys rotate. Reusing the same invitation is detected from this fingerprint before contacting Supabase. The raw invitation bootstrap key is not retained for this purpose, and no server schema or RPC is added. The browser computes and persists this fingerprint at the local contact-save boundary from the exact invitation being redeemed; it does not rely on an optional field returned by an earlier flow stage.
- Each local contact retains the SHA-256 fingerprint of the invitation that established the pair. This is a non-secret local association identifier, not key material; it remains unchanged when bootstrap and directional encryption keys rotate. Reusing the same invitation is detected from this fingerprint before contacting Supabase. The raw invitation bootstrap key is not retained for this purpose, and no server schema or RPC is added.

### Supabase UUID confidentiality

- Supabase Auth UUIDs are internal routing/ownership identifiers. Supabase SQL and Edge Functions may use them internally; the browser may know its own UUID but must never learn another participant's UUID. Browser-facing functions and data paths expose only the browser's own local pairwise surrogate for the other participant.
- The browser's own `user_id` is required in the `/v2/push` request. It is the identity context against which Render verifies the Supabase-signed permission. The permission signature binds the allowed-sender UUID as external signed context; Render verifies the signature using the request's `user_id`. This is the agreed proof-of-knowledge check: the request must supply the UUID for which that permission was signed. Do not remove this field or replace it with a Supabase access token.
- The same own-UUID proof-of-knowledge rule applies to `/v2/register`: the browser sends its own Supabase UUID and its own OneSignal Subscription ID in `{ "user_id": "<own Supabase UUID>", "subscription_id": "<own OneSignal Subscription ID>" }`, with no `Authorization` header or Supabase access token. Render validates both UUID formats, encrypts the supplied Subscription ID, and binds the returned encrypted push target's signature to the owner UUID. Render does not call OneSignal to look up a subscription and does not verify the UUID with Supabase. Knowledge of the UUID is the agreed caller proof; the request is transported over HTTPS.

### Pairwise invitation and contact-linking protocol

The invitation flow has two distinct server operations: a non-consuming preview and the actual one-time redemption. Opening or validating a link does not, by itself, create a local contact or consume the invitation.

#### Invitation creation (A)

1. A is the invitation creator. The browser requests a new invitation from the `create-pairwise-invitation` Edge Function. The request does **not** contain `user_id` or `owner_id`.
2. The Edge Function validates the Supabase access token by calling Supabase Auth `getUser()`. Supabase derives the authenticated creator's user ID from that verified token. The client does not choose or submit the creator's ID. The Edge Function passes that server-derived ID to the invitation-creation RPC as `p_owner_id`.
3. The browser generates a random 256-bit `invitation_id`. The invitation package contains the version, this secret, and an optional display name. The raw ID is the invitation bootstrap key and remains in the browsers of A and B.
4. Before making the creation request, A's browser computes SHA-256 of the `invitation_id`. It sends only the hash and optional `signed_encrypted_push_target` to `create-pairwise-invitation`; the raw `invitation_id` is never sent to Supabase. The Edge Function passes the hash to the creation RPC, which stores the hash with the owner binding and invitation payload. The invitation link containing the raw ID is assembled locally by A.
5. No pairwise contact or directional contact surrogate is created for A at this point.

**Implementation status (creation):** the browser generates the random 256-bit `invitation_id` with Web Crypto, computes its SHA-256 hash, and sends only the 64-character lowercase hexadecimal hash plus optional `signed_encrypted_push_target` to `create-pairwise-invitation`. The Edge Function verifies the Render signature, strips it, and stores only the unsigned `encrypted_push_target`. The Edge Function derives the creator ID from the verified Auth token and does not accept a client-supplied owner ID. The SQL RPC contract is `create_pairwise_invitation_with_payload_v1(p_owner_id uuid, p_invitation_hash text, p_invitation_payload jsonb)`: it validates the hash, decodes those 32 bytes into `token_hash`, stores the owner binding and payload, and returns no invitation ID. It neither generates nor receives the raw invitation ID. The browser retains the raw ID and assembles the invitation link locally. The RPC is executable only by `service_role`; no browser role can call it directly. Preview and redemption use the same hash-only contract.

#### Preview and name matching (B)

1. B opens, pastes, or scans the invitation. The browser parses and validates the invitation package locally and computes SHA-256 of the raw invitation bootstrap key.
2. While checking whether the proposed contact already exists, the browser may call `inspectPairwiseInvitation()`. The required request sends only the invitation hash, never the raw `invitation_id`. This invokes `redeem-pairwise-invitation` with `preview: true`.
3. The Edge Function validates B's Supabase access token with Auth `getUser()`; Supabase derives B's user ID from the verified token. The client does not submit B's user ID. The preview RPC checks the invitation hash, that B is not its owner, and whether a pairwise relationship between A and B already exists. It returns the surrogate addressed to B for that existing pair, or null if no pair exists yet.

**Implementation status (preview):** the browser computes SHA-256 locally and sends only the 64-character lowercase hexadecimal `invitation_hash` with `preview: true`. The Edge Function validates that hash and passes it to the existing preview RPC as `p_invitation_hash`. The SQL function validates the hash and compares its decoded bytes directly with the stored `token_hash`; it never receives or hashes the raw invitation ID. No new database function was introduced; the existing preview SQL function was replaced in place to accept the hash.
4. Preview does not redeem the invitation, create a pair, consume the invitation, or save a contact. If it identifies an existing pair, the browser blocks the invitation and displays **«Этот контакт у вас уже существует»**; it does not offer Update. A preview failure is shown as a failed invitation check; the client does not treat it as a successful import.

#### Explicit redemption and local save (B)

1. B may proceed only when preview confirms that no pairwise relationship exists. B chooses a display name and explicitly presses **Add**. An existing pair is rejected; the UI does not offer Update.
2. The browser calls `resolveRedeemedPairwiseContact()`, which calls `redeemPairwiseInvitation()`. The required request sends only SHA-256 of the invitation bootstrap key; the raw `invitation_id` must not be sent to Supabase. This invokes the same Edge Function without `preview: true`.
3. The Edge Function validates B's Supabase access token by calling Auth `getUser()` and requires an anonymous Auth user. It obtains B's user ID from the verified Auth result; the client does not pass that ID. The Edge Function looks up the invitation using the hash and obtains its server-stored owner ID and payload, including the already-verified unsigned `encrypted_push_target`. It then calls the atomic redemption RPC with the same `invitation_hash` and the server-derived redeemer ID; it does not verify a Render signature again. The RPC takes the pair advisory lock and rejects an existing pair before deleting/consuming the invitation, closing the race where a pair is created after preview.

**Implementation status (redemption):** the browser computes SHA-256 locally and sends only the 64-character lowercase hexadecimal `invitation_hash`. The Edge Function rejects a request containing `invitation_id` and obtains B's UUID from verified Auth. The preview, payload lookup, and atomic redemption SQL functions now all accept `p_invitation_hash` and compare `decode(p_invitation_hash, 'hex')` directly with the stored `token_hash`. Their old `p_invitation_id` signatures were dropped and replaced in place; no new SQL function was added. The raw invitation bootstrap key is not sent to Supabase. Pair creation continues to generate two independent random 64-bit directional surrogates.
4. **How the push permission is created:** after the RPC succeeds, the Edge Function constructs the directional permission using the already-verified unsigned `encrypted_push_target` from the stored invitation payload. It obtains B's UUID from verified Auth and uses `redeemer_surrogate_for_owner`, returned by the atomic redemption RPC, as B's surrogate in A's contact list. It calls the shared permission-signing helper, which signs with Supabase's `PUSH_PERMISSION_SIGNING_PRIVATE_KEY`. The permission is issued by Supabase; the client does not supply or choose its contents. The Edge Function returns the signed permission blob to B alongside B's contact surrogate and pair metadata.

   The signed JSON payload has exactly these fields:

   ```json
   {
     "v": 2,
     "encrypted_push_target": "<unsigned encrypted push target: v1.<IV>.<CIPHERTEXT>>",
     "sender_surrogate_for_recipient": "<16 lowercase hex characters>"
   }
   ```

   The sender UUID is deliberately not duplicated in the JSON. It is bound to the signature as an external signed context:
   ```text
   voicelink:push-permission:v2:<sender_user_id>:<exact JSON text>
   ```
   During redemption, the allowed-sender UUID is B's UUID obtained by Supabase from B's authenticated session. During a permission issued by the message-submit function, it is the recipient's UUID resolved by Supabase for that pair. Render takes the allowed-sender UUID from the required `user_id` field in the `/v2/push` request and verifies the signature over that UUID plus the exact JSON text. It does not check the value against Supabase Auth and does not contact Supabase. Changing the request UUID invalidates the signature.

   `sender_surrogate_for_recipient` is B's local contact surrogate as A knows B. During invitation redemption it is the existing `redeemer_surrogate_for_owner` result. During message submission it is returned with the recipient UUID by `resolve_pairwise_push_permission_target_v1`. Render includes the surrogate in push target data so the target owner can resolve the allowed sender locally.
   - `encrypted_push_target` is only the encrypted Subscription ID. It contains no owner UUID; the Render signature that was verified before this value was stored is not carried into the permission.

   The invitation-creation Edge Function verifies the incoming `signed_encrypted_push_target` against the authenticated owner's UUID, strips the Render signature, and stores only the resulting unsigned `encrypted_push_target`. Redemption reuses that already-verified ciphertext and does not repeat the Render-signature check. Render decrypts the ciphertext directly to obtain the Subscription ID. No owner UUID is embedded in the ciphertext or exposed to B. No Render call is made during redemption. The Supabase Ed25519 signature authenticates the permission JSON but does not encrypt it.
5. The browser accepts only a newly created pair. If a pair already exists, the invitation is rejected and no local contact, key, push permission, or conversation state is changed.
6. B saves the new local contact first. The invitation ID remains the temporary bootstrap key for the initial encrypted exchange, and the authenticated creator public key is stored as the peer RSA key. Redemption does not generate a second symmetric key or a pending rotation header. Only after the local save succeeds does the browser enqueue the ordinary encrypted Pairwise Inbox message `PAIRWISE_CONTACT_LINKED`, with the exact body `{ "invitation_id": "<43-character Base64URL 256-bit secret>" }`.
7. If local contact persistence fails, this encrypted linking message is not sent. If the send is temporarily unavailable, it follows the normal Pairwise Outbox/Inbox delivery path.

#### Local display-name allocation

When either participant saves a new contact with an empty display-name field, the browser allocates the next **«Без имени N»** number from the same persistent `generated_contact_name_counter` record in the existing IndexedDB `pairwise_meta` store. This applies both when B redeems A's invitation through the Add Contact screen and when A automatically creates the contact after receiving the authenticated `PAIRWISE_CONTACT_LINKED` message. A's SharedWorker passes the same `generateDisplayNameIfEmpty` option to the same `savePairwiseContact` persistence function; there is no second counter or separate naming algorithm. If the invitation contains A's explicitly entered local contact name, that name is preserved and no automatic number is allocated. This counter is independent of the contact list and is never decremented or reset when a contact is deleted.

Allocation, collision checks, counter advancement, and contact persistence occur in the same IndexedDB read-write transaction covering `pairwise_contacts` and `pairwise_meta`. IndexedDB serializes competing read-write transactions, including saves from different tabs, so two simultaneous creations cannot receive the same number.

For each candidate, the browser checks whether that normalized display name is already used by a local contact. If occupied, it increments the counter and checks the next number; it repeats until it finds a free name, then stores the contact and final counter value atomically. Every attempted number remains consumed, including skipped occupied numbers. A manually assigned name matching «Без имени N» also advances/reserves the counter through N, so automatic allocation cannot later reuse that number. On an installation that has not yet stored the counter, existing contact names are scanned to initialize its baseline.

Deleting a contact removes the contact and its related local records but does not modify `generated_contact_name_counter`. Thus, after deleting «Без имени 1», the next automatically generated name continues from the last allocated number rather than reusing 1. The IndexedDB schema is unchanged; `pairwise_meta` already exists for Pairwise-local metadata.

#### Automatic local contact creation (A)

1. A's SharedWorker receives B's first Inbox row even though B is not yet in A's local contact list. The normal Inbox processor calls its unknown-sender resolver before processing the row as a known contact.
2. The resolver loads A's locally stored issued invitation IDs. For each issued secret, it attempts to decrypt the incoming envelope under both possible canonical-side roles.
3. It accepts a candidate only when the decrypted message type is `PAIRWISE_CONTACT_LINKED`, its body contains exactly one `invitation_id` field, and that value exactly matches one of A's locally issued invitation bootstrap keys. Exactly one matching decrypt candidate is required.
4. A's SharedWorker then creates A's local contact record using the incoming row's sender surrogate, the matched issued invitation bootstrap key, and the matched canonical-side role. It does not fetch A's address book from the server.
5. The Inbox processor validates the linking message against A's issued-invitation list, advances the normal incoming sequence, and removes the pending row. The app refreshes its contact list after the worker reports the link.
6. A does not need to click an acceptance button. The contact is created locally when the valid encrypted linking message is received and processed.

#### Important distinctions

- **An invitation cannot re-link an existing pair.** If preview identifies an existing pair, B sees «Этот контакт у вас уже существует» and cannot proceed. The atomic redemption RPC independently enforces this under the pair lock and rejects without consuming the invitation. Existing keys, push permissions, contact name, and history remain untouched.
- **Preview is not redemption.** A link can be opened and checked without consuming it. Redemption occurs only after B explicitly chooses Add and the redemption request succeeds.
- **Local persistence precedes notification.** B's contact is saved before B queues `PAIRWISE_CONTACT_LINKED`; a failed local save must not produce the notification.
- **The linking notification is an encrypted Inbox message.** It uses the existing Pairwise message transport and Outbox, not a separate contact-link table or plaintext contact event.
- **The invitation owner is identified locally.** A recognizes B by decrypting the first rotation header with an issued invitation bootstrap key, unwrapping the new outgoing key with the matching locally retained RSA private key, then authenticating the message body. The server does not send A a peer contact list.
- **The first fresh key is generated by Outbox preparation.** B keeps the invitation ID as its bootstrap key through redemption. When the first real outgoing message enters `preparing`, `preparePairwiseOutboxEnvelope()` generates the fresh directional key, wraps it to A's invitation public key, encrypts the rotation header with the invitation bootstrap key, and encrypts that same message body with the new key. This avoids creating a pending key during redemption only to replace it immediately during Outbox preparation.
- **Invitation-bootstrap-key transport rule:** the raw `invitation_id` remains in the invitation package and local browser state because it is the invitation E2EE bootstrap key. Supabase receives only its SHA-256 hash in creation, preview, payload lookup, and redemption requests. The encrypted contact-link message carries the raw invitation ID only inside its client-encrypted body so the invitation owner can match it locally; Supabase sees only ciphertext. The raw bootstrap key must never appear in a Supabase request body, RPC argument, database column, log, or other server-visible plaintext parameter.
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

- Deletion synchronously blocks new sends for the contact and waits for Inbox work plus any already-running Outbox network attempt to settle. In one IndexedDB transaction, it preserves at most the one ordinary `sending` head whose result is still ambiguous, removes its plaintext body, deletes every `pending`/`preparing` message and every later Outbox record, and appends the typed `delete_contact` operation as the final item in that same per-contact queue. It then immediately erases the local contact, symmetric key, retained invitation bootstrap key, conversation/call history, pending Inbox/quarantine rows, per-contact sequences, pending call cancellations, and call state. The current own invitation URL is cleared only when it contains that same pair secret. The temporary send lock is released after this transaction commits; the deleted-contact block remains. The deletion operation is the only contact-specific record retained locally after the transaction, apart from the one immutable `sending` envelope retained solely for an exact retry.
- The recipient-wide Inbox counter and cursor are shared across contacts and are not deleted with one pair. Because physically deleting one pair's Inbox rows leaves sequence holes, the client advances over missing global Inbox sequence values while processing the ordered authoritative Inbox query. Per-contact sender sequences still enforce message ordering and gap detection.
- Sending to an unknown or deleted pair returns the ordinary successful submit acknowledgement but stores no message, creates no pair marker, emits no Realtime event or push, and creates no delivery state. There is no deletion tombstone or retained deleted-pair record. The sender therefore sees an ordinary send acknowledgement, while no delivery receipt arrives.

### Durable Inbox immutability

- A row becomes final when it is inserted into `private.pairwise_inbox_messages`. Its payload and all other fields are read-only after insertion; retries may return the original acknowledgement only when the complete submitted payload matches the stored payload. A retry that changes any part of the payload is an idempotency conflict. Push permission data must be included in the original insert; it cannot be attached to an existing queued row later.
- Realtime Broadcast is emitted only for the row's `INSERT`. There is no Inbox-row update path or update-trigger behavior.

### Multi-tab processing

A SharedWorker coordinates Inbox and Realtime processing across open tabs. Tabs keep independent UI state while receiving conversation and call activity updates from the shared worker. Call ownership is coordinated separately so one contact's call is not duplicated across tabs.

### Pairwise contact deletion

Deletion is silent to the other participant. It does not send a contact-deleted event or create a tombstone. A sender who still has the contact receives the ordinary submit acknowledgement, but no Inbox row or push is created; without an incoming message there is no delivery receipt.

The operation is ordered as follows:

1. The SharedWorker synchronously places a per-contact send barrier. It waits for Inbox work already queued and for the currently active Outbox request, if any, to settle. The active drain checks the barrier after that request and cannot start another ordinary message. The deletion transaction then retains at most one still-ambiguous `sending` message, deletes its plaintext body, removes all `pending` and `preparing` messages and all other later queue records, and appends `delete_contact` as the final record in the same `pairwise_outbox`. A `sending` record already marked with a definitive rejection is discarded: it is known not to have reached the server, and no later ordinary message will be sent for a pair being deleted. If the retained ambiguous message is retried and the server definitively rejects that exact request, the common dispatcher also discards that message and advances to `delete_contact`; an ambiguous result keeps the exact `sending` record at the head. In that same transaction it erases the local contact, secrets, conversation/call history, pending Inbox/quarantine rows, per-contact sequences, pending call cancellations, and call state. Other tabs are notified after commit; the UI never waits for the server. The temporary send barrier is then released, while the deleted-contact block remains.
2. The operation is a local Outbox record with the same `id` field convention as ordinary Outbox records and a local-only status (`pending`, then `sending`). The server receives neither that ID nor the local status. The operation carries only `operation: "delete_contact"` and `contact_surrogate`; it has no message body, encrypted envelope, `sender_seq`, or push target. It is not an encrypted message and consumes no message sequence. Local contact saving rejects reuse of the same surrogate while this operation exists. New ordinary Outbox enqueueing checks for the queued deletion operation inside the same IndexedDB transaction and rejects the enqueue, closing the race with a tab that began sending just before the deletion barrier.
3. The SharedWorker loads pending deletion operations before starting Inbox recovery, treating their surrogates as deleted so late rows are silently ignored and cannot trigger invitation relinking. The ordinary per-contact Outbox drain processes the queue head in order. When the typed deletion operation reaches the head, that same dispatcher calls the existing `delete_pairwise_contact_v1` RPC, and only while Realtime is exactly `SUBSCRIBED`. There is no separate deletion loop or deletion queue. The existing RPC atomically locks the pair against concurrent message submission, deletes both directions of durable Inbox messages and pair-specific sender counters, removes matching Realtime Broadcast records, then deletes the pair identity row last. No new SQL function, table, migration, or server-side queue is introduced.
4. After a successful RPC acknowledgement, the standard Outbox removal path for a `delete_contact` item performs final cleanup in one IndexedDB transaction: it removes the operation, every remaining Outbox record for that contact, and all remaining contact-specific local records. This is an idempotent final sweep; the earlier deletion transaction must already have removed everything not needed for an in-flight retry. If the RPC outcome is ambiguous, the operation remains `sending` and the same idempotent RPC is retried only after a subsequent `SUBSCRIBED` event. A definitive rejection remains blocked for inspection; it does not recreate the contact or its local data. The in-memory deleted-contact block remains for the lifetime of the SharedWorker.

The recipient Inbox counter is global across a user's contacts and is retained; deleting it would damage unrelated conversations. The global message ID sequence is also retained and its gaps do not identify a pair. Unredeemed invitation bindings are not tied to a recipient yet, so they are not contact records. User Auth identities and the user's other contacts are retained. No persistent deletion tombstone or audit row is created.

### Voice and push

#### Parallel startup and local subscription registration

- At application startup, three independent asynchronous branches begin without waiting for one another: (1) OneSignal SDK initialization and subscription preparation, (2) Supabase Anonymous Auth identity restoration/creation, and (3) a fire-and-forget Render wake request. The wake request is sent on every application startup, regardless of whether push permission or a cached push target already exists; it is deliberately started early to overlap Render's free-instance cold-start delay with the user's normal app-startup and contact-entry time.
- The Render wake request is a plain `GET https://signal-backend-9tai.onrender.com/api/health`. The response is deliberately ignored; startup does not wait for it. This is the known working health route used to wake the Render service.
- OneSignal initialization installs a `PushSubscription` `change` listener immediately. If browser notification permission is already `granted`, OneSignal opt-in starts in the background; it never opens the permission prompt during startup. If permission is `default`, opt-in waits for an explicit user action.
- Supabase Auth runs in parallel and returns this browser's own `user_id`. Once it is available, the browser calls `OneSignal.login(user_id)`. If the subscription was ready before login completed, the browser checks its current state; otherwise it waits for the `change` event. Registration starts only after both the Supabase UUID and a ready OneSignal Subscription ID are available.
- The browser reads only its own OneSignal Subscription ID from the local SDK state. It sends that ID and its own Supabase UUID directly to Render; the ID is never sent to Supabase or another browser.
- Render registration accepts exactly `{ "user_id": "<owner UUID>", "subscription_id": "<this browser's OneSignal Subscription ID>" }`. Render encrypts the supplied Subscription ID and signs the result with the owner UUID as external context. The registration route does not call OneSignal's user lookup API or use `ONESIGNAL_REST_API_KEY`; that key remains necessary only for the separate `/v2/push` delivery route. Render does not call Supabase.
- The signed target is cached locally under `user_id` plus a SHA-256 fingerprint of `subscription_id`; the plaintext Subscription ID is not persisted in VoiceLink's database. The current architecture assumes that the OneSignal Subscription ID remains stable for the lifetime of the active browser push subscription. We do not implement planned rotation, periodic refresh, or polling for a replacement ID. The `PushSubscription` change listener reports ready IDs from the SDK; it is not a planned rotation or refresh mechanism. The normal operating assumption is that the ID stays stable. An intentional rotation policy would require a separately agreed lifecycle change. Registration is deduplicated for the exact `(user_id, subscription_id)` pair and never blocks Inbox startup, contact loading, ordinary messages, calls, invitation creation, or contact linking. If no target is available yet, those operations continue without push bootstrap.
- App startup never opens the browser notification permission prompt. If permission is `denied`, the user must change the site permission in browser settings.

#### Initial transfer: invitation creator A to redeemer B

- When A creates an invitation, the browser includes A's already-cached `signed_encrypted_push_target` if one is available. The create-invitation Edge Function verifies the Render signature against A's authenticated Supabase UUID, removes that signature, and stores only the unsigned `encrypted_push_target` in the invitation payload. If A has no target yet, the invitation is created without one; invitation creation does not wait for push registration.
- When B redeems the invitation, the redemption Edge Function reads the unsigned `encrypted_push_target` already stored in the invitation. If it exists, Supabase creates a directional permission using the shared permission helper and contract defined in **Encrypted target and signed permission formats** below. The inputs are A's unsigned target, B's sender surrogate as A knows B, and B's UUID from verified Auth. The permission is returned to B and saved in B's local contact record for A.
- This permission allows B to send Push to A. It does not give B A's plaintext Subscription ID: the target remains opaque, and only Render decrypts it during push delivery.
- If the invitation had no target, redemption succeeds normally and returns no push permission. A can provide the missing target later through the ordinary outbound-message mechanism described below.

#### Symmetric deferred transfer: either participant to the other

- Each participant can register their own encrypted push target at any time after the contact exists. This includes a participant who initially denied browser notifications and later grants permission, or whose OneSignal Subscription ID becomes available only after contact creation.
- Push-target lookup is deferred until the Outbox head item has entered `preparing` and is about to transition to `sending`. The SharedWorker asks an available page to read the locally cached `signed_encrypted_push_target` only when browser permission is `granted`. If a target is returned, it is persisted atomically on that Outbox record in the same IndexedDB transaction that changes its status from `preparing` to `sending`.
- The SharedWorker submits that message through `submit-pairwise-message`, passing the persisted `signed_encrypted_push_target` alongside the encrypted message envelope. Once the record is `sending`, the optional target is immutable: retries reuse the exact stored value, and a target that was absent at the transition is never added later. The Edge Function verifies the Render signature against the authenticated sender's UUID, strips it to obtain the unsigned `encrypted_push_target`, and resolves the message recipient plus the recipient's local surrogate for the authenticated sender through `resolve_pairwise_push_permission_target_v1`. The shared permission helper signs the result with the recipient as the allowed sender in the external signed context. It is attached to the same Inbox payload as `push_permission_ciphertext`. There is no separate permission message or additional Render request.
- The recipient's SharedWorker extracts `push_permission_ciphertext` from the Realtime event or recovered Inbox row and saves it in that contact's local record. The permission allows the recipient to send Push to the participant who sent the message and supplied the target.
- `push_permission_ciphertext` is transport metadata attached alongside the encrypted `payload`; it is not part of the cryptographic envelope. The Inbox adapter preserves the optional rotation block and permission field, while `extractPairwiseCryptoEnvelopeV2()` removes only the permission metadata before strict `{v, rotation?, data}` validation and decryption. The same extraction is used by unknown-sender invitation resolution and ordinary known-contact decryption. Do not weaken the cryptographic validator to accept transport fields.
- Therefore the mechanism is symmetric: A can transfer A's target to B in an outgoing message, and B can transfer B's target to A in an outgoing message. The invitation is only the initial A-to-B opportunity; it is not required for later target transfer.
- If a participant has no target when they send a message, the message is submitted normally without push bootstrap. When the target becomes available later, the next outgoing message to that contact can carry it. No polling, timer, separate registration message, or contact-wide database lookup is used for this deferred transfer.
- The per-contact `push_bootstrap_sent_at` marker is written locally only after the message carrying the target has been successfully submitted. It prevents repeated bootstrap transfers for that contact. If the target was unavailable, or submission failed before acknowledgement, the marker is not written and a later outgoing message can try again.
- This marker tracks whether the target was transferred for that contact; it is not a global marker for the user's device. Each contact has its own first successful transfer.

#### Durable Outbox and sequential submission

- The existing local `pairwise_outbox` stores typed outbound work. Message records and `delete_contact` operations are distinct record kinds but share one per-contact ordered queue and one SharedWorker drain lock. Contact deletion is never encoded as an encrypted message and never consumes a message sequence.
- **Message lifecycle:** a newly enqueued message starts as `pending` and stores its original, unencrypted `body`, along with its reserved message and transport sequences. Only the oldest record for a contact may leave `pending`. When processing begins, it atomically enters `preparing`; the original `body` remains present while the encrypted envelope is created and persisted. The current push target is then requested. Once the envelope and optional `signed_encrypted_push_target` are ready, one atomic transition changes the record from `preparing` to `sending`. The original `body` remains present throughout normal `preparing` and `sending` processing and is removed when the acknowledged Outbox record is deleted. Contact deletion is the explicit exception: it removes plaintext from the one retained ambiguous `sending` record while preserving that immutable envelope for exact retry.
- Preparation is a reusable operation for both first send and every deterministic retry. If a submit result definitively establishes that the message was not accepted, the same queue head atomically returns from `sending` to `preparing` while the per-contact drain lock is still held. That transition discards the old encrypted envelope, key metadata, push target, and send timestamp, but retains the original `body`, message sequence, and `sender_seq`. The next `SUBSCRIBED` pass runs the same preparation operation again using the latest contact key and current local push target. No other tab or worker may send the record during the reset/re-preparation transition. If preparation itself fails before the send boundary, the record remains `preparing` and is retried on a later `SUBSCRIBED` pass.
- Once a record is `sending`, its prepared envelope, `sender_seq`, and push target are immutable. An ambiguous outcome leaves it in `sending`; after the next `SUBSCRIBED`, retry the exact same prepared request. Never re-prepare an ambiguous `sending` record. After successful acknowledgement, delete the record; absence means complete, so no `sent` state is needed.
- The obsolete `legacy_requires_reencrypt` status is removed. A message record without its required `sender_seq` is treated as malformed and blocked; it is not routed through a legacy repair path.
- Outgoing messages are persisted locally and enqueueing never waits for a server request.
- The SharedWorker submits Outbox records and deletion operations only while Realtime is exactly `SUBSCRIBED`. A single SharedWorker drain lock serializes each contact across tabs, while different contacts can drain concurrently. A new enqueue starts processing immediately if already subscribed; otherwise it waits for the next `SUBSCRIBED` event. The same per-contact queue processor is used for new messages, reconnect recovery, and the final `delete_contact` operation.
- Each contact has one strictly ordered queue. Only its oldest record may be processed; later records remain `pending`. The head first changes from `pending` to `preparing`, is encrypted and given its current optional push target, and only then changes atomically to `sending` immediately before the request. A successful server acknowledgement deletes that local record, after which the next record may be processed. Text-message and incoming-call Push notifications are emitted only after the corresponding Outbox record receives that successful acknowledgement; enqueueing alone never sends a Push.
- For a text message, the push event UUID is the message's existing client-generated `body.message_id`, preserved on the durable Outbox record and returned as `push_call_id`. It is not the numeric Supabase Inbox `message_id`. The SharedWorker forwards this stable UUID to the page as `pushCallId`; retries of the same acknowledged Outbox item therefore reuse the same Render `call_id` idempotency key. For call events, the existing UUID `call_id` remains the push identifier.
- An ambiguous network outcome leaves the head in `sending`. Only that record is retried, with the identical encrypted payload, `sender_seq`, and persisted push target. Processing pauses until Realtime emits `SUBSCRIBED` again.
- A definitive submit rejection classified as not accepted resets the head to `preparing`; the old prepared data is discarded and the same message is rebuilt only on a later `SUBSCRIBED` pass. Later queue records remain blocked behind that head. A malformed record or an impossible local state may still be marked blocked for inspection. Different contacts may drain independently.
- The `signed_encrypted_push_target` is added only during the atomic `preparing → sending` transition. It is immutable thereafter, including across ambiguous retries. If it was unavailable at that transition, it is not added to that record later; a later message may carry it.

#### Encrypted target and signed permission formats

- **`signed_encrypted_push_target`** is the complete Render-issued token: `v2.<IV>.<CIPHERTEXT>.<RENDER_SIGNATURE>`. The ciphertext is AES-256-GCM encryption of the raw UTF-8 OneSignal Subscription ID, with AAD `voicelink:encrypted-push-target:v2`. The Render Ed25519 signature binds the IV and ciphertext to the registering owner's UUID as external signed context: `voicelink:encrypted-push-target:v2:<owner_user_id>:<IV>.<CIPHERTEXT>`.
- **`encrypted_push_target`** is only the encrypted Subscription ID, with no Render signature: `v1.<IV>.<CIPHERTEXT>`. This compact value is stored in invitation payloads and embedded in permissions. The Subscription ID is never sent to Supabase or exposed to the other browser.
- Supabase verifies `signed_encrypted_push_target` with the configured Render public key when it first accepts the value. The deployed environment variable currently retains the historical name `PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY`; it verifies only the Render signature on `signed_encrypted_push_target` and does not represent a separate push-credential object. Supabase strips the signature and retains only `encrypted_push_target`. Invitation creation and message submission perform this verification; redemption reuses the already-verified unsigned invitation value.
- **One permission contract, one implementation:** invitation redemption and message submission call the same helper to build and sign the exact same permission structure. The shared JSON payload is defined once:
  ```json
  {
    "v": 2,
    "encrypted_push_target": "<v1.<IV>.<CIPHERTEXT>, without Render signature>",
    "sender_surrogate_for_recipient": "<16 lowercase hex characters>"
  }
  ```
  The permission wire format is `v2.<BASE64URL_JSON>.<ED25519_SIGNATURE>`. The allowed sender's UUID is external signed context, not a JSON field: `voicelink:push-permission:v2:<allowed_sender_user_id>:<exact JSON text>`. For invitation redemption, the unsigned target comes from the invitation payload and the allowed sender is the redeemer. For message submission, it comes from the just-verified signed request and the allowed sender is the message recipient resolved by Supabase. The directional surrogate identifies the target owner as that owner appears in the allowed sender's local contact list.
- `sender_surrogate_for_recipient` is the target owner's local surrogate for the participant allowed to send that push. On invitation redemption it comes directly from `redeemer_surrogate_for_owner` in the redemption RPC result. On message submission the existing `resolve_pairwise_push_permission_target_v1` returns both `recipient_id` and `sender_surrogate_for_recipient` from the pair table. No separate `resolve_pairwise_push_sender_surrogate_v1` function is needed. Peer UUIDs are resolved server-side and are not supplied by the browser as peer identity. No plaintext user UUID is included in the permission JSON.
- Render requires `user_id` in the `/v2/push` request. It uses that value as the external signed context when verifying the Supabase permission signature with `PUSH_PERMISSION_SIGNING_PUBLIC_KEY`. It does not authenticate by calling Supabase, does not receive or forward a Supabase access token, and does not compare the UUID with Supabase Auth. After the signature and request fields validate, Render decrypts the unsigned `encrypted_push_target` and sends the push through OneSignal. The Render signature is not present inside the permission and is not checked again.
- `/v2/register` accepts exactly `{ "user_id": "<owner UUID>", "subscription_id": "<this browser's OneSignal Subscription ID>" }`. It encrypts the supplied Subscription ID and returns `signed_encrypted_push_target` signed with the owner UUID as external context. It does not query OneSignal, does not need `ONESIGNAL_REST_API_KEY`, and does not accept or require a Supabase access token. `/v2/push` likewise accepts no Supabase `Authorization` header; its required `user_id` remains the proof-of-knowledge value used to verify the signed permission.
- The browser calls Render only for signed-target registration and actual push delivery. Supabase Edge Functions do not call Render. Render does not call Supabase. Supabase may verify Render signatures locally using its configured public key; no network request to Render is involved.
- The existing `submit_pairwise_message_v1` RPC validates `push_permission_ciphertext` as `v2.<base64url-payload>.<86-character-Ed25519-signature>`. No push-specific table or new database function is required. The compact unsigned target fits within the existing invitation payload limit.
- The browser never reads or chooses a recipient's Subscription ID. It submits only its own signed target when bootstrapping a contact; the recipient target is obtained only by Render from the Supabase-signed permission.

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
- VoiceLink has no runtime database migration runner, automatic schema upgrade, legacy-record conversion, or versioned IndexedDB upgrade path. Application startup assumes that the local IndexedDB and Supabase schemas are already in the current expected shape; startup must not alter an existing database schema. Supabase schema changes are performed separately from the application, before deploying code that depends on them. `supabase/schema.sql` is the canonical complete definition of VoiceLink-owned database objects, and `supabase/verify-schema.sql` verifies the resulting structure. The existing Supabase project and its managed services are retained; a controlled rebuild may remove and recreate only the inventoried VoiceLink-owned database objects. Local IndexedDB schema changes, when required, must likewise be handled outside normal application startup rather than by a runtime migration path.


## Supabase schema rebuild and parity protocol

- The Supabase project is never recreated for a VoiceLink schema rebuild. Supabase-managed schemas and configuration remain untouched: Auth and its users/settings, Realtime, Storage, Vault, Extensions, project/API keys, JWT secrets, and service configuration are outside the rebuild boundary. The Supabase migration-history ledger is not a substitute for the canonical schema and is not manually edited; Supabase tooling may append an execution record when applying the one-time rebuild.
- Before deleting any VoiceLink database object, inventory the live objects and capture their definitions. This includes tables and columns, constraints, indexes, sequences, RLS state and policies, grants, SQL functions and triggers. Preserve a copy of the deployed Edge Function sources as well.
- Compare every live VoiceLink object with the canonical recreation source (`supabase/schema.sql` for database objects and `supabase/functions/` for Edge Functions). A live object may be deleted only after its replacement is present and semantically equivalent. Differences caused only by PostgreSQL's deparser formatting or type aliases are not semantic differences; behavioral or structural differences must be shown to the user and resolved before deletion.
- Work object by object. If an object is absent from the recreation source, or its live definition differs in behavior, stop and discuss the exact difference. Do not silently choose one implementation, invent a replacement, or delete the only working copy.
- Once the complete inventory has passed parity review, remove only the agreed VoiceLink-owned database objects and data, then apply `supabase/schema.sql` as one clean schema installation and run `supabase/verify-schema.sql`. Verify the resulting object inventory, grants, RLS policies, triggers, and application-level behavior before considering the rebuild complete.
- Do not add a sequence of incremental migration files to perform this rebuild. Keep the canonical creation and verification scripts authoritative. Do not introduce new database functions without explicit user agreement.
- Preserve or clear application data only according to the explicit rebuild decision. In particular, diagnostic snapshots are not silently discarded as a side effect of rebuilding the schema.
- **Rebuild completed (2026-12-25):** the live schema was compared with the canonical SQL and deployed Edge Function sources before deletion. All 10 SQL function bodies and all 3 deployed Edge Function entrypoints plus their shared helper matched their recreation sources; textual differences in three SQL function renderings were PostgreSQL formatting/type-alias normalization only. The six VoiceLink tables, ten SQL functions, two RLS policies, and Inbox Broadcast trigger were recreated from `supabase/schema.sql`. The 38 diagnostic snapshots and all 21 Auth users were preserved; pairwise contacts, Inbox rows/counters, and pending invitations were cleared. `supabase/verify-schema.sql`, `pairwise_invitation_v2.sql`, and `pairwise_contact_deletion_v2.sql` passed after rebuild.

## Deployment

- GitHub Pages publishes the static frontend from `main`.
- The Render service runs from `backend/`.
- Supabase Edge Functions and the canonical current-schema/verification SQL are maintained under `supabase/`; schema changes are applied separately to the existing project before dependent application code is deployed.


## Incoming call restoration and cancellation notifications

- The SharedWorker persists the latest pairwise call state in the existing local IndexedDB pairwise_meta store before broadcasting a call event. The page does not treat a broadcast as the only copy of an incoming ring.
- If a page receives a ring event while hidden, its UI handler does not open the call screen or start ringing in the background. When the page becomes visible again (including pageshow and focus), and after the SharedWorker connects, it requests the current call state from the SharedWorker for each local contact.
- The page restores only a state whose direction is incoming, status is incoming_ringing, call ID is valid, and expires_at is still in the future. A cancellation already processed by the SharedWorker changes the persisted state to ended, so it cannot be restored. Expired calls are likewise ignored. The existing per-contact tab lock still decides which visible tab may own the incoming call.
- call_cancel remains an encrypted pairwise Inbox control message and remains authoritative for changing the recipient's call state. The accompanying call_cancelled Push is queued only after the call_cancel Outbox item is acknowledged by Inbox, and is serialized behind the earlier incoming_call Push for that contact. It is retained only as a silent Service Worker control event: it closes the already displayed incoming_call notification for the same sender and call_id. It never creates a second visible “call cancelled” notification. If the notification has already been dismissed or is absent, the control event does nothing.
- The call reducer checks the persisted state expiry against the current processing time before every incoming signal. An expired outgoing or incoming ring is persisted as expired and cannot block a new call; late signals for it are ignored. The page finalizes local timeout, dismissal, rejection, and hangup through the SharedWorker using the exact call_id, so an older timer cannot terminate a newer call. The SharedWorker serializes this finalization with its other queued state work.
- A call_answer extends the persisted call-state expiry from the 45-second offer deadline to the answer message’s 24-hour session deadline on both sides. Thus an established call is not incorrectly expired when the initial ringing deadline passes.
- These changes use the existing IndexedDB state, SharedWorker, Inbox, and Push path. They add no Supabase tables, migrations, RPCs, or Edge Functions.


### SharedWorker call-state response contract

- GET_PAIRWISE_CALL_STATE replies with a result envelope containing both contactSurrogate and state. The page must validate and restore result.state, not the envelope itself. The app's activation reconciliation explicitly unwraps this field before checking direction, status, call_id, and expires_at.

## Pairwise v2 directional key rotation

### Target protocol

Pairwise v2 uses independent directional cryptographic state. Each participant owns one active symmetric key for messages it sends and separately maintains the peer's accepted inbound key history. Receiving or accepting a peer key must never replace the local outgoing key.

- The invitation-derived 256-bit key is a bootstrap key only. It is not the long-term directional key and must be retired from active use after the first successful directional rotation.
- At invitation creation, the creator generates an RSA-OAEP key pair. The public key is included in the invitation payload encrypted with the invitation bootstrap key; the private key remains local to the creator.
- Before redemption, the redeemer decrypts and validates the creator public key. Redemption stores that peer key and the invitation bootstrap key; it does not generate a pending rotation key or RSA pair.
- During preparation of the first real post-redemption Outbox message, the redeemer generates a fresh random 256-bit symmetric key and a new RSA-OAEP key pair. The message carries a rotation envelope: its header is authenticated/encrypted using the bootstrap key and contains the new symmetric key wrapped to the creator's RSA public key, plus the redeemer's new RSA public key. The actual message body is encrypted using the redeemer's new directional symmetric key.
- The creator unwraps the new key with its retained RSA private key and adopts it only as the peer's inbound key. The creator's own outgoing key remains unchanged until the creator sends its own rotation in an ordinary outgoing message.
- Each subsequent directional rotation is likewise piggybacked on a real outgoing message. There are no standalone/empty rotation messages and no request/response rotation control messages.
- A sender creates a fresh RSA key pair for each outgoing rotation. The receiver tries its retained RSA private keys to unwrap the authenticated rotation header. If the unwrap succeeds at key-history index `i`, the peer has demonstrated that it knows public key `i`: keys before `i` can be retired, while key `i` and every later key must remain. Later keys may have been generated locally but not yet advertised to the peer; retaining them is essential during simultaneous rotations. This pruning happens only on a successfully authenticated incoming rotation, never merely because a local outgoing rotation was acknowledged.
- Incoming decryption tries only the peer-proposed inbound key queue. On successful authenticated rotation, the receiver advances that queue to the newly proposed peer key. The sender's own outgoing key is never a decryption candidate for incoming traffic.
- The local `current_outgoing_secret` stores this side's active outgoing symmetric key. The `peer_proposed_keys` queue stores only the peer's inbound decryption keys. The local `invitation_hash` is the stable SHA-256 fingerprint used to recognize a previously redeemed invitation after key rotation; neither directional key state is used as contact identity.
- Rotation timing is local to each outgoing direction. `outgoing_key_created_at` records when this side generated its current outgoing symmetric key; it is not based on when this side received the peer's key, when its key became active, or when the server acknowledged a message. The initial value is empty/null, so the first real outgoing message must rotate. After generating a fresh outgoing key, the sender records the local generation time immediately. For later messages, it rotates when the configured 24-hour interval has elapsed from that timestamp.

### Outgoing message preparation and rotation timing

The SharedWorker's durable Outbox owns the send lifecycle. Once the head message is in `preparing`, `preparePairwiseOutboxEnvelope()` is the message-preparation function: it loads the latest local contact key state, decides whether this real outgoing message requires a directional rotation, assembles the plaintext message from the queued `type`, `sequence`, and `body`, encrypts the message into the Pairwise v2 envelope, and persists that envelope on the same Outbox record. The rotation decision belongs to this preparation function; there is no separate rotation request or pre-send rotation operation.

`outgoing_key_created_at` is a local Unix timestamp in milliseconds for the generation time of this side's own current outgoing symmetric key. It is initially absent/null. A missing timestamp requires rotation on the next real outgoing message. When a new key is generated during preparation, its timestamp is persisted at generation time, alongside the pending rotation material. The interval is currently 24 hours.

If a prepared message receives a definitive rejection, the Outbox returns that same head to `preparing`, discards its previous encrypted envelope and push target, and later runs `preparePairwiseOutboxEnvelope()` again. That run evaluates the current time again. A still-fresh pending rotation is reused; if its generation timestamp has reached the rotation interval, its unsent candidate is replaced using the last outgoing key the peer could actually know. Once the item crosses `preparing → sending`, its envelope and sender sequence are immutable. An ambiguous result therefore retries the exact existing envelope and never re-enters message preparation.

### Envelope and durable delivery

The envelope is version 2 and has the logical shape `{ v: 2, rotation?: encrypted_rotation_header, data: encrypted_message_body }`. The rotation header authenticates the transition from the prior peer key and carries the RSA-wrapped new symmetric key and the sender's next RSA public key. The body is encrypted under the new outgoing symmetric key.

The rotation must obey the active Pairwise v2 durable Outbox contract:

1. A real message is enqueued through the existing per-contact Outbox. Rotation material and that message's ciphertext become one durable send operation; no independent rotation network request is created.
2. Before the Outbox item crosses the immutable `sending` boundary, its prepared envelope and the key-transition metadata needed to retry it must be persisted.
3. Once an item is `sending`, retries reuse the exact same envelope, `sender_seq`, and persisted push target. An ambiguous result must never trigger re-encryption or key regeneration.
4. The local outgoing key transition and pending-rotation bookkeeping are persisted before the prepared envelope and before the `preparing → sending` boundary. The implementation reuses a still-fresh pending key after a deterministic rejection and replaces an unsent candidate if the local rotation interval has elapsed.
5. On acknowledgement, the exact Outbox item can be removed and its pending outgoing-rotation bookkeeping finalized. Acknowledgement alone does not prove that the peer has adopted a new RSA public key, so it must not trigger RSA private-key retirement. RSA key-history pruning is driven only by a later authenticated incoming rotation that successfully unwraps with a newer retained key.
6. On receive, applying the authenticated inbound-key transition, advancing the inner sender sequence, and removing the pending Inbox row must remain one atomic local transaction (or the existing equivalent transaction boundary).

The creator's invitation private key is moved into the newly authenticated contact's local key history. Deleting the one-time invitation record is part of the same IndexedDB transaction as the inbound-key transition, inner-sequence advancement, and Inbox pending-row removal; a failed transaction must leave both the invitation record and Inbox row available for retry.

### Port implementation status

The Outbox message-preparation function now evaluates both bootstrap and periodic rotation. The invitation-derived bootstrap key is marked stale by `outgoing_rotation_required`; the first real outgoing message rotates it. Each generated outgoing key records `outgoing_key_created_at` immediately, and subsequent real outgoing messages rotate when the local 24-hour interval has elapsed. The timestamp is never set from acknowledgement time. A definitive rejection returns the item to preparation and re-evaluates the interval; an ambiguous send remains immutable.

The directional rotation protocol is implemented on `main`. The local contact record uses `current_outgoing_secret` only for this participant's outgoing encryption key and `peer_proposed_keys` only for accepted inbound decryption keys. Local storage starts from the clean Pairwise v2 schema; no compatibility path or migration from the old `shared_secret` fields exists. Automated two-party cryptographic, Outbox lifecycle, IndexedDB fresh-install, contact-import, and browser startup checks cover the protocol; acceptance across real devices, reload, sleep, offline/reconnect, duplicate delivery, and contact deletion remains a manual integration check.

### Invitation payload integration

The versioned invitation package carries an authenticated encrypted payload ciphertext in the URL fragment alongside the 256-bit invitation bootstrap key. That ciphertext contains the creator's RSA public key and is encrypted locally with key material derived from the invitation bootstrap key (AES-GCM with domain-separated HKDF and authenticated context). The public key itself is never placed in plaintext in the URL, sent to Supabase, or stored in a database field. Supabase receives only the invitation-bootstrap-key hash and the existing optional signed/encrypted push-target bootstrap; no new RPC, SQL function, schema object, or Edge Function is required for this key exchange. The creator's RSA private key is stored only in the local IndexedDB invitation record. The redeemer authenticates and decrypts the URL payload before consuming the one-time invitation, then generates its own RSA pair and first directional symmetric key locally. Invitation package version is bumped so old packages without the encrypted payload are rejected rather than silently treated as the new protocol.

Implementation status: the encrypted complete invitation payload from PR #193 is integrated with the current Pairwise v2 invitation flow. The creator's RSA public key is encrypted in the invitation URL fragment; the creator's private key remains in local IndexedDB; the redeemer decrypts the payload locally and performs the first directional rotation in its first real outgoing message. The current Edge Function, redemption contract, and local invitation storage are reconciled. The raw invitation bootstrap key is never sent to Supabase, and this implementation adds no database function or schema object.

### Explicitly excluded legacy behavior

Do not restore the old UUID-era rotation protocol or its `rotation_request` / response messages, `previous_secret` / `pending_secret` model, cross-direction key selection, or legacy Supabase/SharedWorker integration. Do not merge the feature branch wholesale. The implementation source is the Pairwise v2 design from PRs #191 and #193, but every component must be reconciled with the current `main` architecture.

### Porting and verification sequence

1. **Automated protocol verification:** keep the two-party cryptographic integration, directional key-state, rotation-envelope, and durable Outbox/Inbox tests passing.
2. **Browser integration:** keep the Chromium startup, contact-import, clean IndexedDB initialization, Outbox retry, and SharedWorker integration scenarios passing.
3. **Real-device acceptance:** verify both directions and the first post-redemption message on two actual devices, then check reload, sleep, offline/reconnect, duplicate delivery, multiple tabs, and contact deletion. These are the remaining end-to-end checks; the implementation is already on `main` and deployed.

No database schema, SQL function, RPC, Edge Function, or server protocol change is implied by this architecture section. Any such change requires a separate explicit review and agreement.

## Planned follow-ups

- **Firefox video-transceiver investigation:** determine why an incoming-call negotiation in Firefox diagnostics showed two video transceiver entries (`mid=pending` and `mid=1`) while Chrome showed one. Trace transceiver creation, `setRemoteDescription()`, and transceiver binding to establish whether this is an accidental duplicate/extra transceiver or has another legitimate cause. Check the relationship to available camera devices, but do not assume that multiple cameras should create multiple WebRTC transceivers. Confirm the cause before changing call setup or video-stage behavior.
- **Browser-level latency verification:** verify on Firefox and Chrome that unrelated UI actions remain responsive while Render is unavailable; the implementation changes are already covered by regression tests.
