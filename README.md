# VoiceLink

VoiceLink is a browser-based private messaging and voice/video calling app.

Production: https://aiparticles-jpg.github.io/

## Current architecture

- GitHub Pages hosts the browser application. A small stateless Render service delivers push notifications only; it is not a signaling or message server. There is no Cloudflare signaling Worker.
- Supabase Anonymous Auth supplies the server-assigned identity used by invitations and Inbox authorization.
- Pairwise invitations contain a 256-bit shared secret. Supabase stores only its SHA-256 hash and consumes each invitation once.
- Each contact pair receives two random 64-bit directional surrogates. Surrogates are transport addresses, not encryption keys.
- Message content is encrypted in the browser with AES-GCM. The shared invitation secret is the pairwise key material.
- Messages are submitted through the pairwise Inbox RPC. Durable Inbox rows are the source of truth; Realtime is a wake-up signal.
- One SharedWorker owns Inbox processing across tabs. Web Locks coordinate per-contact call ownership.
- Push notifications use the current OneSignal integration and the pairwise push path.
- WebRTC uses direct peer-to-peer connectivity with STUN. There is no TURN relay or TCP audio fallback.
- Local application data lives in the fresh IndexedDB database `voicelink-pairwise` (schema version 1). The application does not migrate data from the retired UUID-era database.

## Current Supabase Edge Functions

- `create-pairwise-invitation`
- `redeem-pairwise-invitation`
- `submit-pairwise-message`

## Development and verification

Automated checks live in `tests/` and run through the GitHub Actions workflows in `.github/workflows/`. The pairwise browser harness is `/pairwise-v1-test.html`.

The database baseline in `supabase/migrations/` describes the current schema only. It is not a data migration and does not import contacts, messages, invitations, or identities from a previous installation.
