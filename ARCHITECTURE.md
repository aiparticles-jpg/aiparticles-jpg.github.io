# VoiceLink architecture

This document describes the active Pairwise v2 application. Retired UUID-era contact packages, ntfy signaling, and the abandoned Cloudflare Worker transport are not part of the current design.

## Components

### Browser application

The frontend is a static application served from GitHub Pages. It owns presentation, local contact names, local conversation history, invitation handling, cryptography, and WebRTC media.

The active local database is `voicelink-local-pairwise-v2`. Startup does not migrate the retired local database or import old contacts.

### Identity and contact addressing

- Supabase Anonymous Auth provides the authenticated session identity used for database authorization.
- An invitation contains a random 256-bit `invitation_id`. The same secret is known to both participants and supplies the initial pairwise key material.
- The browser derives the invitation lookup value as a hash of the invitation ID. Supabase receives and stores that hash, not the original invitation ID; the hash is an accepted bearer credential for lookup/redemption. Redemption continues to use the existing atomic server-side consume mechanism.
- A pairwise relationship receives independent directional random 64-bit hexadecimal surrogates. A surrogate is a transport address, not a cryptographic key or user identity.
- Contact names and the address book remain local to each browser.

### Encrypted Inbox

- User messages and call-control events use Pairwise v2 AES-GCM envelopes.
- Supabase stores durable Inbox rows and enforces authenticated routing and recipient-only reads.
- Private Realtime Broadcast notifies the recipient that Inbox work is available. It is not the durable source of truth.
- Per-contact directional sequence numbers provide message ordering and duplicate detection.
- The client recovers missed work from the durable Inbox after reconnecting.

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
- Render's `POST /v2/push` endpoint validates an encrypted, directional push permission and sends notifications through OneSignal.
- The browser does not choose a recipient Subscription ID in a push request.

## Security architecture target: Supabase is untrusted

This is the target security model for the planned protocol work. It is a design requirement, not a claim that the current implementation already satisfies it.

Supabase (database, RPCs, Realtime and storage) is treated as an untrusted transport and data store. Cryptographic trust is established and checked on participant devices.

The target properties are:

- Supabase must never receive the original `invitation_id`. The browser may send its hash as the invitation lookup/redemption credential; this hash is intentionally a bearer credential, as the original invitation ID already functions as one. The security objective here is to keep the original invitation ID out of Supabase, not to eliminate bearer semantics from the lookup value.
- Supabase stores the invitation hash, consumption state, and ciphertexts. It must not store the invitation-derived encryption key, pairwise symmetric keys, or private RSA keys.
- Message bodies and cryptographic key-transition data are authenticated and encrypted on the clients. A party with full database/RPC/Realtime control must not be able to read message contents or silently replace a participant's cryptographic keys.
- A compromised Supabase may still observe traffic metadata and may delete, delay, replay, reorder, or block data. Client-side authentication, replay protection, and strict processing order must detect invalid data and prevent it from silently changing cryptographic state. Availability is not guaranteed.
- This threat model does not protect against a compromised application origin that serves malicious JavaScript, a compromised participant device, or an endpoint that exposes plaintext after decryption.

### Invitation bootstrap without disclosing invitation_id to Supabase

Implemented invitation bootstrap:

