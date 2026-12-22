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

### Multi-tab processing

A SharedWorker coordinates Inbox and Realtime processing across open tabs. Tabs keep independent UI state while receiving conversation and call activity updates from the shared worker. Call ownership is coordinated separately so one contact's call is not duplicated across tabs.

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
