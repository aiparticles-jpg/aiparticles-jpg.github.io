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

Planned protocol:

1. Participant A generates a random 256-bit `invitation_id` locally.
2. A derives a dedicated invitation encryption key locally from that secret using a standard KDF with domain separation (for example HKDF-SHA-256). The raw invitation ID is not used directly as an AES key.
3. A generates its RSA key pair locally and encrypts/authenticates its public RSA key with AES-GCM under the derived invitation key. The invitation record in Supabase stores the ciphertext, nonce and the hash-based lookup/consumption credential (a bearer value); it does not store the plaintext public key or the original invitation ID.
4. Participant B obtains the invitation ID through the invitation itself, derives the same key locally, fetches the encrypted public key and authenticates/decrypts it locally. A database attacker cannot substitute another public key without causing authentication failure.
5. B creates the initial random pairwise symmetric key and its own RSA key pair locally. B sends the initial contact message with the new symmetric key wrapped to A's recovered RSA public key, B's public RSA key, and the initial message body encrypted under the new symmetric key. The bootstrap fields must also be authenticated with key material derived from the invitation ID so A can verify B's possession of the invitation secret and the binding of B's public key to this invitation.
6. A verifies the bootstrap authentication locally, unwraps the initial symmetric key with its invitation RSA private key, decrypts the body, and stores B's authenticated public RSA key.

All invitation-derived cryptography stays in the browser. The invitation ID must not be included in RPC arguments, request bodies, telemetry, diagnostics, or server-visible URL query/path components. If carried in a browser URL, use a fragment or another client-only transfer mechanism and ensure it is not copied into referrers or logs.

Invitation redemption continues to use the existing server-side atomic consume mechanism. The browser sends the hash of the invitation ID for lookup and redemption; the original invitation ID itself must never be sent to Supabase. The hash is accepted as a bearer credential. Audit the existing implementation to ensure that only the hash is transmitted and that no other path leaks the original ID.

The browser may also keep a local record of already-used invitation hashes/identifiers and ignore repeat imports within that browser identity. No cross-device synchronization of this local list is required: a different browser/device has a separate local identity. Loss or corruption of local browser data is treated as loss of that local identity/data, not as a protocol-level recovery case.

AES-GCM authentication must bind the encrypted public key to the specific invitation and its purpose using authenticated associated data (AAD). Nonces must be generated and managed according to AES-GCM requirements. Replaying the same unchanged authenticated ciphertext for the same invitation does not disclose the invitation ID or permit public-key substitution; do not add a separate cryptographic rollback mechanism solely for that replay case. One-time redemption remains enforced by the existing consume mechanism.

### Pairwise symmetric-key and RSA-key rotation

This is the implemented Pairwise v2 rotation protocol. Legacy request/response rotation messages and the `current/previous/pending` slot model are removed and must not be reintroduced.

- Each participant has exactly one current outgoing symmetric key.
- Each participant retains two separate ordered queues of symmetric decryption keys: (1) keys proposed by this participant, ordered by the local order in which they were created; and (2) keys proposed by the peer, ordered by the order in which the proposals are received and processed. There is no fixed count limit.
- A newly proposed key is appended to the queue belonging to the participant that initiated that proposal. A peer's proposal is appended to the peer-proposed queue; a local proposal is appended to the locally-proposed queue.
- To decrypt an incoming message, the client tries the retained keys from both queues. When a message is successfully authenticated and decrypted with a key at position N in one queue, all keys older than that key (the entries before N) are removed from that same queue. The other queue is not changed. The successfully used key and all later entries in its queue are retained.
- Queue order is based only on each queue's own insertion order. No server timestamp, cross-queue comparison, sender-ID tie-breaker, rotation counter, or transport sequence is used to establish key priority. The two queues are independent; there is no single global ordering between keys proposed by different participants.
- A normal outgoing message may carry a rotation header; there are no standalone rotation request, response, or confirmation messages.
- The initial invitation-derived bootstrap secret is temporary. The first normal exchange should move the contact to a fresh random symmetric key as soon as practical; it must not remain the long-term active key.
- When rotating, the sender creates a fresh random symmetric key, wraps it to the peer's current public RSA key, creates a fresh RSA key pair, includes its new public RSA key, authenticates the complete rotation header with the previously shared symmetric key, and encrypts the ordinary message body with the new symmetric key.
- The receiver authenticates the rotation header with the prior symmetric key before trusting it, unwraps the new symmetric key with one of its retained RSA private keys, authenticates the sender's new public RSA key, then decrypts the message body. The receiver appends the received key to the peer-proposed queue. The sender appends its own newly proposed key to the locally-proposed queue. Key retirement follows the two-queue rule above.
- RSA key pairs are created at invitation creation and redemption, and again at every rotation. Each participant uses the newest applicable peer public key for outgoing key wraps and retains incoming RSA private keys without a fixed count limit. Successfully processing a rotation/key-wrap that proves the peer is using a newer local public RSA key allows retirement of all older private RSA keys. The same add-new / retire-older-on-proof principle applies to symmetric decryption keys.
- The only proof that a key is in use by the peer is successful cryptographic processing of an incoming transport message using that key. Any transport message can provide this proof; no separate confirmation or special `delivered` packet is introduced for key rotation. On success, prune only the older entries in the queue to which that key belongs. Decrypting a message with a key from one queue never changes the other queue.
- Rotation is time-based, currently every 24 hours from the previous rotation message's server creation timestamp. Message count is not a rotation trigger. This timestamp is used only for the rotation schedule, not to compare, prioritize, or order keys. A new rotation is still initiated when the 24-hour interval has elapsed even if an earlier rotation has not yet been confirmed/processed by the peer.
- The existing `sender_seq` remains solely the transport ordering/deduplication sequence; it does not establish key priority.
- When a rotation is triggered, it is carried by an ordinary outgoing message. Rotation fields are grouped in one authenticated rotation header. The precise binary/JSON envelope encoding and AAD fields are specified in the proposed envelope format section below.