1. Participant A creates a random 256-bit `invitation_id`, derives the bootstrap symmetric key locally, and uses it as A's initial active outgoing key.
2. A creates an RSA key pair locally. The public key is encrypted under invitation-derived material and carried in the invitation URL package as `creator_public_key_ciphertext`; the private key remains in local IndexedDB.
3. Supabase receives only the hash of the invitation ID for lookup/redemption. The original invitation ID and derived symmetric key never reach Supabase.
4. Participant B obtains the invitation ID through the independent invitation channel, derives the same bootstrap key, and decrypts A's public RSA key locally.
5. Before redeeming the one-time invitation, B creates its own fresh symmetric key and RSA key pair. Once redemption succeeds, B immediately installs its fresh key as its active outgoing key. The invitation-derived key is stored in B's `peer_proposed_keys` as A's initial inbound key.
6. B's first ordinary contact-link message carries a rotation header encrypted with the invitation-derived key. The header wraps B's fresh symmetric key to A's RSA public key and includes B's new RSA public key. The message body is encrypted with B's fresh active key.
7. A recognises the first message through its local issued invitation, authenticates the rotation header with the invitation-derived key, unwraps B's new symmetric key, decrypts the body, and stores that new key in A's `peer_proposed_keys`. A's own active outgoing key remains the invitation-derived key until A sends its first message with its own rotation.
8. On A's first outgoing message, A creates its own fresh key, immediately makes it active, and carries a rotation header encrypted with the invitation-derived key. B authenticates that header using its bootstrap entry in `peer_proposed_keys` and installs A's fresh key in that queue.

All invitation-derived cryptography stays in the browser. The invitation ID must not be included in RPC arguments, request bodies, telemetry, diagnostics, or server-visible URL query/path components. If carried in a browser URL, use a fragment or another client-only transfer mechanism and ensure it is not copied into referrers or logs.

Invitation redemption continues to use the existing server-side atomic consume mechanism. The browser sends the hash of the invitation ID for lookup and redemption; the original invitation ID itself must never be sent to Supabase. The hash is accepted as a bearer credential. No database schema migration is required.

### Pairwise symmetric-key and RSA-key rotation

This is the implemented independent-directional-key Pairwise v2 protocol. Legacy request/response rotation messages, the `locally-proposed` symmetric-key queue, and any cross-direction key selection must not be reintroduced.

- Each participant has exactly one active outgoing symmetric key, generated by that participant. Every outgoing message body is encrypted with this key.
- Each participant has one ordered `peer_proposed_keys` queue containing only symmetric keys generated by the peer. It is used exclusively to decrypt incoming messages. The local active key is never considered as an incoming decryption candidate, except for the explicit invitation bootstrap described above: the invitation-derived key is initially present in the peer queue because it was generated by the invitation creator.
- A received ordinary message is authenticated using one key from `peer_proposed_keys`. When the message authenticates with the key at position N, entries before N are removed. The matching key and all later entries remain. The local active outgoing key is not changed.
- A rotation header is authenticated using a key from `peer_proposed_keys`; its wrapped symmetric key is unwrapped using the recipient's retained RSA private key. The body is then authenticated using the newly unwrapped key. Once the complete message and its Inbox effects succeed, the peer queue becomes the single newly received key. The local active outgoing key is not changed.
- A participant never encrypts ordinary outgoing messages with a key proposed by the peer. The two directions have independent symmetric-key histories and do not share a common active key after bootstrap.
- When a participant creates a fresh outgoing key, that key becomes active immediately when the rotation state is prepared and durably stored locally. It does not wait for server acknowledgement. The previous outgoing key is retained only as `pending_rotation_secret` while the corresponding rotation-bearing Outbox item remains unresolved; after the Outbox receives its successful server acknowledgement, that pending old key is cleared. Outbox ordering and retries ensure the rotation-bearing message is delivered before later messages, and retries reuse the exact stored ciphertext and `sender_seq`.
- There is no locally-proposed symmetric-key queue. Older locally generated symmetric keys are not retained after the pending rotation has been acknowledged, because the local participant never needs them to decrypt incoming traffic.
- RSA private keys are separate from symmetric-key history. A participant retains its RSA private keys until an incoming rotation unwrap proves which local public key the peer used; only then can older RSA private keys be retired. New RSA key pairs are created at invitation creation/redemption and at every outgoing rotation.
- The invitation-derived key is the one bootstrap exception. A initially uses it as active outgoing key. B initially places it in `peer_proposed_keys` and temporarily also uses it as active outgoing key only until B's first fresh key is prepared. B's first contact-link message includes a rotation header under the bootstrap key and a body under B's fresh active key. A keeps the bootstrap key in its peer queue until it receives B's first rotation. A then sends its own first rotation under the bootstrap key; B keeps the bootstrap key in its peer queue until that message arrives.
- Rotation scheduling is every 24 hours from that participant's previous outgoing rotation message's server `created_at`. This timestamp affects only that participant's next rotation deadline, not key ordering or pruning. If no outgoing rotation has yet been acknowledged, the first outgoing message carries a rotation.
- `sender_seq` remains solely the transport ordering/deduplication sequence; it does not establish key priority.
- Rotation is carried by an ordinary outgoing message, not a standalone request, response, or confirmation message. The outer envelope remains `{ v: 2, rotation?, data }`.

