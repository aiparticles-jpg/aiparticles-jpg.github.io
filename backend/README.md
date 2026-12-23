# VoiceLink push backend

Render is the only component allowed to handle a OneSignal Subscription ID in plaintext. The browser, SharedWorker, Supabase database, and Supabase Edge Functions must only handle the opaque encrypted Render credential.

This document describes the required Pairwise v2 protocol. The current implementation is being brought into compliance; do not treat older code paths as protocol authority.

## Security invariants

- A OneSignal Subscription ID must never be exposed in plaintext outside Render.
- The Subscription ID is bound inseparably to its owner's real Supabase Auth user ID.
- Render creates the protected credential. The credential contains the Subscription ID and owner identity in an authenticated, encrypted form that only Render can decrypt.
- The browser stores and forwards only that opaque credential. It must not extract, decrypt, reconstruct, or separately transmit the Subscription ID.
- Supabase stores/transports only the opaque credential and pairwise surrogate identifiers. It must not receive a plaintext Subscription ID and must not have the ability to decrypt the Render credential.
- Only Render decrypts the credential, verifies the user binding and authorization, and calls OneSignal.
- The invitation payload contains only the server-generated invitation ID; it does not expose a Subscription ID or the protected credential.

## Registration and invitation flow

1. Supabase Auth establishes the current anonymous user ID.
2. The browser completes OneSignal subscription registration through the Render-controlled registration flow. Render obtains/validates the Subscription ID and binds it to the authenticated Supabase user ID.
3. Render returns an opaque encrypted credential representing the bound `(owner_supabase_user_id, subscription_id)` pair. The browser never receives the Subscription ID in plaintext.
4. When creating an invitation, the browser submits that opaque credential to Supabase. Supabase validates/associates the credential as required by the invitation flow, without decrypting it or learning the Subscription ID.
5. The invitation itself contains only the server-generated, one-time invitation ID. The credential is held as protected invitation data, not embedded in the shareable invitation link.

## Redemption and pairwise delivery permission

1. The recipient redeems the one-time invitation.
2. Supabase atomically consumes the invitation and returns the pairwise contact surrogate plus the inviter's opaque Render credential, re-bound/authorized for the redeemer as the permitted sender.
3. The browser stores that opaque credential locally for that contact. It does not decrypt it.
4. The reverse direction is established by the other participant's own normal pairwise message/linking flow; the same rule applies: only opaque Render credentials may cross browser/Supabase boundaries.
5. For push delivery, the browser sends Render its authenticated Supabase user ID, event metadata, and the opaque credential. Render decrypts it, verifies that the embedded owner/allowed-sender binding matches the authenticated caller and the intended pairwise direction, then submits the notification to OneSignal.
6. Render does not query Supabase during push delivery. Pairwise authorization and surrogate routing information are carried in the protected credential and request.

## Pairwise message bootstrap

A Subscription ID credential is sent to a contact only when that contact has not yet received it. It is not repeated on every message after successful transfer. The message transport may carry the opaque credential as bootstrap metadata, but never a plaintext Subscription ID. Failed or unavailable bootstrap delivery must not be marked as completed.

## Render endpoints

- `GET /health` — service health.
- `POST /v2/push` — decrypts and validates an opaque directional permission, then sends a push notification through OneSignal.
- The OneSignal registration/credential-issuance endpoint is part of the required protocol and must be implemented on Render; it must return only the opaque encrypted owner-bound credential.

There is no UUID-era `/v1/push` compatibility endpoint and no test-only Realtime publishing route.

## Render configuration

Configure the Render Web Service with:

- Root Directory: `backend`
- Build Command: `npm install`
- Start Command: `npm start`
- Health Check Path: `/health`

Required private environment variables include:

- `ONESIGNAL_REST_API_KEY`
- A Render-only credential encryption/authentication key for the owner-bound Subscription ID credential.

Secrets must remain on Render. Never put them in frontend code or commit them to the repository. Do not log Subscription IDs, decrypted credentials, ciphertexts, user IDs, request bodies, or OneSignal response bodies.

## Implementation boundary

No database migrations, schema changes, or new SQL functions are part of this correction. The existing database will be cleared before the clean start. Update application/Render code to use the protocol above and remove the current path in which a plaintext `subscription_id` is sent from the browser to a Supabase Edge Function.
