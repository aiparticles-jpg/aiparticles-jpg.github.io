# VoiceLink architecture

This document describes the active Pairwise v2 application. Retired UUID-era contact packages, ntfy signaling, and the abandoned Cloudflare Worker transport are not part of the current design.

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

- Supabase must never receive the original `invitation_id`, nor a value that acts as a reusable bearer credential for redeeming an invitation.
- Supabase stores only the server-side invitation lookup/consumption data it needs and ciphertexts. It must not store the invitation-derived encryption key, pairwise symmetric keys, or private RSA keys.
- Message bodies and cryptographic key-transition data are authenticated and encrypted on the clients. A party with full database/RPC/Realtime control must not be able to read message contents or silently replace a participant's cryptographic keys.
- A compromised Supabase may still observe traffic metadata and may delete, delay, replay, reorder, or block data. Client-side authentication, replay protection, and strict processing order must detect invalid data and prevent it from silently changing cryptographic state. Availability is not guaranteed.
- This threat model does not protect against a compromised application origin that serves malicious JavaScript, a compromised participant device, or an endpoint that exposes plaintext after decryption.

### Invitation bootstrap without disclosing invitation_id to Supabase

Planned protocol:

1. Participant A generates a random 256-bit `invitation_id` locally.
2. A derives a dedicated invitation encryption key locally from that secret using a standard KDF with domain separation (for example HKDF-SHA-256). The raw invitation ID is not used directly as an AES key.
3. A generates its RSA key pair locally and encrypts/authenticates its public RSA key with AES-GCM under the derived invitation key. The invitation record in Supabase stores the ciphertext, nonce and the non-secret lookup/consumption identifier; it does not store the plaintext public key.
4. Participant B obtains the invitation ID through the invitation itself, derives the same key locally, fetches the encrypted public key and authenticates/decrypts it locally. A database attacker cannot substitute another public key without causing authentication failure.
5. B creates the initial random pairwise symmetric key and its own RSA key pair locally. B sends the initial contact message with the new symmetric key wrapped to A's recovered RSA public key, B's public RSA key, and the initial message body encrypted under the new symmetric key. The bootstrap fields must also be authenticated with key material derived from the invitation ID so A can verify B's possession of the invitation secret and the binding of B's public key to this invitation.
6. A verifies the bootstrap authentication locally, unwraps the initial symmetric key with its invitation RSA private key, decrypts the body, and stores B's authenticated public RSA key.

All invitation-derived cryptography stays in the browser. The invitation ID must not be included in RPC arguments, request bodies, telemetry, diagnostics, or server-visible URL query/path components. If carried in a browser URL, use a fragment or another client-only transfer mechanism and ensure it is not copied into referrers or logs.

The exact server-side redemption/consumption handshake remains to be designed and audited. It must preserve one-time, atomic invitation consumption and resist unauthorized consumption/denial-of-service without sending the invitation ID or a reusable hash-as-bearer-token to Supabase. A database-held hash may be used only if its role and exposure do not turn it into a redeemable bearer credential. Do not assume the current RPC flow already meets this target.

AES-GCM authentication must bind the encrypted public key to the specific invitation and its purpose using authenticated associated data (AAD). Nonces must be generated and managed according to AES-GCM requirements. Replay/rollback protection and invitation expiry/one-time use must be enforced; encryption alone does not prevent a server from replaying an older valid ciphertext.

### Pairwise symmetric-key and RSA-key rotation target

This is the planned replacement for the existing request/response rotation implementation. Do not treat the older `rotation_request` / `rotation_response` handlers or `current/previous/pending` slot model as the target design.

- Each participant has exactly one current outgoing symmetric key.
- Each participant retains an ordered set of incoming symmetric decryption keys while older messages may still arrive.
- A normal outgoing message may carry a rotation header; there are no standalone rotation request, response, or confirmation messages.
- When rotating, the sender creates a fresh random symmetric key, wraps it to the peer's current public RSA key, creates a fresh RSA key pair, includes its new public RSA key, authenticates the complete rotation header with the previously shared symmetric key, and encrypts the ordinary message body with the new symmetric key.
- The receiver authenticates the rotation header with the prior symmetric key before trusting it, unwraps the new symmetric key with one of its retained RSA private keys, authenticates the sender's new public RSA key, then decrypts the message body. The receiver changes its outgoing key only if the proposal wins the deterministic conflict rule.
- RSA private keys used for incoming key wraps are retained in an ordered set. A successfully authenticated, successfully unwrapped later key-wrap addressed to a newer local RSA key proves the peer has advanced to that RSA public key. Only then may older local RSA private keys be retired. An ordinary message without a key-wrap does not prove RSA-key advancement.
- Successful decryption with an older symmetric key must never roll the outgoing key backwards or delete newer incoming keys.
- On simultaneous symmetric rotations, both parties compare the same deterministic proposal tuple, planned as `(rotation_timestamp, stable_sender_id)`. The losing proposal key remains available to decrypt its already-sent message; it is not immediately discarded. Timestamp is an ordering token, not a trusted wall-clock guarantee. Persistent uniqueness/monotonicity and replay handling for proposals must be specified.
- A normal delivered receipt sent under the winning key provides the ordinary protocol-level evidence that the peer has processed the transition; do not add a separate rotation-confirm message.

### Mandatory strict Outbox and Inbox ordering

Strict per-contact ordering is a protocol invariant, not a best-effort optimization.

**Outbox:**

- A later message must never be submitted while any earlier message for that contact remains unaccepted by the server.
- If the earliest queued message fails, is delayed, or has an uncertain result, processing stops at that message. No skipping ahead under any condition.
- Each queued message is bound to its encryption key and its fully prepared ciphertext before it can be retried. Retries reuse the exact ciphertext and original sender sequence; they do not re-encrypt with a newer key.
- The queue resumes only when the earliest item is definitively accepted or otherwise resolved without violating sequence continuity.

**Inbox:**

- A later message from a sender must never be cryptographically processed while an earlier message in that sender's sequence remains unprocessed.
- Authentication failure, decryption failure, missing key, temporary storage failure, or any unresolved earlier item blocks processing of every later item for that sender. Do not quarantine-and-skip in a way that allows later messages to change key state.
- Key promotion, key pruning, delivery receipts, and application-level effects happen only as part of successfully processing the current earliest message.
- Realtime notifications are hints to drain the durable Inbox; they do not authorize bypassing sequence order.

These rules are required for safe retirement of old symmetric and RSA keys. Transport sorting alone is insufficient; the durable Outbox submit loop and Inbox cryptographic processor must both enforce stop-on-first-unresolved-item behavior.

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