### Pairwise v2 cryptographic envelope format

The Pairwise v2 plaintext message shape remains `{ type, seq, body }`. The encrypted outer envelope is `{ v: 2, rotation?, data }`: `rotation` is optional, and `data` is required. Both encrypted fields frame the AES-GCM nonce alongside the ciphertext and authentication tag. Transport metadata remains outside the encrypted envelope: `sender_seq`, recipient `inbox_seq`, server `created_at`, sender/recipient surrogates, and `payload`. The AAD binds the protocol, version, direction, transport `sender_seq`, and purpose; the body AAD additionally binds the exact rotation frame when present.

The implemented format uses the following concrete encoding:

- The outer envelope remains Pairwise protocol version 2: `{ v: 2, rotation?, data }`. The optional `rotation` and required `data` values are unpadded Base64URL binary frames. Each frame is exactly a 12-byte AES-GCM nonce followed by ciphertext and the 16-byte authentication tag.
- `rotation` is encrypted with an AES-GCM key derived from the previously shared symmetric key using HKDF-SHA-256 and the purpose label `rotation-header`.
- `data` is encrypted with an AES-GCM key derived from the body symmetric key using HKDF-SHA-256 and the purpose label `message-body`.
- HKDF uses a SHA-256 digest of the fixed Pairwise v2 envelope protocol identifier as salt. The info value is the fixed protocol identifier, envelope version, direction, and purpose label, separated by ASCII `|`.
- AAD is UTF-8 encoding of the canonical ASCII fields, separated by ASCII `|`: protocol identifier, envelope version, direction, decimal transport `sender_seq`, and purpose label. For `data`, when `rotation` is present, append `rotation=` followed by the exact Base64URL rotation frame. The rotation header AAD does not include the rotation frame itself.
- `sender_seq` is allocated before encryption and is included in AAD. Server-assigned `created_at` and recipient `inbox_seq` are not included.
- A receiver stages incoming peer-queue and RSA changes while decrypting. It authenticates/decrypts `rotation` using only `peer_proposed_keys`, unwraps the new symmetric key with a retained local RSA private key, then decrypts `data` using the unwrapped key. For a message without `rotation`, it tries only keys in `peer_proposed_keys`. The authenticated peer key advances/prunes only that queue; the local active outgoing key never changes because of an incoming message. If any stage fails, the encrypted Inbox row remains pending and no key state is changed. The peer-queue/RSA transition, per-contact inner sequence update, and pending Inbox-row deletion are committed in one IndexedDB transaction. If that transaction fails, the prior keys and encrypted pending row remain intact for retry.
- For an incoming message without a rotation block, the receiver removes only entries before the peer key that authenticated the message. For a rotation message, the receiver replaces the peer queue with the newly unwrapped key after the complete body and message processing succeed.
- The invitation-derived secret initially seeds the peer queue on both sides. On side A it is also initially the active outgoing key. On side B it is initially the active outgoing key only until B prepares its first fresh outgoing key; B's first rotation header is authenticated with the bootstrap key and its body uses B's fresh key. Side A similarly sends its first rotation using the bootstrap key in the header and its fresh active key for the body.
- The invitation creator generates an RSA key pair when creating the invitation. The public key is encrypted locally with the invitation-derived secret and carried in the invitation URL package as `creator_public_key_ciphertext`; the private key remains only in local IndexedDB alongside the issued invitation. The redeemer decrypts the creator public key locally and creates its own RSA key pair and fresh symmetric key before redeeming. The first contact-link message carries a normal rotation header wrapping the redeemer's fresh key to the invitation creator's public key and includes the redeemer's new public RSA key. The redeemer's fresh key is made active immediately, before the Outbox message is acknowledged. After the link message is fully processed, the creator's one-time local invitation record is deleted; the RSA private key remains available for subsequent peer rotations. No database schema migration is required.
- Every later rotation creates a fresh symmetric key and RSA key pair. The sender wraps the symmetric key to the peer's current public RSA key and includes its new public RSA key. The receiver retains its RSA private keys until a successful unwrap proves that the peer has started using a newer local public key; then older private keys can be retired.
- Rotation scheduling uses the server `created_at` of the participant's previous outgoing rotation message. This timestamp affects only that participant's next 24-hour rotation deadline, not key ordering or pruning.

