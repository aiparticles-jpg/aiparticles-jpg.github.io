# VoiceLink push backend

Render is the only component allowed to handle a OneSignal Subscription ID in plaintext. The browser, SharedWorker, Supabase database, and Supabase Edge Functions handle only opaque encrypted push targets or directional permissions.

## Security invariants

- A OneSignal Subscription ID must never leave Render in plaintext.
- Render encrypts only the OneSignal Subscription ID. Its Ed25519 signature binds the ciphertext to its registering user's Supabase Auth UUID.
- The browser never reads `OneSignal.User.PushSubscription.id`.
- Supabase initially receives `signed_encrypted_push_target`, verifies the Render signature against the authenticated owner's UUID, then strips the signature and stores/transports only `encrypted_push_target`.
- Render verifies the caller's Supabase Auth access token before issuing encrypted push targets or accepting a push request.
- Only Render decrypts the encrypted push target and calls OneSignal.
- The shareable invitation contains only the one-time invitation ID. The encrypted push target is stored in the invitation's protected server-side payload.

## Registration order and flow

1. Supabase Auth creates/loads the anonymous session and provides `user.id` and an access token.
2. The browser initializes OneSignal and calls `OneSignal.login(user.id)` **before** asking for push permission or calling `optIn()`.
3. After the user grants permission and the SDK opts in, the browser sends only its Supabase access token to `POST /v2/register`.
4. Render verifies that token with Supabase Auth, looks up the OneSignal User by `external_id=user.id`, obtains the enabled Web Push Subscription ID, encrypts only that Subscription ID using the Render-only AES key, and signs the encrypted bytes with the registering user's UUID as signed context.
5. Render returns `signed_encrypted_push_target`. The browser stores and forwards it without opening it. The Render registration response field is `signed_encrypted_push_target`.
6. Invitation creation sends the signed opaque target to the Supabase Edge Function. Supabase verifies Render's signature using the authenticated creator's UUID and stores the target in the protected invitation payload. Redemption reuses the target already verified and stored by Supabase; it does not verify the Render signature again.
7. The invitation URL itself still contains only the one-time `invitation_id`.

This ordering is enforced in the application: Auth identity is established first, OneSignal is logged in with that identity second, and Render registration happens only after that and after Web Push is subscribed.

## Pairwise permission flow

- Render issues an encrypted push target containing only the AES-256-GCM encrypted Subscription ID. Its Ed25519 signature covers the IV and ciphertext together with the registering owner's UUID as external signed context. The UUID is not inside the ciphertext.
- Invitation creation verifies `signed_encrypted_push_target` locally using the authenticated creator's UUID, strips the Render signature, and stores only unsigned `encrypted_push_target` in the protected invitation payload. No Render request is made.
- On invitation redemption, Supabase reuses the unsigned `encrypted_push_target` already stored at invitation creation and signs the directional permission locally. No second Render-target signature check is needed, and no Render request is made.
- On the first outbound pairwise message, the Edge Function verifies the incoming `signed_encrypted_push_target` against the authenticated sender UUID, strips the Render signature, resolves the existing pair, and signs the reverse directional permission locally using the same helper as invitation redemption. No Render request is made.
- The signed permission JSON contains `v`, `encrypted_push_target`, and `sender_surrogate_for_recipient`. The sender UUID is signed as external context rather than duplicated in the JSON. Render verifies the permission signature using Supabase's public key.
- At push delivery, Render verifies the single Supabase permission signature using the authenticated sender UUID, decrypts the embedded unsigned `encrypted_push_target` with its AES key to obtain the Subscription ID, and submits the notification to OneSignal. There is no nested Render signature.
- The database stores/transports the Supabase-signed permission containing only the unsigned encrypted target. The Subscription ID remains encrypted and the browser never receives it.
- The existing one-time-per-contact bootstrap marker is set only after message submission succeeds. Later messages do not repeat the encrypted push target.
- Render does not query Supabase during push delivery.

## Render endpoints

- `GET /health` — service health.
- `POST /v2/register` — verifies Supabase Auth, looks up the Web Push Subscription by OneSignal External ID, encrypts only the Subscription ID, and signs the ciphertext with the authenticated owner's UUID as signed context.
- `POST /v2/push` — verifies Supabase Auth and the Supabase-signed directional permission, decrypts the encrypted push target, and sends the push notification through OneSignal.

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

This key encrypts and decrypts the OneSignal Subscription ID inside `encrypted_push_target` using AES-256-GCM. It is not an Ed25519 signing key. The active backend reads it only from Render's environment and does not call a Supabase RPC or read Supabase Vault. The unused Supabase Vault copy `voicelink-push-permission-aes256gcm-v1` has been deleted.
- `PUSH_CREDENTIAL_SIGNING_PRIVATE_KEY` — Render Ed25519 PKCS#8 PEM private key used only to sign `signed_encrypted_push_target`. The variable name is historical; there is no `push_credential` protocol field or object.
- `PUSH_PERMISSION_SIGNING_PUBLIC_KEY` — Supabase Ed25519 SPKI PEM public key.
- `SUPABASE_URL` — VoiceLink Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY` — Supabase publishable/anon key used by Render to verify access tokens through Auth.

Secrets must remain on Render. Never put them in frontend code or commit them to the repository. Do not log Subscription IDs, decrypted push-target payloads, ciphertexts, user IDs, request bodies, or OneSignal response bodies.

## Supabase Edge Function secrets

- `PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY` — Render's Ed25519 SPKI PEM public key used only to verify `signed_encrypted_push_target`. The variable name is historical; it is not a push-credential field.
- `PUSH_PERMISSION_SIGNING_PRIVATE_KEY` — Supabase's Ed25519 PKCS#8 PEM private key.

The Supabase private signing key must never be placed on Render or in the browser. The Render credential private key must never be placed in Supabase. The two key pairs have separate purposes.
