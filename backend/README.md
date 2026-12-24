# VoiceLink push backend

Render is the only component allowed to handle a OneSignal Subscription ID in plaintext. The browser, SharedWorker, Supabase database, and Supabase Edge Functions handle only opaque encrypted credentials or directional permissions.

## Security invariants

- A OneSignal Subscription ID must never leave Render in plaintext.
- The Subscription ID is bound inseparably to its owner's real Supabase Auth user ID.
- The browser never reads `OneSignal.User.PushSubscription.id`.
- Supabase receives only an opaque owner credential. It cannot decrypt that credential or learn the Subscription ID.
- Render verifies the caller's Supabase Auth access token before issuing credentials, permissions, or accepting a push request.
- Only Render decrypts the owner credential, verifies the owner binding, and calls OneSignal.
- The shareable invitation contains only the one-time invitation ID. The opaque credential is stored in the invitation's protected server-side payload.

## Registration order and flow

1. Supabase Auth creates/loads the anonymous session and provides `user.id` and an access token.
2. The browser initializes OneSignal and calls `OneSignal.login(user.id)` **before** asking for push permission or calling `optIn()`.
3. After the user grants permission and the SDK opts in, the browser sends only its Supabase access token to `POST /v2/register`.
4. Render verifies that token with Supabase Auth, looks up the OneSignal User by `external_id=user.id`, obtains the enabled Web Push Subscription ID, and encrypts `(owner_user_id, subscription_id)` using the Render-only key.
5. Render returns only the opaque encrypted owner credential. The browser stores/forwards that credential without opening it.
6. Invitation creation sends the opaque credential to the Supabase Edge Function, which stores it in the protected invitation payload without contacting Render. Credential verification is deferred until redemption.
7. The invitation URL itself still contains only the one-time `invitation_id`.

This ordering is enforced in the application: Auth identity is established first, OneSignal is logged in with that identity second, and Render registration happens only after that and after Web Push is subscribed.

## Pairwise permission flow

- On invitation redemption, the Edge Function first asks Render `POST /v2/validate-invitation-credential` to authenticate the credential and confirm that its embedded owner matches the invitation owner. Only then does it atomically redeem the invitation and ask Render `POST /v2/permission` to create the directional permission. A confirmed invalid credential causes the invitation row to be invalidated without creating a contact; temporary Render unavailability leaves the invitation intact.
- On the first outbound pairwise message to a contact, the sender may attach its opaque owner credential as bootstrap metadata. The Edge Function resolves the existing pair, then asks Render `POST /v2/delegate-permission` to create the reverse directional permission for that contact.
- The Supabase database stores/transports only the resulting encrypted directional permission. The browser never receives the recipient Subscription ID.
- The existing one-time-per-contact bootstrap marker is set only after the message submission succeeds. Later messages do not repeat the credential.
- Push delivery uses `POST /v2/push` with the sender's Supabase access token, event metadata, and the opaque directional permission. Render verifies that the token's user ID matches the permission's allowed sender, decrypts the permission, and submits the notification to OneSignal.
- Render does not query Supabase during push delivery.
- Push registration is optional. If an invitation has no owner credential, redemption does not depend on Render. If it contains a credential, Render must validate it before redemption; a temporary Render outage returns a retryable error and leaves the invitation intact. Directional permission issuance after successful validation remains optional, and a later outbound message can perform the one-time reverse bootstrap.

## Render endpoints

- `GET /health` — service health.
- `POST /v2/register` — verifies Supabase Auth, looks up the Web Push Subscription by OneSignal External ID, and returns an opaque owner-bound credential.
- `POST /v2/validate-owner-credential` — legacy endpoint retained for direct owner validation.
- `POST /v2/validate-invitation-credential` — verifies that an invitation credential is valid and belongs to the invitation owner, not the redeemer.
- `POST /v2/permission` — turns an inviter's opaque owner credential into a permission for the authenticated redeemer.
- `POST /v2/delegate-permission` — turns the authenticated sender's owner credential into a directional permission for the other member of an existing pair.
- `POST /v2/push` — verifies Supabase Auth, decrypts a directional permission, and sends the push notification through OneSignal.

There is no UUID-era `/v1/push` compatibility endpoint and no test-only Realtime publishing route.

## Render configuration

Configure the Render Web Service with:

- Root Directory: `backend`
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Required environment variables:

- `ONESIGNAL_REST_API_KEY`
- `PUSH_PERMISSION_AES256GCM_KEY` — 32-byte key encoded as 64 hexadecimal characters; Render only.
- `SUPABASE_URL` — VoiceLink Supabase project URL.
- `SUPABASE_PUBLISHABLE_KEY` or `SUPABASE_ANON_KEY` — Supabase publishable/anon key used by Render to verify access tokens through Auth.

Secrets must remain on Render. Never put them in frontend code or commit them to the repository. Do not log Subscription IDs, decrypted credentials, ciphertexts, user IDs, request bodies, or OneSignal response bodies.

## Implementation boundary

The invitation payload lookup returns its owner ID for Render-side credential binding. A narrowly scoped service-role SQL function invalidates an invitation only after Render confirms its credential is invalid; it does not create a pair. The Edge Functions pass opaque values to Render; they do not decrypt Subscription IDs or encrypt push permissions themselves.
