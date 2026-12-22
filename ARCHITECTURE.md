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

- Deletion begins by blocking the contact in the SharedWorker and waiting for active Inbox processing to settle. The server then atomically removes the pair identity, pair messages, directional sender counters, matching Realtime events, and diagnostic snapshots containing the full or shortened pair surrogates or shared-key fingerprint. After server confirmation, the initiating tab scrubs those identifiers and fingerprints from its in-memory diagnostic buffers. The SharedWorker then atomically erases the local contact, shared secret and retained invitation secret, and clears the current own invitation URL only when it contains that same secret. Once that transaction succeeds, it broadcasts deletion so other tabs scrub their diagnostic buffers and refresh. Conversation/call history, Outbox, pending Inbox/quarantine rows, per-contact sequences, and call state are erased in the same local transaction.
- The recipient-wide Inbox counter and cursor are shared across contacts and are not deleted with one pair. Because physically deleting one pair's Inbox rows leaves sequence holes, the client advances over missing global Inbox sequence values while processing the ordered authoritative Inbox query. Per-contact sender sequences still enforce message ordering and gap detection.
- Sending to an unknown or deleted pair returns the ordinary successful submit acknowledgement but stores no message, creates no pair marker, emits no Realtime event or push, and creates no delivery state. There is no deletion tombstone or retained deleted-pair record. The sender therefore sees an ordinary send acknowledgement, while no delivery receipt arrives.

### Multi-tab processing

A SharedWorker coordinates Inbox and Realtime processing across open tabs. Tabs keep independent UI state while receiving conversation and call activity updates from the shared worker. Call ownership is coordinated separately so one contact's call is not duplicated across tabs.

### Pairwise contact deletion

Deletion is silent to the other participant. It does not send a contact-deleted event or create a tombstone. A sender who still has the contact receives the ordinary submit acknowledgement, but no Inbox row or push is created; without an incoming message there is no delivery receipt.

The operation is ordered as follows:

1. The SharedWorker synchronously places a temporary per-contact barrier. It waits for the current Inbox drain to settle. During the barrier, incoming encrypted rows are still persisted and the global Inbox cursor can advance, but the rows are not decrypted, displayed, or acknowledged as delivered.
2. The authenticated Supabase deletion RPC runs as one transaction. It locks the pair against concurrent message submission, deletes both directions of durable Inbox messages and pair-specific sender counters, removes matching Realtime Broadcast records and diagnostic snapshots, then deletes the pair identity row last. If this transaction fails, the browser removes the temporary barrier and resumes Inbox processing.
3. After the server confirms the commit, the SharedWorker promotes the temporary barrier to a final in-memory block and atomically erases the local contact, conversation, call history, outbox, per-contact sequence state, pending Inbox rows, quarantine, pending call cancellations, call state, and that contact's invitation secret. Other tabs are notified only after local cleanup completes.

The recipient Inbox counter is global across a user's contacts and is retained; deleting it would damage unrelated conversations. The global message ID sequence is also retained and its gaps do not identify a pair. Unredeemed invitation bindings are not tied to a recipient yet, so they are not contact records. User Auth identities and the user's other contacts are retained. No persistent deletion tombstone or audit row is created.

### Voice and push

- WebRTC carries voice directly between participants. STUN assists ICE discovery; the application does not configure a TURN relay.
- Render's `POST /v2/push` endpoint validates an encrypted, directional push permission and sends notifications through OneSignal.
- The browser does not choose a recipient Subscription ID in a push request.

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
