# VoiceLink backend

Minimal Node.js/Express service for VoiceLink.

## Local run

Requires Node.js 20 or newer.

```bash
npm install
npm start
```

The service listens on `PORT` (default: `3000`).

Health check:

```text
GET /health
```

Expected response:

```json
{
  "ok": true,
  "service": "voicelink-backend"
}
```

## Deploy on Render

Create a **Web Service** from the existing repository:

- Repository: `aiparticles-jpg/aiparticles-jpg.github.io`
- Root Directory: `backend`
- Runtime: Node
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Render provides the `PORT` environment variable. The server binds to `0.0.0.0`.

## Push API

### Active pairwise endpoint

Pairwise clients submit push events to:

```text
POST /v2/push
```

The request contains the caller's own Supabase Auth UUID, the opaque encrypted directional permission stored in that browser's IndexedDB, the event, call ID, expiry, and optional display metadata. It does **not** contain the recipient's OneSignal Subscription ID or peer UUID.

The backend decrypts the permission with `PUSH_PERMISSION_AES256GCM_KEY`, validates that the embedded `allowed_sender_user_id` matches the caller, and obtains the destination Subscription ID and recipient-specific sender surrogate from the authenticated ciphertext. It then submits the push to OneSignal. The backend does not query Supabase or persist the permission ciphertext during delivery.

Directional capabilities are created by the active invitation flow: `create-pairwise-invitation` optionally submits the creator's own Subscription ID as server-encrypted invitation data; `redeem-pairwise-invitation` consumes that data and returns the redeemer's opaque capability. The reverse direction is carried by the first ordinary `submit-pairwise-message` payload as `push_permission_ciphertext`. Browsers store only opaque capabilities in IndexedDB. No device-registration table, persistent push-permission table, permission readback API, or recurring issuance function exists.

### Legacy UUID endpoint

`POST /v1/push` remains in the backend source as a legacy compatibility route. It accepts a raw recipient Subscription ID and must not be used by the active pairwise client. Do not use this legacy request contract as a model for new clients.
## Security

Set `ONESIGNAL_REST_API_KEY` as a private environment variable in Render. Never put it in this repository or frontend code. The OneSignal App ID is public and is embedded in the backend.

The API accepts browser requests only from `https://aiparticles-jpg.github.io`. Do not log API keys, signatures, Subscription IDs, user IDs, request bodies, or OneSignal response bodies.


The `contact_request` event is a OneSignal wake-up notification only and remains valid for up to 12 hours, matching ntfy.sh's default message cache window. The signed contact package is published separately to the recipient's ntfy topic; it is not included in the push payload. The OneSignal service worker stores received push envelopes locally and notifies an open VoiceLink tab; the page then relies on the signed ntfy message for actual event validation and processing.
