# VoiceLink push backend

The Render service is a small Node.js/Express endpoint for Pairwise push delivery. It does not carry chat messages or WebRTC media.

## Local run

Requires Node.js 20 or newer.

```sh
npm install
npm start
```

The service listens on `PORT` (default `3000`) and binds to `0.0.0.0`.

## Endpoints

- `GET /health` — service health.
- `POST /v2/push` — Pairwise push delivery.

There is no UUID-era `/v1/push` compatibility endpoint and no test-only Realtime publishing route.

## Pairwise push

The browser sends its authenticated Supabase user ID, event metadata, and an opaque encrypted directional permission. It does not send a recipient Subscription ID.

The backend decrypts the permission using `PUSH_PERMISSION_AES256GCM_KEY`, verifies that the permission belongs to the authenticated sender, resolves the recipient Subscription ID and recipient-specific sender surrogate from the encrypted permission, and submits the notification to OneSignal.

The permission is created by the current Pairwise invitation flow and stored by the browser in its Pairwise local database. The backend does not persist the permission or query Supabase during push delivery.

## Render configuration

Configure the Render Web Service with:

- Root Directory: `backend`
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Required private environment variables:

- `ONESIGNAL_REST_API_KEY`
- `PUSH_PERMISSION_AES256GCM_KEY`

The OneSignal App ID is public and embedded in the backend. Never put the REST API key or permission-encryption key in frontend code or commit them to the repository.

The API accepts browser requests only from `https://aiparticles-jpg.github.io`. Do not log secrets, permission ciphertexts, Subscription IDs, user IDs, request bodies, or OneSignal response bodies.