The inner message shape remains `{ type, seq, body }`; rotation is never a separate inner message type.
### Mandatory strict Outbox and Inbox ordering

Strict per-contact ordering is a protocol invariant, not a best-effort optimization.

**Outbox:**

- A later message must never be submitted while any earlier message for that contact remains unaccepted by the server.
- If the earliest queued message fails, is delayed, or has an uncertain result, processing stops at that message. No skipping ahead under any condition.
- Each queued message is bound to its encryption key and its fully prepared ciphertext before it can be retried. Retries reuse the exact ciphertext and original sender sequence; they do not re-encrypt with a newer key.
- The queue resumes only when the earliest item is definitively accepted or otherwise resolved without violating sequence continuity. A prepared message remains bound to its original key, ciphertext, rotation data, and sender sequence across retries.

**Inbox:**

- A later message from a sender must never be cryptographically processed while an earlier message in that sender's sequence remains unprocessed.
- Authentication failure, decryption failure, missing key, temporary storage failure, or any unresolved earlier item blocks processing of every later item for that sender. Do not quarantine-and-skip in a way that allows later messages to change key state.
- Key promotion, key pruning, delivery receipts, and application-level effects happen only as part of successfully processing the current earliest message.
- Realtime notifications are hints to drain the durable Inbox; they do not authorize bypassing sequence order.

These rules are required for safe retirement of old symmetric and RSA keys. Transport sorting alone is insufficient; the durable Outbox submit loop and Inbox cryptographic processor must both enforce stop-on-first-unresolved-item behavior.

An Inbox item that blocks processing is reported as an error only on that contact's conversation screen, not on the application's main screen. The failure details are written to diagnostics. Retry behavior uses the existing processing/retry mechanism; no new recovery protocol is introduced. If the contact cannot be recovered, the user can create a new contact through a new invitation.

## Automated verification

- `tests/` contains the active Pairwise v2 unit, integration-contract, browser-startup, and UI regression tests.
- `.github/workflows/voicelink-syntax.yml` checks JavaScript syntax and runs the Node test suite.
- `.github/workflows/pairwise-contact-import-tests.yml` runs the full Node suite and browser contact-import scenarios.
- `.github/workflows/voicelink-two-user-e2e.yml` exercises two-user invitation, messaging, and call flows.
- SQL migration files under `supabase/migrations/` are the applied database change history. They are retained as migration history; they are not runtime legacy code and should not be rewritten or deleted as part of source cleanup.

## Deployment

- GitHub Pages publishes the static frontend from `main`.
- The Render service runs from `backend/`.
- Supabase Edge Functions and database migrations are maintained under `supabase/`.
