# VoiceLink push backend

Render is the only component allowed to handle a OneSignal Subscription ID in plaintext. The browser, SharedWorker, Supabase database, and Supabase Edge Functions handle only opaque encrypted push targets or directional permissions.

## Security invariants

- A OneSignal Subscription ID must never leave Render in plaintext.
- Render encrypts only the OneSignal Subscription ID. Its Ed25519 signature binds the ciphertext to its registering user's Supabase Auth UUID.
- The browser never reads `OneSignal.User.PushSubscription.id`.
- Supabase initially receives `signed_encrypted_push_target`, verifies the Render signature against the authenticated owner's UUID, then strips the signature and stores/transports only `encrypted_push_target`.
- Render never receives or verifies a Supabase Auth access token and never calls Supabase. The browser supplies its own Supabase UUID as the agreed proof-of-knowledge secret; requests are sent over HTTPS.
- Only Render decrypts the encrypted push target and calls OneSignal.
- The shareable invitation contains only the one-time invitation ID. The encrypted push target is stored in the invitation's protected server-side payload.

## Registration order and flow

1. Supabase Auth creates/loads the anonymous session and provides the browser's own `user.id`.
2. The browser initializes OneSignal and calls `OneSignal.login(user.id)` **before** asking for push permission or calling `optIn()`.
3. After the user grants permission and the SDK opts in, the browser sends `POST /v2/register` with JSON body `{ "user_id": "<its own Supabase UUID>" }`. It sends no `Authorization` header and no Supabase access token.
4. Render uses the supplied secret UUID as the OneSignal External ID lookup key, obtains the enabled Web Push Subscription ID, encrypts only that Subscription ID using the Render-only AES key, and signs the encrypted bytes with the same UUID as external signed context. Render does not verify the UUID with Supabase.
5. Render returns `signed_encrypted_push_target`. The browser stores and forwards it without opening it. The Render registration response field is `signed_encrypted_push_target`.
6. Invitation creation sends the signed opaque target to the Supabase Edge Function. Supabase verifies Render's signature using the authenticated creator's UUID and stores the target in the protected invitation payload. Redemption reuses the target already verified and stored by Supabase; it does not verify the Render signature again.
7. The invitation URL itself still contains only the one-time `invitation_id`.

This ordering is enforced in the application: Auth identity is established first, OneSignal is logged in with that identity second, and Render registration happens only after that and after Web Push is subscribed. The UUID is the caller's proof of knowledge, not a bearer token; HTTPS protects it in transit.

## Pairwise permission flow

- Render issues an encrypted push target containing only the AES-256-GCM encrypted Subscription ID. Its Ed25519 signature covers the IV and ciphertext together with the registering owner's UUID as external signed context. The UUID is not inside the ciphertext.
- Invitation creation verifies `signed_encrypted_push_target` locally using the authenticated creator's UUID, strips the Render signature, and stores only unsigned `encrypted_push_target` in the protected invitation payload. No Render request is made.
- On invitation redemption, `redeem-pairwise-invitation` privately handles the permission the inviter issued to the redeemer: it reuses the unsigned `encrypted_push_target` stored in the invitation, combines it with the redeemer-side surrogate and authenticated redeemer UUID, and signs the directional permission. This permission lets the redeemer send Push to the inviter. It is not created by the browser and is never passed to `create-permission`. No second Render-target signature check or Render request is needed.
- For ordinary outbound messages, the SharedWorker prepares the sender's own permission before submission by calling the `create-permission` Edge Function with `permission_name: "push_permission"`, the contact's local surrogate, and the sender's own `signed_encrypted_push_target`. The function verifies the Render signature, resolves the peer and peer-side surrogate, signs the permission that lets the peer send Push to the sender, and returns the typed permission token. The SharedWorker places it in the `permissions` item and encrypts that item with the same active symmetric key as the main message (or the newly rotated key when a `rotation` item is present). New sends use v3 only; the receiver keeps a read-only v2 decrypt path for already stored Inbox rows, and no v2 payload is sent. The transport container is `{ v: 3, items: [{ type, v: 1, data }] }`; its order is optional `rotation`, optional `permissions`, then exactly one main message type such as `text` or `call_offer`.
- After preparation, the SharedWorker submits the complete payload directly through the existing `submit_pairwise_message_v1` RPC. Permission creation is not part of submission. An ambiguous retry reuses the exact stored payload; a definitive rejection returns the Outbox item to preparation so `create-permission` can run again.
- The signed permission token uses the external format `v2.push_permission.BASE64URL(JSON).BASE64URL(ED25519_SIGNATURE)`. Render checks the `push_permission` type on newly issued tokens before decoding. For continuity, Render also accepts previously issued untyped tokens that existing clients may still have stored locally; no current component issues that old shape. The SQL Inbox write validation accepts only the new typed shape. Its JSON contains exactly `v`, `encrypted_push_target`, and `sender_surrogate_for_recipient`. The sender UUID is signed as external context rather than duplicated in the JSON. Render verifies the permission signature using Supabase's public key. SQL validates the v3 container and encrypted item framing only; it cannot inspect the permission token inside the ciphertext.
- At push delivery, Render verifies the single Supabase permission signature using the required `user_id` supplied in the `/v2/push` JSON body as its external signed context, decrypts the embedded unsigned `encrypted_push_target` with its AES key to obtain the Subscription ID, and submits the notification to OneSignal. The `user_id` is the same proof-of-knowledge secret; changing it invalidates the permission signature. There is no nested Render signature.
- The database stores/transports only the encrypted v3 item. The signed permission token is encrypted inside `permissions`; its embedded push target remains encrypted end-to-end, and the Subscription ID remains encrypted and never reaches the browser.
- The existing one-time-per-contact bootstrap marker is set only after the message carrying the prepared permission succeeds. Later messages do not repeat the target unless a new permission is required.
- Render does not query Supabase during push delivery.

## Render endpoints

- `GET /health` — service health.
- `POST /v2/register` — accepts only `{ "user_id": "<owner UUID>" }`, looks up the Web Push Subscription by OneSignal External ID, encrypts only the Subscription ID, and signs the ciphertext with the supplied owner UUID as external context. No Supabase access token or `Authorization` header.
- `POST /v2/push` — requires `user_id` in the JSON body, verifies the Supabase-signed directional permission against that UUID as external signed context, decrypts the encrypted push target, and sends the push notification through OneSignal. No Supabase access token or `Authorization` header.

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

Secrets must remain on Render. Never put them in frontend code or commit them to the repository. Do not log Subscription IDs, decrypted push-target payloads, ciphertexts, user IDs, request bodies, or OneSignal response bodies.

## Supabase Edge Function secrets

- `PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY` — Render's Ed25519 SPKI PEM public key used only to verify `signed_encrypted_push_target`. The variable name is historical; it is not a push-credential field.
- `PUSH_PERMISSION_SIGNING_PRIVATE_KEY` — Supabase's Ed25519 PKCS#8 PEM private key.

The Supabase private signing key must never be placed on Render or in the browser. The Render credential private key must never be placed in Supabase. The two key pairs have separate purposes.