### Pairwise v2 cryptographic envelope format

The current Pairwise v2 plaintext message shape is `{ type, seq, body }`. The current encrypted outer envelope is `{ v: 2, data }`; `data` frames the AES-GCM nonce and ciphertext/tag. Transport metadata remains outside the encrypted envelope: `sender_seq`, recipient `inbox_seq`, server `created_at`, sender/recipient surrogates, and `payload`. The current envelope AAD binds protocol name, envelope version, and direction; it does not yet bind `sender_seq`.

Proposed replacement shape for a message carrying a rotation:

- Outer envelope: `{ v, rotation?, data }`.
- `rotation` is optional. When present, it contains one encrypted/authenticated rotation header, using the previously shared symmetric key. Its AES-GCM nonce must be available to the receiver before decryption; it may be carried as framing alongside the ciphertext (as the current `data` framing does), rather than as a separately named JSON field. The nonce is public metadata, not secret key material.
- The decrypted rotation header contains the new symmetric key wrapped to the peer's current RSA public key (`wrapped_symmetric_key`) and the sender's new RSA public key (`new_public_key`). These names describe the contents more clearly than the generic `wrapped_key` and `public_key`.
- `data` contains the ordinary message body encrypted under the new symmetric key. The inner plaintext remains `{ type, seq, body }`; no new inner message type is required for rotation.
- Authenticate the rotation header with key material derived from the previously shared symmetric key. Authenticate/decrypt the body with key material derived from the message's active symmetric key. Use HKDF domain separation to derive distinct AES-GCM keys for the rotation-header and message-body purposes.
- Proposed AAD for each layer includes protocol identifier, envelope version, direction, `sender_seq`, and a purpose label (`rotation-header` or `message-body`). The body AAD also cryptographically binds it to the rotation-header ciphertext when a rotation block is present, preventing a header from one message being paired with another message's body.
- `created_at` and recipient `inbox_seq` are not included in AAD: they are assigned by the server after the sender has prepared/encrypted the message. `sender_seq` is already allocated before encryption and can be included in AAD.

The format is finalized for implementation with the following concrete encoding:

- The outer envelope remains Pairwise protocol version 2: `{ v: 2, rotation?, data }`. The optional `rotation` and required `data` values are unpadded Base64URL binary frames. Each frame is exactly a 12-byte AES-GCM nonce followed by ciphertext and the 16-byte authentication tag.
- `rotation` is encrypted with an AES-GCM key derived from the previously shared symmetric key using HKDF-SHA-256 and the purpose label `rotation-header`.
- `data` is encrypted with an AES-GCM key derived from the body symmetric key using HKDF-SHA-256 and the purpose label `message-body`.
- HKDF uses a SHA-256 digest of the fixed Pairwise v2 envelope protocol identifier as salt. The info value is the fixed protocol identifier, envelope version, direction, and purpose label, separated by ASCII `|`.
- AAD is UTF-8 encoding of the canonical ASCII fields, separated by ASCII `|`: protocol identifier, envelope version, direction, decimal transport `sender_seq`, and purpose label. For `data`, when `rotation` is present, append `rotation=` followed by the exact Base64URL rotation frame. The rotation header AAD does not include the rotation frame itself.
- `sender_seq` is allocated before encryption and is included in AAD. Server-assigned `created_at` and recipient `inbox_seq` are not included.
- A receiver stages all key and RSA changes while decrypting. It first authenticates/decrypts `rotation` with a retained symmetric key, unwraps and validates the new symmetric key with a retained local RSA private key, then decrypts `data` with that new key. For a message without `rotation`, it tries the retained keys in both queues and uses the key that authenticates the body. After the complete message and its Inbox effects succeed, the authenticated body key becomes the active current symmetric key for subsequent outgoing messages. For a rotation message, the newly unwrapped key is that active key. The receiver also commits the staged key-queue/RSA state only at this point. If any stage fails, the encrypted Inbox row remains pending and no key state is changed.
- For an incoming message with no rotation block, the receiver tries the retained symmetric keys from both independent queues. After successful message processing, it prunes only older entries in the queue containing the key that authenticated the message. With a rotation block, the newly unwrapped key is appended to the queue belonging to the sender of that rotation; the same queue-pruning rule applies after the body is successfully processed.
- The initial invitation-derived secret seeds both queues as the common bootstrap key. It remains available in the other queue when one queue independently retires its older entries; no cross-queue pruning occurs.
- The invitation creator generates an RSA key pair when creating the invitation. The public key is encrypted locally with the invitation-derived secret and carried in the invitation URL package as `creator_public_key_ciphertext`; the private key remains only in local IndexedDB alongside the issued invitation. This keeps the invitation public-key material out of Supabase: the existing server invitation payload has a small size constraint and is not changed. The redeemer decrypts the creator public key locally and creates its own RSA key pair when redeeming. The first contact-link message carries a normal rotation header: it wraps a fresh symmetric key to the invitation creator's public key and includes the redeemer's new public key. After the link message is fully processed, the creator's one-time local invitation record is deleted; the RSA private key remains in the contact's key history. Thus the first normal exchange moves off the invitation-derived key without a separate rotation message type. No database schema migration is required.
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
