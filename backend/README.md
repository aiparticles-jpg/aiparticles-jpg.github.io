# VoiceLink push backend

Render is the only component allowed to handle a OneSignal Subscription ID in plaintext. The browser, SharedWorker, Supabase database, and Supabase Edge Functions handle only opaque encrypted push targets or directional permissions.

## Security invariants

- A OneSignal Subscription ID must never leave Render in plaintext.
- The Subscription ID is bound inseparably to its owner's real Supabase Auth user ID.
- The browser never reads `OneSignal.User.PushSubscription.id`.
- Supabase receives only an opaque encrypted push target. It cannot decrypt the encrypted push target or learn the Subscription ID.
- Render verifies the caller's Supabase Auth access token before issuing encrypted push targets and permissions, or accepting a push request.
- Only Render decrypts the encrypted push target, verifies the owner binding, and calls OneSignal.
- The shareable invitation contains only the one-time invitation ID. The encrypted push target is stored in the invitation's protected server-side payload.

## Registration order and flow

1. Supabase Auth creates/loads the anonymous session and provides `user.id` and an access token.
2. The browser initializes OneSignal and calls `OneSignal.login(user.id)` **before** asking for push permission or calling `optIn()`.
3. After the user grants permission and the SDK opts in, the browser sends only its Supabase access token to `POST /v2/register`.
4. Render verifies that token with Supabase Auth, looks up the OneSignal User by `external_id=user.id`, obtains the enabled Web Push Subscription ID, and encrypts `(owner_user_id, subscription_id)` using the Render-only key.
5. Render returns only the opaque encrypted push target. The browser stores and forwards the encrypted push target without opening it. The Render registration response field is `encrypted_push_target`.
6. Invitation creation sends the signed opaque credential to the Supabase Edge Function, which verifies Render's signature locally and stores the encrypted push target in the protected invitation payload without contacting Render. Redemption verifies the encrypted push target signature again against the invitation's actual owner ID.
7. The invitation URL itself still contains only the one-time `invitation_id`.

This ordering is enforced in the application: Auth identity is established first, OneSignal is logged in with that identity second, and Render registration happens only after that and after Web Push is subscribed.

## Pairwise permission flow

- Render issues an encrypted push target containing an AES-256-GCM encrypted owner ID and Subscription ID plus an Ed25519 signature over the encrypted bytes and owner ID. Supabase verifies the signature using Render's public key; it never receives the AES key and cannot decrypt the Subscription ID.
- Invitation creation verifies the Render signature locally in the Edge Function and stores the encrypted push target in the protected invitation payload. No Render request is made.
- On invitation redemption, the Edge Function verifies the signature against the invitation's actual owner ID before consuming the invitation. It then signs the directional permission locally using a separate Supabase Ed25519 private key. No Render request is made.
- On the first outbound pairwise message, the Edge Function resolves the existing pair and signs the reverse directional permission locally. No Render request is made.
- The signed permission JSON contains `v`, `encrypted_push_target`, and `sender_surrogate_for_recipient`. The sender UUID is signed as external context rather than duplicated in the JSON. Render verifies the permission signature using Supabase's public key.
- At push delivery, Render verifies the Supabase permission signature, verifies the embedded Render encrypted-push-target signature, decrypts the encrypted push target with its AES key, checks the authenticated sender binding, and submits the notification to OneSignal.
- The database stores/transports the signed permission payload containing the opaque encrypted push target. The Subscription ID remains encrypted and the browser never receives it.
- The existing one-time-per-contact bootstrap marker is set only after message submission succeeds. Later messages do not repeat the encrypted push target.
- Render does not query Supabase during push delivery.

## Render endpoints

- `GET /health` — service health.
- `POST /v2/register` — verifies Supabase Auth, looks up the Web Push Subscription by OneSignal External ID, encrypts the owner and subscription identifiers into an encrypted push target, and signs it.
- `POST /v2/push` — verifies Supabase Auth and both Ed25519 signature layers, decrypts the encrypted push target, and sends the push notification through OneSignal.

There is no UUID-era `/v1/push` compatibility endpoint and no test-only Realtime publishing route.

## Render configuration

Configure the Render Web Service with:

- Root Directory: `backend`
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Required environment variables:

- `ONESIGNAL_REST_API_KEY`
- `PUSH_PERMISSION_AES256GCM_KEY` — 32-byte AES key encoded as 64 hexadecimal characters; Render only.
- `PUSH_CREDENTIAL_SIGNING_PRIVATE_KEY` — Render Ed25519 PKCS#8 PEM private key.
- `PUSH_CREDENTIAL_SIGNING_PUBLIC_KEY` — matching Render Ed25519 SPKI PEM public key.
- `PUSH_PERMISSION_SIGNING_PUBLIC_KEY` — Supabase Ed25519 SPKI PEM public key.
- `SUPABASE_URL` — VoiceLink Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY` — Supabase publishable/anon key used by Render to verify access tokens through Auth.

Secrets must remain on Render. Never put them in frontend code or commit them to the repository. Do not log Subscription IDs, decrypted push-target payloads, ciphertexts, user IDs, request bodies, or OneSignal response bodies.

## Supabase Edge Function secrets

- `PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY` — Render's Ed25519 SPKI PEM public key.
- `PUSH_PERMISSION_SIGNING_PRIVATE_KEY` — Supabase's Ed25519 PKCS#8 PEM private key.

The Supabase private signing key must never be placed on Render or in the browser. The Render credential private key must never be placed in Supabase. The two key pairs have separate purposes.
