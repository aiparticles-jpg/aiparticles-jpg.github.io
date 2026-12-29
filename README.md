# VoiceLink

VoiceLink is a static browser application for private, end-to-end encrypted messaging and direct voice calls.

Production app: https://aiparticles-jpg.github.io/

## Current architecture

- **Frontend:** static HTML, CSS, and JavaScript served by GitHub Pages.
- **Identity and invitations:** Supabase Anonymous Auth supplies the session identity. A one-time 256-bit invitation secret is shared by the two participants and is used as initial pairwise key material.
- **Contacts:** contact records and display names are stored locally. Supabase stores pairwise routing records; each participant is addressed using a distinct random 64-bit hexadecimal surrogate.
- **Messaging and call signaling:** encrypted Pairwise v2 envelopes are submitted to the durable Supabase Inbox. Private Supabase Realtime Broadcast wakes the recipient; the durable Inbox remains the recovery source.
- **Multi-tab coordination:** one SharedWorker owns the shared Inbox/Realtime processing. Tabs render their own contact and conversation UI.
- **Calls:** WebRTC audio is peer-to-peer. STUN is used; there is no TURN relay.
- **Push notifications:** Render exposes the Pairwise push endpoint at `/v2/push` and delivers notifications through OneSignal. The browser submits an encrypted directional permission, not a peer's raw Subscription ID.

## UI consistency\n\nCross-browser control typography and sizing rules are documented in [UI control standardization](docs/UI-CONTROL-STANDARDIZATION.md).\n\n## Development checks

The current automated checks are in `.github/workflows/` and `tests/`. Run the Node test suite with:

```sh
node --test tests/*.test.mjs
```

The Render backend has its own package in `backend/`:

```sh
cd backend
npm install
npm start
```

The backend health endpoint is `GET /health`; its push endpoint is `POST /v2/push`.

## Data reset

The current browser application starts with the Pairwise v2 local database. It does not import or migrate data from the retired local-store schema.
