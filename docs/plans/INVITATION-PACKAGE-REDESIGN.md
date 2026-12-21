# VoiceLink — Invitation package and private push routing redesign

**Current architecture (2026-12-22; supersedes the historical design and checkpoints below):** no device-registration flow or registry exists. Invitation creation is allowed without push registration and accepts the creator's own OneSignal Subscription ID optionally. `create-pairwise-invitation` encrypts that ID server-side and stores it as `invitation_payload.push_subscription_ciphertext` in the unredeemed invitation. `invitation_payload` is a JSONB object envelope with a 128-character serialized-size limit. `redeem-pairwise-invitation` atomically consumes/deletes the whole envelope and returns the redeemer's opaque Render push capability. The reverse capability travels in the first ordinary pairwise message: `submit-pairwise-message` adds server-encrypted `push_permission_ciphertext` metadata to the existing JSONB `payload`. There are exactly three active Edge Functions in this flow: `create-pairwise-invitation`, `redeem-pairwise-invitation`, and `submit-pairwise-message`. The retired `issue-push-permissions`, `consume-pairwise-push-bootstrap`, and `submit-pairwise-push-bootstrap` endpoints return HTTP 410; their source files and active call sites are absent from the repository, though physical registry deletion remains pending. No browser can decrypt Subscription IDs or push-permission ciphertext; trusted Supabase Edge Functions and Render can. E2EE message content remains encrypted/decrypted only by clients. Each new pair receives two independent random 64-bit directional contact aliases (16 lowercase hex characters), generated once on first redemption and reused for repeat invitations. `private.pairwise_contacts.created_at` is removed; all previous server pair rows were reset. IndexedDB schema v11 clears previous local pairwise contacts, history, outbox, and sequence data while preserving issued invitation secrets, so users add contacts again. The contact table stores the SHA-256 hash of the original invitation secret for local secret recovery. Client, SharedWorker, Edge Function, Render, and Service Worker validators all use the 16-hex alias format. Live SQL integration, 307 repository tests, browser syntax, Pages deployment, and two-browser push-receipt E2E have passed.  
**Scope:** формат pairwise invitation package, одноразовая передача зашифрованного Subscription ID через invitation binding, попарные суррогатные идентификаторы и двунаправленные push-разрешения для Render.  

> **Исторические разделы ниже:** исходные целевые проектные разделы и промежуточные checkpoints описывают прежние этапы и содержат отменённые варианты (device registration, отдельная выдача permission, отдельный bootstrap endpoint). Они не являются инструкцией для текущей реализации. Актуальная модель полностью изложена в блоке Current architecture выше и в последнем разделе `PAIRWISE-ACTIVE-PROTOCOL-MIGRATION.md`.
**Important:** этот документ фиксирует фактически развёрнутую архитектуру и сохраняет ниже исторические этапы. Клиентский pairwise v2 протокол уже переключён и развёрнут; устаревшие проектные checkpoints ниже не описывают текущий код.

## 1. Goals and trust model

The redesign has two related goals:

1. Contacts must not learn each other's real Supabase `user_id` or OneSignal Subscription ID.
2. Render must be able to authorize and deliver a push notification without querying Supabase or any database during the push request.

The design assumes normal operation of the trusted components:

- Supabase and Render are trusted.
- HTTPS works correctly.
- User browsers and devices are not compromised.
- A user's real `user_id` is treated as a secret identifier and is not disclosed to other contacts.
- A user's OneSignal Subscription ID is not disclosed to other users.
- The design is not intended to protect a user whose own browser/device is already compromised, or to survive compromise of Supabase or Render.

Do not add protocol complexity solely for scenarios excluded by these assumptions.

## 2. Invitation package version

The invitation package version identifies a schema revision, not an individual invitation.

- First schema revision released on a date: `YYYY-MM-DD`.
- Further schema revisions made on the same date: `YYYY-MM-DD_2`, `YYYY-MM-DD_3`, etc.
- No suffix is added merely because multiple invitations are created on the same day.
- Individual invitations are distinguished by `invitation_id`.

## 3. Invitation package contents

The package should contain only:

- `version` — schema revision in the format above.
- `invitation_id` — one-time, server-generated invitation identifier.
- `display_name` — optional display name.

The package must not contain:

- `user_id`
- OneSignal `subscription_id`
- A push-routing permission/token
- Any other stable identifier that allows contacts to correlate the inviter across different relationships.

Supabase identifies the inviter from the server-side invitation record and the authenticated/registered context. The package itself does not disclose the inviter's real identity.

## 4. User and OneSignal device registration

Each browser/device is registered for its own user. The intended flow is:

1. The user registers in Supabase and receives their own real `user_id`.
2. The browser/device registers with OneSignal through the Render registration flow and obtains its own OneSignal Subscription ID.
3. The registration flow supplies the user's own `user_id` to Render.
4. Render associates that `user_id` with the Subscription ID returned by OneSignal and issues a Render-authenticated proof/attestation of that binding.
5. The browser supplies that attestation when registering the device/creating an invitation with Supabase.
6. Supabase verifies the Render attestation and records the Subscription ID as belonging to that user.

The purpose of the attestation is to let Supabase verify that the `user_id ↔ subscription_id` binding was issued by Render, rather than trusting an arbitrary pair supplied by a browser.

This is the agreed ownership-binding mechanism at the architecture level. The exact attestation format, signature algorithm, key distribution, OneSignal registration calls, and verification endpoint are implementation details still to be specified. Do not add a separate, unrelated ownership-verification mechanism unless implementation research demonstrates a concrete gap in this flow.

A user's own real `user_id` and Subscription ID may be used by that user's browser and the trusted services. They must not be disclosed to other contacts.

## 5. Invitation ID generation

**Agreed target direction; not yet implemented:** generate `invitation_id` on the Supabase side inside the invitation-creation RPC.

Expected flow:

1. Browser requests invitation creation and supplies its own real `user_id` plus the Render-issued device-binding attestation.
2. Supabase verifies the attestation and confirms the registered device binding.
3. Supabase generates a cryptographically random 256-bit invitation identifier.
4. Supabase stores only its SHA-256 digest in the invitation record, along with the inviter's server-side identity and routing association.
5. Supabase returns the raw invitation identifier once to the browser.
6. Browser places it in the invitation package.

Current implementation differs: the browser currently generates the 32-byte value and Supabase registers its hash. This must not be described as already migrated.

## 6. Pairwise surrogate contact identifiers

A browser must know its own real Supabase `user_id`, but must not receive another user's real `user_id`.

For each directed viewer/subject relationship, Supabase provides a stable surrogate identifier:

- A sees C as `surrogate_C_for_A`.
- B sees C as `surrogate_C_for_B`.
- These values are different and must not allow A and B to correlate C by identifier.
- The same viewer must receive the same surrogate for the same contact across sessions, including after that contact is deleted and later added again. Reusing the stable surrogate is intentional: it lets a locally retained capability continue to address the same contact identity without a new relationship-generation mechanism.

A suitable derivation is a server-side HMAC with a secret held only by trusted server components:

`surrogate(viewer, subject) = HMAC(K, version || viewer_id || subject_id)`

Use canonical UUID bytes or unambiguous length-prefixed encoding and domain separation/versioning. The HMAC key must never be delivered to browsers.

Supabase retains the real contact relationships and the mapping/derivation inputs. Browser-side contact records use the viewer-specific surrogate rather than the other person's real UUID.

Surrogate IDs provide identifier unlinkability between contacts; they do not hide information separately disclosed through display names, avatars, message content, or other metadata.

## 7. Invitation redemption and browser-local push permissions

When B redeems A's invitation:

1. Supabase validates and atomically redeems the one-time invitation.
2. Supabase creates the A–B contact relationship.
3. Supabase creates/derives the appropriate pairwise surrogate IDs: B receives a surrogate for A, and A receives a different surrogate for B.
4. Each browser has its own registered device identity and OneSignal Subscription ID bound server-side.
5. Each browser independently obtains the directional push capability it needs through the authenticated `issue-push-permissions` Edge Function. The function resolves the pair's routing material server-side, encrypts a capability for the current caller, and returns only that caller's opaque ciphertext.

For the permission allowing B to send a push to A, the protected payload contains at least:

- `allowed_sender_user_id`: B's real user ID.
- `recipient_subscription_id`: A's OneSignal Subscription ID.
- A purpose/context marker identifying this as a push-routing permission.

The browser does not receive the plaintext fields. It receives only the opaque AEAD ciphertext and saves it in its own IndexedDB record, `pairwise_contacts.permission_ciphertext`. The peer obtains its reverse-direction capability independently from its own browser session.

**Storage rule:** the ciphertext is a local browser capability, not a server-side record. Supabase does not persist it in a permissions table, and there is no `get_my_push_permissions_v1()` readback path. On push send, the browser passes its locally stored ciphertext to Render `/v2/push`; Render decrypts and validates it without querying Supabase.

### 7.1 Permission lifetime, local deletion, and loss of browser data

The opaque capability remains usable while it is retained by the browser and its underlying device registration/routing binding remains valid. It is not a permanent server-side permission record.

- The sender's browser stores its own ciphertext in IndexedDB alongside the pairwise contact.
- Deleting the local contact deletes that browser's local copy. The recipient Service Worker independently suppresses notification display when the sender's surrogate is absent from the recipient's active local contacts.
- Re-adding a contact does not retrieve an old ciphertext from Supabase. A capability must be obtained again through the authenticated issuance flow while the required identity, relationship, and device-registration state are still available.
- If the browser loses the local identity/contact state needed to establish that it is the same registered participant, there is no server-side permission backup or recovery mechanism. A lost IndexedDB must not be described as recoverable from `private.push_permissions`.
- The Service Worker lookup uses the recipient-specific surrogate sender ID carried in push metadata, not another user's real Supabase UUID. The filter covers every notification path, including error/fallback paths.

Each browser/device is treated as an independent identity. There is no cross-device synchronization or server-side backup of the opaque push capability.

The redemption response must not return the other user's raw Subscription ID or real `user_id`.
## 8. Encryption of push permissions for Render

Supabase and Render are two trusted services exchanging data. An asymmetric public/private key arrangement is not a requirement for this service-to-service channel.

A symmetric authenticated-encryption scheme may be used, provided the encryption key is securely provisioned and held only by Supabase and Render. For example, an AEAD construction such as AES-256-GCM can provide:

- confidentiality: the browser cannot read the sender/recipient binding or Subscription ID;
- integrity/authentication: a party without the shared key cannot create or modify a valid encrypted permission.

The key is shared by the two services: Supabase uses it to encrypt; Render uses it to decrypt. It must not be delivered to browsers or other clients.

Under this agreed trust model, a separate digital signature on each encrypted permission is not required. The AEAD authentication tag proves that the ciphertext was created by a party possessing the shared service key (within the two-service trust boundary). Do not add a second signature layer unless a concrete implementation requirement establishes that the shared-key AEAD design is insufficient.

Bind protocol version, purpose, and relevant context as authenticated associated data where appropriate. Define key rotation and key-version handling during implementation.

## 9. Push delivery — no Supabase lookup

When B sends a push to A, B's browser sends Render:

- B's own real `user_id`;
- the opaque encrypted permission for B → A;
- the notification payload.

Render:

1. Decrypts and authenticates the permission using the shared service key.
2. Reads `allowed_sender_user_id` and `recipient_subscription_id`.
3. Compares the supplied sender `user_id` with `allowed_sender_user_id`.
4. Rejects the request if they do not match.
5. If they match, sends the notification to the Subscription ID inside the permission using OneSignal.

Render does not query Supabase or a database to resolve the recipient, validate the contact relationship, or retrieve the Subscription ID during this push request.

This comparison relies on the agreed trust assumption that each user's real `user_id` remains secret from other users and is supplied only by that user. Do not silently replace this agreed mechanism with a JWT requirement; any proposed change must identify a concrete attack path within the stated trust model and be discussed separately.

## 10. Supabase data responsibilities

Supabase remains the source of truth for:

- real user identities;
- each registered device's OneSignal Subscription ID and its Render-issued binding attestation;
- invitation records and one-time redemption state;
- contact relationships;
- pairwise surrogate derivation/mapping inputs;
- the server-side routing material and key access required to issue a caller-specific encrypted capability.

Supabase does **not** persist issued permission ciphertexts. The browser that receives a capability is responsible for storing it locally. Render holds the service encryption key and OneSignal credentials and performs push delivery; it does not need the contact graph or a database lookup for each push.
## 11. Explicit constraints

- Never include another user's real `user_id` or OneSignal Subscription ID in an invitation package or expose them to contacts.
- Never return the inviter's raw Subscription ID to the invitee browser during redemption.
- Use stable, viewer-specific surrogate IDs for contacts.
- Store each browser's opaque directional push capability only in that browser's IndexedDB; do not create a durable server-side copy or a permissions table.
- Do not provide a server readback API for issued permission ciphertexts. The sender supplies its locally stored ciphertext to Render.
- Local contact deletion removes that browser's local capability. Recipient-side Service Worker filtering independently suppresses notifications from contacts absent from the local active contact list.
- If the browser loses the identity/local state required to prove continuity with its registered device, do not claim the old capability can be recovered from Supabase.
- Keep the service-to-service symmetric AEAD key only in trusted Supabase/Render environments; never deliver it to browsers.
- Render authorizes the sender by comparing the supplied sender ID with the sender ID inside the decrypted permission.
- Render must not query Supabase or a database during push delivery.
- Do not introduce JWT-based sender authentication or additional ownership checks as assumed requirements without first identifying and explaining a concrete attack path compatible with the stated trust model.
## 12. Remaining design questions before implementation

The high-level architecture is agreed, but these details still need specification and codebase validation:

1. Exact Render registration flow and the Render-issued attestation format used by Supabase to verify `user_id ↔ subscription_id`.
2. Exact Supabase schema/RPC changes for device registration, invitations, contact relationships, surrogate IDs, and permission issuance.
3. Exact permission envelope format, AEAD nonce/tag handling, associated data, key storage, key rotation, and versioning.
4. Service Worker implementation of the active-contact filter: verify that the sender's recipient-specific surrogate is present in the local active contacts before every `showNotification()` call, including fallback/error paths. The current worker must be changed; its existing contact-name lookup only changes the displayed name and does not suppress unknown senders.
5. Ensure contact deletion updates the local active contact record used by the Service Worker, and that re-adding the same contact restores notification display using the stable surrogate. No relationship-generation or permission-revocation mechanism is required.
6. Multiple browsers/devices belonging to one person are explicitly out of scope. Each browser is treated as a separate identity with its own registration, contacts, and notification filter.

These are implementation/design details, not reasons to reintroduce raw identifiers into invitations or contact records.

## 13. Implementation status

Implementation is in progress. Production device attestation/registration, pairwise-surrogate derivation, server-issued invitation/redemption RPCs, directional push-permission storage, the issuance Edge Function, and Render `/v2/push` infrastructure are deployed. The active browser protocol still uses UUIDs until the coordinated E2E migration is complete.

## 12. Implementation checkpoint — 2026-12-17

This section records the repository/database audit; it does not mark the redesign as implemented.

### Verified current state

- The current contact package implementation in `js/contact-exchange.js` still requires and returns `user_id` and accepts `push_subscription_id`. This conflicts with sections 3 and 7 above. Do not remove these fields in isolation: the redemption, relationship, E2EE key routing, and push flows must be migrated together.
- Local contacts in `js/local-store.js` are still keyed by the other party's real Supabase UUID (`contacts`, keyPath `user_id`). The Service Worker still looks up `contacts.get(sender_id)` by that real UUID. Pairwise surrogate derivation now exists server-side, but the browser and Service Worker do not consume it yet.
- The current Service Worker active-contact filter is present and suppresses notifications when no verified local contact row exists, but its lookup still uses the real UUID. It is an interim filter, not the final surrogate-based design.
- The current Render push endpoint in `backend/server.js` accepts `user_id` and `recipient_subscription_id` from the browser request and forwards them to OneSignal. It does not yet accept/decrypt a server-issued AEAD permission.
- The current Supabase public schema contains `invitations`, `links`, `messages`, `recipient_counters`, and `diagnostic_sessions`. The `invitations` table stores a hash and owner UUID; `links` stores both real UUIDs. Private device-registration/nonce tables and a Vault-backed pairwise HMAC derivation layer now exist. No pairwise mapping table is needed because the derivation is deterministic; directional push-permission storage/RPCs are not yet implemented.
- Current invitation creation still receives a browser-generated 256-bit invitation ID and stores its SHA-256 hash. Render device attestation is implemented and production-confirmed; server-side invitation-ID generation is still pending.
- Local contact deletion removes the contact row and its conversation events. It does not revoke server-side relationships or permanent push permissions. Re-adding the same real UUID overwrites the same IndexedDB contact key, but the final stable-surrogate behavior is not yet implemented.

### Agreed implementation order

1. Add regression tests for package privacy, repeated redemption, contact deletion/re-add, and notification suppression. Keep the current protocol operational while these tests are prepared.
2. Add Supabase server-side device registration/attestation, invitation issuance, pairwise surrogate derivation, and directional push-permission storage/RPCs. Keep real UUIDs and Subscription IDs server-side.
3. Add Render registration/attestation and AEAD permission issuance/decryption. Push requests must no longer accept a browser-selected recipient Subscription ID.
4. Migrate browser contact records and inbox/call routing to viewer-specific surrogate IDs. Update Service Worker notification filtering and all fallback paths in the same coordinated release.
5. Verify two-user invite/redeem, messaging, calls, push, delete/re-add with the same surrogate, and cross-contact non-correlation before removing legacy protocol fields.

### Guardrails

- Do not expose real user UUIDs or OneSignal Subscription IDs to another contact in the final protocol.
- Do not migrate only the Service Worker or only the contact store to surrogate IDs; all producers, consumers, inbox authorization, call routing, and push metadata must agree on the same viewer-specific identifier.
- Do not revoke permanent push permissions on local contact deletion. Local notification suppression is the deletion behavior; the stable surrogate is reused on re-add.
- The currently deployed UUID-based protocol remains the compatibility baseline until the coordinated migration passes end-to-end tests.

### 12.1. Regression-test checkpoint and registration proof

- Added `tests/contact-delete-readd-contract.test.mjs`: asserts the current local-store contract (contact key is the stable identity key; delete removes the local contact and its conversation; delete does not call a server revocation path; saving again uses the same key).
- Extracted the Service Worker active-contact predicate as `vlIsActiveContactRecord()` and added cases proving that a missing/deleted record is ineligible, a valid restored record for the same identity becomes eligible again, and mismatched/partial records remain ineligible.
- Both tests are wired into `.github/workflows/voicelink-syntax.yml`. Full workflow passed on commit `03dbc945c8d226a88c4d749e185c2e1d64a03612` (run 49985632919). These are code-contract/unit tests; a real browser delete/re-add and notification round-trip is still required before declaring the lifecycle E2E-verified.
- The project already uses OneSignal Web SDK v16. The v16 SDK supports `OneSignal.login(externalId)`; after login, Render can verify a claimed Subscription ID through OneSignal's `GET /apps/{app_id}/subscriptions/{subscription_id}/user/identity` endpoint and require the returned `identity.external_id` to equal the authenticated Supabase user's UUID. Render must independently validate the Supabase access token first; a browser-supplied UUID alone is not proof of ownership.
- Reference implementation documentation: [OneSignal Website SDK v16 migration guide](https://github.com/OneSignal/OneSignal-Website-SDK/blob/main/MIGRATION_GUIDE.md) and [OneSignal View User Identity by Subscription](https://www.withone.ai/knowledge/onesignal/conn_mod_def%3A%3AGLK-NcnThVA%3A%3AMwtl25IsSXmi30IYbJEz_A).
- Supabase Vault is enabled on the current project. Use it for the HMAC attestation/surrogate derivation secret; do not place these keys in browser code. The shared AES-GCM permission key must be provisioned separately to trusted Supabase-side code and Render, never to the browser.


## 12.2 OneSignal identity binding — implemented

- The browser already uses OneSignal Web SDK v16 and obtains the current Push Subscription ID, but the prior runtime did not call `OneSignal.login()`.
- Added a small validated identity adapter. It accepts only a UUID-shaped Supabase Auth identity, lowercases it, and calls the SDK's `login(externalId)`. Missing SDK capability or malformed identity fails closed.
- App startup performs this association using the already-created anonymous Supabase Auth UUID before reading push diagnostics. Existing push delivery still targets the same Subscription ID; the legacy push endpoint and invitation package are unchanged.
- Added unit coverage for successful binding, UUID normalization, malformed/missing identities, and missing SDK support.
- Verification: VoiceLink syntax workflow passed on commit `71868e238c2d49f7a695a685198db3b946012d27`; two-independent-users WebRTC E2E passed on `78162ee80d9d9f5b40415ee33b8b2d95307598b4`; GitHub Pages deployment for the latest commit completed successfully.
- This is only the identity-alias prerequisite. It is **not** device attestation or a new push authorization path. Render still has no `DEVICE_ATTESTATION_SECRET`; no registration endpoint, Vault secret, registration RPC, surrogate mapping, or new permission tables have been deployed. The existing protocol remains active until the full migration E2E passes.


## 12.3 Server-side device registration — implemented and live

- Added POST /v1/register-device to the Render backend. It accepts only a OneSignal subscription_id plus a bearer Supabase access token; it does not accept a caller-supplied user_id.
- Render validates the token against Supabase Auth (/auth/v1/user), then calls OneSignal's View User Identity by Subscription endpoint and requires identity.external_id to equal the authenticated Supabase UUID. Only then does it issue a short-lived (5-minute) HMAC-SHA256 attestation with a unique nonce.
- Added backend unit tests for valid ownership, invalid Supabase tokens, a subscription linked to another user, unknown subscriptions, malformed IDs, missing configuration, tampering, expiration, and clock skew.
- Added Supabase migration 20261217144407_device_registration_attestation_v1: private device-registration and nonce tables; RLS enabled and public table access revoked; authenticated RPC verifies HMAC, caller UUID, timestamp, and one-time nonce before registering the subscription. The RPC is not executable by anon; authenticated has execute permission.
- The migration is applied to project lcmccpecmtnqknthtijl and mirrored at supabase/migrations/20261217144407_device_registration_attestation_v1.sql.
- Render deployment dep-dchv9j0uv8cc73833ct0 is live with the additive endpoint. Existing /v1/push remains unchanged.
- Provisioning blocker: Supabase Vault now contains secret voicelink-device-attestation-hmac-v1; the Render service still does not have DEVICE_ATTESTATION_SECRET. Automated transfer of the secret between services was blocked, so the value has deliberately not been exposed in chat or logs. Before endpoint use, copy the Vault secret value into Render service environment variable DEVICE_ATTESTATION_SECRET and redeploy. Until that is done, the endpoint returns 503 registration_not_configured.
- The browser has not yet been switched to call this endpoint or the Supabase RPC. Invitation creation, package contents, push permissions, surrogate IDs, and Service Worker routing remain on the existing protocol. Do not describe the new registration path as end-to-end active until client integration and two-user registration/push tests pass.
- Verification: GitHub workflow 50079017892 passed on commit 4df9272d4489fadfbd11068d37df66cd261b92ab; Pages deploy 50079017918 succeeded. Render deploy is live. Database RPC grants were checked directly.



## 12.4 Browser registration flow — integrated and production-confirmed

- Added a browser ESM client that reads the current anonymous Supabase session, sends only the OneSignal Subscription ID plus its bearer access token to Render, and submits the returned attestation to the authenticated Supabase RPC. The browser never receives the HMAC secret and never supplies a user UUID to the registration endpoint.
- VoiceLink now retries OneSignal.login with the current Supabase UUID immediately before creating an invitation, then requires server verification and Supabase registration before packaging the invitation. Existing devices with notification permission are also registered after OneSignal identity binding during startup; startup registration failure is logged without blocking ordinary app use.
- A newly created invitation is not produced if device ownership verification or the Supabase registration RPC fails. The invitation package format and existing push route are not yet changed.
- Added browser-client tests for request shape, bearer session, anonymous-session checks, malformed subscription IDs, backend owner mismatch, and RPC rejection; CI now runs these tests.
- The live OneSignal alias and production device registration were subsequently confirmed on Firefox/Android. The user also confirmed that push delivery works. Legacy UUID routing remains the compatibility baseline until the coordinated surrogate migration passes E2E.

## 12.5 Registration verification and fixes

- Render CORS now explicitly allows the Authorization header required by the browser bearer-token request. The updated backend deployment is live (deploy dep-dchvhu3ncjis73f6gmug).
- The first direct RPC verification exposed that this PostgreSQL project does not provide jsonb_object_length(jsonb). The function was corrected to require all seven expected keys and reject any extra key via jsonb_object_keys; migration 20261217150201_fix_device_registration_attestation_jsonb_keys is applied and mirrored in the repository.
- A synthetic HMAC attestation was generated inside a rolled-back SQL transaction using the Vault secret and an existing Auth user claim. The authenticated RPC accepted it; the transaction was rolled back and the private registration and nonce tables were confirmed empty afterward.
- The browser integration and cache-busting updates are in the current Pages candidate. CI is being rerun after updating legacy tests that assert the previous bootstrap cache version. Do not yet claim a real browser registration or OneSignal ownership check has passed.


- Follow-up CI: browser module syntax and device-registration client tests passed (run 50083378740). Chromium startup smoke passed (run 50083231714). Two-user invitation, call, bidirectional audio, and hangup E2E passed after the harness added an explicit OneSignal.login stub and a test-only registration endpoint/RPC stub (run 50083773250). This validates that the new browser flow does not regress call transport, but it deliberately does not validate real OneSignal ownership or the production attestation path.
- Latest Pages deployment with the browser integration is live (run 50083773326). Production app URL remains https://aiparticles-jpg.github.io/.


## 12.6 Production registration confirmed — 2026-12-17

- A real Firefox/Android diagnostic confirmed that the current browser session is anonymous, OneSignal identity binding succeeded, and the corresponding device registration exists in `private.device_registrations`.
- The registration row matches the anonymous Supabase Auth user from the diagnostic; a single nonce was consumed. This is production evidence, not the earlier synthetic rolled-back SQL test or CI stub.
- The user confirmed that push delivery works on the device.
- Render now enforces `is_anonymous === true` after validating the Supabase access token. Regression tests cover rejection of a non-anonymous authenticated user before any OneSignal lookup, and acceptance of an anonymous user.
- The remaining migration can now proceed to pairwise surrogate design and server-side data/RPC work. The UUID protocol remains active until the complete two-user invite, messaging, call, push, delete/re-add, and cross-contact non-correlation E2E passes.


## 12.7 Pairwise migration dependency audit — 2026-12-17

Before changing any live contact identifiers, the following coupling was confirmed in the current code and database:

1. **Contact package:** `js/contact-exchange.js` requires and returns the inviter's raw `user_id`; it also accepts `push_subscription_id`. Both must disappear from the new package. The one-time invitation secret remains the E2EE bootstrap secret.
2. **Database inbox:** `public.messages` stores `sender_id` and `recipient_id` as real Auth UUIDs. The current recipient SELECT path exposes row sender identity. A surrogate-only client cannot continue reading these fields as-is. Keep the authenticated recipient's own inbox routing internal to Supabase, and return a recipient-specific sender surrogate as the client-visible sender key.
3. **Message RPC:** `submit_message` currently accepts a raw `p_recipient_id` UUID and checks `public.links`. The new route must accept a viewer-specific contact surrogate and resolve the real recipient internally using the authenticated caller and server-side relationship mapping.
4. **E2EE envelope v1:** `js/supabase-protocol.mjs` derives the AES-GCM key and AAD from the real sender and recipient UUIDs. This is incompatible with removing the peer UUID from local contact records. A coordinated envelope version must replace UUID-based KDF/AAD inputs with pair-scoped opaque context and explicit direction labels, while preserving the existing invitation-derived secret and key-rotation recovery rules. Do not merely hide `sender_id` in SQL without changing decryption.
5. **Realtime:** the private topic `inbox:<own auth UUID>` can remain because it contains only the current user's own identity. The Realtime row payload, durable REST read, quarantine, sequence cursors, acknowledgements, and diagnostics must all use the same recipient-specific sender surrogate.
6. **Call routing and push:** all call-signal producers/consumers, OneSignal metadata, and Service Worker filters currently assume real contact UUIDs. They must switch together to the same recipient-specific surrogate. Render push authorization must use the opaque permanent directional permission and never accept a browser-selected recipient Subscription ID.
7. **Local persistence:** IndexedDB `contacts`, conversation events, history, outbox, inbox quarantine, and sequence metadata currently key by raw peer UUID. The migration needs a versioned atomic local-store upgrade and a verified mapping path; do not rewrite these stores independently.

### Required implementation sequence

- First add a versioned, additive Supabase data model and server-only derivation functions for stable directed surrogates and a pair-scoped opaque conversation context. Keep all current UUID RPCs and tables operational.
- Add new invitation issuance/redemption and message-routing RPCs that return only the caller's surrogate and pair context. The database must derive the recipient from `auth.uid()` plus the supplied surrogate, never from a caller-supplied peer UUID.
- Define envelope v2 with a direction label (inviter-to-redeemer or redeemer-to-inviter) and pair context; add unit tests for cross-direction decrypt, cross-contact isolation, tampering, and key rotation before using it in the app.
- Add server-generated encrypted push permissions and a Render endpoint that decrypts/validates them without a Supabase lookup on push delivery.
- Only then migrate the SharedWorker, inbox processing, call routing, Service Worker, and IndexedDB in one coordinated app release. Keep v1/UUID compatibility until the full two-user E2E suite passes.

**No production contact or message schema has been changed for surrogate IDs yet.** This audit is a dependency map, not a partial protocol migration.


## 12.8 Pairwise surrogate identity foundation deployed — 2026-12-17

- Applied Supabase migration `20261217152355_pairwise_surrogate_identity_v1` and committed the identical SQL file at `supabase/migrations/20261217152355_pairwise_surrogate_identity_v1.sql`.
- Supabase Vault now contains a separately generated 256-bit HMAC key named `voicelink-pairwise-surrogate-hmac-v1`. The secret value is never returned by the migration, SQL verification, RPC, or browser.
- Added private server-only deterministic functions:
  - `private.derive_pairwise_surrogate_v1(viewer, subject)`: HMAC-SHA256 with domain separation, yielding a 256-bit hex surrogate unique to the viewer/contact direction.
  - `private.derive_conversation_context_v1(user_a, user_b)`: HMAC-SHA256 with separate domain separation and canonical UUID ordering, yielding one stable pair-scoped context shared only by the two members of that pair.
- Added authenticated RPC `public.get_pairwise_contacts_v1()`. It requires an anonymous Supabase Auth user and returns only `contact_surrogate` and `conversation_context`; it never returns peer UUIDs. Private derivation functions are not executable by `anon` or `authenticated`.
- Live SQL verification passed: same viewer/contact is deterministic; different viewers get different surrogates for the same subject; different contacts differ; pair context is symmetric for the two members but differs across pairs; both outputs are 256-bit hex; RPC returns the expected number of existing contacts without exposing peer UUIDs; non-anonymous sessions are rejected; privilege boundaries are correct.
- The existing UUID tables, RPCs, client contact store, message envelope, call routing, push endpoint, and Service Worker were not migrated or modified. The deployed application remains on the existing protocol.
- Supabase security advisor still flags the intentional authenticated SECURITY DEFINER API RPC, as it does for the existing invitation/message/registration RPCs. The new RPC has an explicit anonymous-session check, empty search_path, no caller-supplied peer UUID, and returns only derived opaque values. Other advisor findings predate this migration (RLS-without-policy on intentionally inaccessible tables, anonymous-access warnings for existing own-inbox/diagnostics policies, and leaked-password protection setting).
- Next: add server-issued invitation IDs and a redemption RPC that returns the invitee's own surrogate/context plus directional opaque push permissions; then migrate the E2EE envelope and all consumers together. Do not change the current client protocol yet.


## 12.9 Server-issued invitation and pairwise redemption RPCs deployed — 2026-12-17

- Applied Supabase migration `20261217152523_server_issued_invitation_and_pairwise_redemption_v1` and committed the identical SQL file at `supabase/migrations/20261217152523_server_issued_invitation_and_pairwise_redemption_v1.sql`.
- `public.create_invitation_v1()` creates a fresh 256-bit invitation ID inside Postgres, returns the raw value once, and stores only its SHA-256 hash. It requires an anonymous Supabase Auth session and a previously attested device registration.
- `public.redeem_invitation_v1(invitation_id)` requires the same registered-anonymous-device condition, validates the 43-character base64url token, atomically deletes/claims the invitation, creates the bidirectional link, and returns only the redeemer-specific contact surrogate and pair context. It never returns the inviter's Auth UUID or OneSignal Subscription ID.
- Both RPCs are versioned and additive. Legacy `create_invitation` and `submit_message` remain unchanged and continue serving the deployed client.
- Live SQL transaction test passed using two existing registered anonymous users: server-side token format, hash-only persistence, link creation, opaque-only redemption response, one-time redemption rejection, and non-anonymous session rejection. The test transaction was rolled back, leaving no test invitation or link behind.
- Repeatable verification script committed at `supabase/tests/server_issued_invitation_and_pairwise_redemption_v1.sql`. Pairwise primitive regression script: `supabase/tests/pairwise_surrogate_identity_v1.sql`.
- This is a server-side foundation only. The client still creates legacy invitations and uses UUID-based contacts, messages, calls, and push. No app protocol switch has occurred.

### Next coherent block

Implement directional push-permission issuance and storage. The permission must be AEAD-encrypted for Render, bound to the authorized sender, and carry the recipient's Subscription ID only inside ciphertext. Provisioning must keep the shared key exclusively in Supabase/Render trusted environments. After that, define envelope v2 and migrate inbox, SharedWorker, call routing, Service Worker, and IndexedDB together.


The dated subsections 12.10–12.17 below are historical implementation checkpoints. They record what was built and tested at those dates, including the now-superseded server-side permission-storage design. They are not current requirements; section 12.18 is authoritative for the current push-capability storage model.

## 12.10 Historical checkpoint — server-side push-permission storage (2026-12-17; superseded 2026-12-20)

- Applied Supabase migration `20261217152713_directional_push_permission_storage_v1`; identical migration committed at `supabase/migrations/20261217152713_directional_push_permission_storage_v1.sql`.
- Created private `private.push_permissions`, keyed by directed sender/recipient, with permanent opaque ciphertexts. RLS is enabled and direct client table access is revoked.
- Provisioned an independent random 256-bit AES-256-GCM key in Supabase Vault as `voicelink-push-permission-aes256gcm-v1`. The same key was transferred directly from Vault into Render's `PUSH_PERMISSION_AES256GCM_KEY` environment variable without printing it. Render saved the value and the latest backend deploy is live.
- Added service-role-only RPCs to retrieve the key, resolve a viewer-specific surrogate to trusted routing material, and store both directions atomically. Authenticated clients cannot execute these service RPCs or read the private permission table.
- Added browser-facing `public.get_my_push_permissions_v1()`: it requires an anonymous Supabase Auth session and returns only the caller's own contact surrogate plus opaque permission ciphertext.
- Deployed Supabase Edge Function `issue-push-permissions` (ACTIVE, JWT verification enabled). It validates the user context and anonymous claim, resolves both devices server-side, creates two AES-256-GCM permissions with purpose/audience AAD, includes the recipient-specific sender surrogate, and stores both directions. The browser receives only an `ok/stored` result, not the real peer UUID or Subscription ID.
- Added Render `POST /v2/push`. It accepts the caller's user UUID plus encrypted permission and notification metadata, never a recipient Subscription ID. It decrypts locally, checks the allowed sender, and forwards the Subscription ID held inside the authenticated ciphertext to OneSignal. Push metadata uses the recipient-specific sender surrogate. Legacy `/v1/push` remains available for the current client until coordinated migration.
- Added `backend/push-permission.js` and `backend/scripts/test-push-permission.js`; CI verifies AES-256-GCM decrypt, tamper rejection, sender binding, exact payload shape, and rejection of browser-selected recipient Subscription IDs. VoiceLink syntax workflow passed on commit `05d1c154a3f4479974e60b2160fb9dff21cc0ef7`.
- Live transactional SQL verification passed for pair material resolution, both directional rows, each user's own permission readback, and service-only privilege boundaries. The test transaction was rolled back. Repeatable script: `supabase/tests/directional_push_permission_storage_v1.sql`.
- **Not yet production-E2E verified:** the Edge Function has been deployed and the key provisioned, but the browser does not call it yet; no real encrypted permission has yet been issued/stored by the function and exercised through Render `/v2/push`. Do not switch the app to `/v2/push` until that path and the Service Worker surrogate filter are verified.
- No current browser, SharedWorker, E2EE envelope, call-signal, or Service Worker protocol was changed. UUID-based `/v1/push` remains the active compatibility path.

### Next block

Integrate the new issuance flow into the app's invitation/redeem lifecycle without switching message/call routing yet: after redemption, call `issue-push-permissions`, fetch `get_my_push_permissions_v1()`, and persist the caller's opaque token by contact surrogate. Add a two-user browser test that proves both directions are stored and retrievable. Then migrate the push sender to `/v2/push` and the Service Worker notification filter to recipient-specific surrogate IDs as one release. E2EE envelope v2 and inbox/call routing remain a separate coordinated migration.


## 12.11 Pairwise client adapter prepared — 2026-12-17

- Added `js/pairwise-identity-client.mjs` with isolated client methods for server invitation creation, invitation parsing, one-time redemption, Edge Function permission issuance, and loading the caller's own encrypted permission records.
- Invitation package parsing is strict: only `version`, `invitation_id`, and optional `display_name` are accepted. It rejects raw UUID, Subscription ID, or extra fields.
- Redemption returns only `contact_surrogate` and `conversation_context`. Permission loading returns only each contact surrogate and opaque ciphertext.
- Added `tests/pairwise-identity-client.test.mjs` and wired it into the VoiceLink syntax workflow. The complete workflow passed on commit `83ba93a19db5ec5b4a519413b6023ba56aa4f08c` (run 50089368535).
- The existing two-independent-user invitation/call/bidirectional-audio/hangup E2E also passed on the same development sequence (run 50089337338). That E2E still exercises the legacy UUID protocol; it is not evidence of pairwise invitation or permission E2E.
- Render's environment update was followed by a live deploy `dep-dci00ot9fdbs73e49ir0`, so the AES-GCM key is now active in the running service. The deploy is healthy; `/health` returned HTTP 200.
- The adapter is intentionally not imported into the active app yet. The current contact package, IndexedDB identity key, E2EE envelope, message routing, calls, and Service Worker still depend on UUIDs. Switching invitation redemption alone would strand the new surrogate identity from those existing paths.

### Next implementation step

Add a separate, versioned pairwise local persistence store keyed by `contact_surrogate` for the new contact identity, pair context, and opaque push permission. Then build a two-browser test page/flow that exercises server-issued invitation → redemption → Edge Function permission issuance → each side's permission readback → Render `/v2/push` → recipient Service Worker suppression by surrogate. Keep it isolated from active UUID contacts until this full path passes; then plan the atomic migration of E2EE envelope v2, inbox, calls, and IndexedDB.


## 12.12 Pairwise local persistence v7 — 2026-12-17

- Bumped the existing `voicelink-local` IndexedDB database from schema v6 to v7 and added an isolated `pairwise_contacts` object store keyed by the 64-hex `contact_surrogate`. Existing UUID-keyed stores are preserved and not rewritten.
- Added `savePairwiseContact`, `getPairwiseContact`, `listPairwiseContacts`, `savePairwisePushPermission`, and `deletePairwiseContact`. Pairwise records contain only the surrogate, pair context, optional display name, and opaque encrypted push permission. Extra fields such as `peer_id`, `user_id`, or Subscription IDs are rejected.
- Updating a pairwise contact preserves its already-stored permission unless explicitly replaced/cleared. Local deletion removes only the local pairwise row; it does not call a server revocation path. A later re-add can reload the still-permanent directional permission from `get_my_push_permissions_v1()`.
- Updated SharedWorker Inbox's read-only database version guard to v7; updated the local-store and conversation-repository probes and their cache keys/labels. This was necessary because the Worker opening schema v6 after the app upgraded to v7 fails with IndexedDB `VersionError`.
- Added Playwright browser regression `tests/pairwise-local-store-browser.mjs`: seeds a real v6 database, imports the v7 module, verifies upgrade to v7, verifies legacy contact and conversation rows survive, verifies pairwise CRUD and permission preservation, rejects raw peer IDs, and confirms local pairwise deletion does not touch legacy contact data. This dedicated browser test passed in the E2E workflow.
- The first full two-user E2E run after schema v7 exposed the stale SharedWorker v6 guard; that guard is now v7. The next run also exposed a chat-composer race: the draft was not cleared after a successful send if the selected-peer value changed during the async send. Updated the clear condition to clear only when the composer still contains the submitted text, rather than depending on the currently selected peer. This preserves a newer draft typed during the send. The subsequent full two-user E2E passed.
- App/cache updates are deployed to GitHub Pages (workflow run 50091716210). Full legacy two-user E2E passed on schema v7 in run 50091697571: invitation redemption, encrypted message, durable sender-sequence quarantine/recovery, real incoming call, connected PeerConnections, bidirectional audio RTP, and hangup all passed. This confirms the additive DB upgrade did not break the active UUID protocol; it does not yet test pairwise invitation or encrypted push permission issuance.
- No pairwise contact is yet added to the active UUID contact list, and no active message/call/push path has switched to surrogates.


## 12.13 Pairwise Service Worker filter and isolated browser test path — 2026-12-17

- Updated `OneSignalSDKWorker.js` so a 64-hex sender identity is looked up in `pairwise_contacts`, while UUID sender identities continue using the existing `contacts` store and legacy validation.
- Pairwise notification eligibility requires an exact `contact_surrogate` match and a valid 256-bit `conversation_context`. If the local row is deleted or malformed, the notification is suppressed. This preserves local-only deletion semantics without revoking the server-side permanent permission.
- Added pure Service Worker predicate `vlIsActivePairwiseContactRecord` and regression tests for valid surrogate, missing/deleted record, wrong surrogate, and invalid context. CI passed on run 50092844788.
- Added isolated test page `pairwise-v1-test.html` and module `js/pairwise-v1-test.mjs`. It reuses the current anonymous session, verifies/registers the OneSignal device, creates or redeems the new server invitation, calls `issue-push-permissions`, fetches both caller-visible pairwise contacts and opaque permissions, stores them in the isolated v7 local store, and sends a manual test event through Render `/v2/push`. It does not import or mutate the active UUID contact UI.
- The page includes a local-delete action so the recipient can verify suppression, followed by a refresh action that restores the same stable surrogate and permanent permission.
- Legacy two-user WebRTC E2E passed again with schema v7 and the new Service Worker code (run 50092726523). This confirms the additive worker filter did not regress the active UUID protocol. It does not exercise a real pairwise push yet.
- The page and Service Worker update are deployed to GitHub Pages: https://aiparticles-jpg.github.io/pairwise-v1-test.html (Pages run 50093080809). The pairwise live test requires two separately authenticated browser/device sessions and explicit user action; no test push is sent automatically.


## 12.14 CI repair and pairwise live-test readiness — 2026-12-18

- The latest Chromium smoke run before this fix failed only in `tests/app-sharedworker-inbox-failover.mjs`: its app-state readers still opened `voicelink-local` as IndexedDB v6 after the application had upgraded it to v7. The SharedWorker Inbox integration test itself passed.
- Updated both stale IndexedDB opens in that test to version 7. Commit: `e2240d914b4a8d0deaa124926338916fd42a457d`.
- Verification on this commit: VoiceLink syntax workflow passed; Chromium startup smoke passed, including app startup, SharedWorker Inbox ACK/failover, and actual two-tab app failover; GitHub Pages recovery deployment succeeded.
- Confirmed the Supabase Edge Function `issue-push-permissions` is ACTIVE with JWT verification enabled. Current live database has two registered devices, 22 contact links, and zero rows in `private.push_permissions`. This is consistent with the isolated pairwise test flow not yet having been completed by two independent browser sessions; do not claim production pairwise push has passed.
- Reviewed the deployed `/v2/push` path: the browser supplies no recipient Subscription ID; Render decrypts the AEAD permission, enforces the sender binding, and sends the recipient-specific surrogate as OneSignal `data.sender_id`. The Service Worker performs the local pairwise-surrogate contact gate before any notification display, including its error fallback.
- Pairwise test page remains isolated from the production UUID contact/message/call UI: https://aiparticles-jpg.github.io/pairwise-v1-test.html
- **Live push gate passed:** workflow run [50411250325](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50411250325) on commit `0b4b1d0` used two independent persistent Chromium profiles and real OneSignal subscriptions. It created/redeemed the pairwise invitation, verified both directional encrypted permissions, received and ACKed real pushes A → B (`2259f618-8ead-47bf-8a88-93474477214a`) and B → A (`2c9b2227-7f64-4456-9dad-3f849d825ad6`), then tested both directions of local deletion suppression and refresh/re-add. After deletion, each recipient Service Worker persisted the push but displayed no notification; after refresh/re-add, the same stable surrogate and permission worked again and the next push was ACKed (`bafaaaed-608a-417c-bc0b-bbeeb3add375` and `482823ba-3183-44da-92aa-62e540b20cc4`). No test push called `showNotification`; both temporary anonymous Auth users were deleted in cleanup. Keep UUID `/v1/push` and the active app protocol unchanged until the complete messaging/call migration is implemented and verified.
- **Next implementation block after the live gate:** migrate active push senders and click routing to pairwise surrogate IDs as one release; then design and E2E-test E2EE envelope v2, inbox identity, call signaling, SharedWorker routing, and IndexedDB migration before any UUID removal.


## 12.15 Pairwise push test is now reachable from the active VoiceLink UI

- The Profile screen now exposes **“Открыть новые приглашения и push”** in a separate tab, which opens the pairwise invitation/push flow from the real app while leaving the current VoiceLink session running.
- The page is described as the new invitation/push flow, with an explicit boundary: existing UUID contacts, messages, and calls are unchanged; pairwise messaging/calls are not yet migrated.
- Added the Supabase JS CDN bootstrap before the page module. The page imports the existing production Supabase client, anonymous Auth identity, OneSignal device registration, pairwise invitation RPC adapter, IndexedDB pairwise contact store, and real Render `/v2/push` endpoint.
- The existing page flow remains: enable/register device; create invitation containing only version, one-time invitation ID, and optional display name; redeem on the other device; issue both directional encrypted push permissions; refresh server contacts/permissions; send a real test `new_message` push through Render. The Service Worker displays it only if the pairwise surrogate remains in the recipient's local pairwise address book.
- Added the page and its module to the syntax workflow path filters and module syntax checks.
- Commits: `c552161` (Profile entry), `e2c0d81` (Supabase SDK bootstrap and page copy), `b1cd73d` (CI coverage).
- This is a real-app entry point for pairwise invitation and push delivery testing, not the final UUID-to-pairwise migration. Keep the current messaging/call transport and old invitations unchanged until the full pairwise inbox/call migration is implemented and verified.


## 12.16 Silent Service Worker receipt mode for pairwise push verification — 2026-12-18

- Corrected the pairwise push test objective: the required assertion is that the recipient browser's Service Worker receives the push payload, not that the operating system displays a notification.
- Added an expiring receiver-test setting to the Service Worker's existing settings store. The pairwise test page arms a wildcard listener for ten minutes; only test events marked with the exact sender label `Pairwise test` match it.
- On a matching push, the Service Worker first persists the raw payload and receipt time in `voicelink-push-events-v1`, then records `push_test_received`, posts `VL_PUSH_TEST_RECEIVED` to the receiving page, and returns before any `showNotification` call or OneSignal fallback. The setting expires automatically and is consumed on the first matching test push.
- The sender page now reports only that Render accepted/sent the request. The receiving browser independently reports **PUSH ПОЛУЧЕН Service Worker** with event, call_id, and receipt time. A Render HTTP success is not treated as proof of delivery.
- This mode is isolated to the pairwise test page and the exact test sender label; normal production pushes keep their existing contact filtering and notification behavior.
- Commits: `422f526`, `d143868`, `80f40a6`, `60271fe`, `0faaaf6`, `041c07a`.
- Pending verification: syntax, Chromium startup, legacy two-user E2E, and Pages deployment workflows triggered on the latest commit. Actual push arrival still requires two separately registered browser contexts with active OneSignal subscriptions; do not claim receipt until the receiving Service Worker reports the matching call_id.


### Silent push receipt automation — 2026-12-18 follow-up

- Render `/v2/push` now forwards the validated optional `sender_name` field into OneSignal `data` for all event types. The test receiver matches the exact `Pairwise test` marker on `new_message`; ordinary production events do not match this branch.
- The Service Worker acknowledges a test push only after the raw payload has been successfully persisted to `voicelink-push-events-v1`. A storage failure is returned to the page as `VL_PUSH_TEST_RECEIVER_ERROR`; it is not reported as a successful receipt.
- Added `tests/pairwise-push-receipt-e2e.mjs` and workflow `.github/workflows/voicelink-pairwise-push-receipt.yml`. After a successful GitHub Pages recovery deploy, CI creates two isolated Chromium contexts, registers two real OneSignal subscriptions, creates/redeems a pairwise invitation, issues both directional permissions, sends a real Render push in both directions, and requires the recipient Service Worker to acknowledge the matching call_id. Temporary anonymous Auth users are deleted in cleanup.
- Render backend commit `333ce05` is live (deploy `dep-dcirb9ec6qcc73a1i44g`). Syntax CI passed for commit `8e33802`; the expanded syntax workflow now also checks the E2E runner.
- The first automated attempt against commit `333ce05` failed because the Pages deployment completed before the new test-runner file existed in that checkout. Later runs include the runner; the latest pairwise receipt run and Pages deployment are pending. Do not count this as a successful delivery test until the workflow reports both directions passed.

- The first browser run with the runner present exposed an initialization-order bug: the pairwise page waited for `navigator.serviceWorker.ready` before initializing OneSignal, so no worker registration existed yet. Moved `getOneSignalPushDiagnostics()` (which initializes OneSignal and registers its worker) before arming the silent receiver. Syntax CI passed on the cache-busted page commit `0612ea7`; the next Pages deploy includes this fix. Expanded failure diagnostics now capture identity/device state and active worker registrations.

- Further diagnosis: the first OneSignal diagnostics call on page load could leave the test page waiting before a browser-initiated opt-in. Removed that eager SDK initialization; the test now initializes OneSignal only from the explicit **Разрешить push** click, then arms the silent receiver after device registration. The E2E runner now fails fast on setup errors. Because a real push subscription is required, changed the runner to headed Chromium under Xvfb rather than headless mode. Syntax CI passed for the updated module; the headed two-browser run awaits the latest Pages deployment.

- Headed Chromium under Xvfb still reported `Notification.permission === "denied"` despite Playwright's context-level grant, so that run stopped before device registration or any push was sent. The runner now sets the permission both at context creation and through Chromium CDP (`Browser.grantPermissions` + `Browser.setPermission`) and asserts `Notification.permission === "granted"` before proceeding. This is a browser-test setup issue; no push receipt is claimed from these failed runs.

- Push E2E follow-up: persistent, independent Chromium profiles removed the incognito Push API blocker; both anonymous Auth sessions now start successfully. The next failure moved forward to OneSignal SDK initialization (`OneSignal SDK не загрузился за 20 секунд`), before any device registration or push send. Added response-status and Performance Resource Timing capture for OneSignal URLs so the next run identifies whether the CDN request is blocked or returns an HTTP error. No delivery claim yet.


- Pairwise push receipt E2E — **passed 2026-12-18** (workflow run [50406156556](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50406156556), commit `e352ddb3`). Two independent persistent Chromium profiles created separate anonymous Auth users, registered and attested real OneSignal subscriptions, armed the silent Service Worker receiver, exchanged a pairwise invitation, loaded both directional encrypted permissions, and delivered real Render `/v2/push` events in both directions. A → B was persisted and ACKed with call_id `af184e96-8830-4585-91c4-cfc8f5598fdb`; B → A with `09248d05-075f-42e2-acde-c3295b714b9c`. Both acknowledgements came from the recipient Service Worker after IndexedDB persistence; neither test push called `showNotification`. The runner also asserts there are no HTTP responses >=400 or unexpected runtime errors. The earlier false-negative was a generic console 404; capturing exact HTTP response URLs resolved diagnosis, and the next deployed run passed with no failure. CI cleanup removed both temporary anonymous Auth users.
- Scope boundary: this proves actual pairwise push delivery in both directions and silent SW receipt. It does **not** yet complete the remaining local-contact suppression / delete / refresh-re-add stability test, and it does not migrate the active UUID-based messaging/call protocol. Keep the UUID protocol untouched until those remaining gates and the full pairwise inbox/call migration pass.


- Extended local-contact gate E2E progress (2026-12-19): repeated live two-profile runs have confirmed that (1) bidirectional initial push delivery still succeeds, (2) after B locally deletes A, A's push is stored by B's Service Worker but suppressed from notification display, and (3) refreshing B's pairwise contacts restores the same stable surrogate suffix and its directional push permission. In the same runs, a push after re-add was also visibly received by the recipient Service Worker; the runner nevertheless timed out waiting for its own ACK array, while the app status handler had already displayed the matching call_id. The ACK array is now recorded in that same Service Worker message handler, and the runner clears/reads it immediately around each send. The reverse-side delete/suppress/re-add sequence remains to be confirmed in one clean run.
- The intermittent HTTP 429 was traced to Render `/v1/register-device`'s existing per-IP sliding limit of 12 registrations per minute, not OneSignal push delivery. The pairwise test page now caches successful registration for the current anonymous user + Subscription ID and the E2E redeems the invitation URL through the input path without reloading the already registered page, reducing redundant registrations. The server limit was not weakened.
- OneSignal SDK init is intermittent: some runs complete in ~2–3 seconds; others start `OneSignal.init` but do not resolve before the previous 20-second test timeout even though the SDK assets, feature requests, and Service Worker registration are present. Added stage diagnostics and a test-only timeout override (up to 60 seconds); production timeout remains 20 seconds. This longer allowance still needs a clean E2E validation.

- Root cause of the remaining post-re-add E2E false negatives identified: the sender status still contained the previous `call_id`, and the runner's wait predicate accepted that stale “Тестовый push отправлен” status immediately. It then waited for the old ID even though the recipient Service Worker had received and recorded the new ID (the final diagnostic dump showed the matching new ACK in `window.__vlPushAcks`). Both normal and suppression send helpers now capture the previous ID and wait until the sender exposes a different, fresh `call_id` before asserting delivery. This was a test-harness correlation bug, not a pairwise push-delivery failure.


## 12.17 Historical E2E — bidirectional pairwise push + delete/re-add under the former storage model (2026-12-19)

- Workflow: [50411250325](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50411250325), commit `0b4b1d0`; conclusion: **success**.
- Two separate persistent Chromium profiles each created an anonymous Supabase Auth user, registered/attested a real OneSignal subscription, redeemed the invitation, and obtained the correct directional encrypted permission. The browser test runner did not mock OneSignal, Render, or push delivery.
- Initial real push receipt: A → B `2259f618-8ead-47bf-8a88-93474477214a`; B → A `2c9b2227-7f64-4456-9dad-3f849d825ad6`. Both were persisted by the recipient Service Worker and acknowledged with matching call_id; neither displayed a notification.
- Local deletion gate passed both ways: A → B after B deleted A locally (`98e66f52-48ee-4ce9-b880-e52b8cc6a7a3)) and B → A after A deleted B locally (`5299e9a2-cd22-41c9-b5dc-d6f9e9a99b5a)). Each Service Worker persisted the push but suppressed display.
- Refresh/re-add gate passed both ways. B retained surrogate suffix `782c7655`; A retained `84a83b0d`. After re-add, A → B was ACKed with `bafaaaed-608a-417c-bc0b-bbeeb3add375` and B → A with `482823ba-3183-44da-92aa-62e540b20cc4`. No test push invoked `showNotification`.
- CI cleanup removed both temporary anonymous Auth users. The earlier false negatives were in the runner's stale-call_id correlation: it reused a previous sender status before the new request completed. The runner now waits for a fresh call_id, and this complete run passed.
- Scope boundary: the pairwise invitation + push + local delete/re-add gate is complete. The active UUID-based contact/message/call protocol is **not** migrated. The next release must migrate active push senders/click routing and then the E2EE inbox/call signaling/SharedWorker/IndexedDB flows as one verified compatibility transition; do not remove the UUID baseline yet.


## 12.18 Browser-local push capability architecture — 2026-12-20

- The agreed and current design has no `private.push_permissions` table and no server-side permission ciphertext registry. The table, `get_my_push_permissions_v1()`, and `store_pair_push_permissions_v1(...)` were removed from the live Supabase schema.
- `issue-push-permissions` is an issuance operation, not a persistence/readback service: it resolves the registered pair's routing material server-side, encrypts the current caller's directional capability, and returns that opaque ciphertext to that browser only.
- The active browser stores the ciphertext in its own IndexedDB `pairwise_contacts.permission_ciphertext` record and supplies it to Render `/v2/push`. Render decrypts and validates the capability locally; it does not query Supabase during delivery.
- The peer independently obtains its reverse-direction capability through its own authenticated browser session. No browser receives the peer's raw Subscription ID or the service AEAD key.
- The old section 12.10 and 12.17 checkpoints describe the superseded design and historical E2E results. Their evidence must not be represented as proof that the new local-only issuance flow has passed a fresh two-browser E2E.
- Current verification boundary: live schema removal and browser-module syntax checks are confirmed. Fresh live two-browser issuance, IndexedDB persistence, and bidirectional `/v2/push` delivery under the local-only design remain separate verification requirements.


## 12.19 Mandatory Subscription ID lifecycle — invitation-scoped only (2026-12-20)

- Each browser stores its own OneSignal Subscription ID locally. A peer's ID must never be exposed in plaintext to any browser.
- Supabase may temporarily store a peer Subscription ID only as AES-256-GCM ciphertext attached to the specific unredeemed invitation that needs it. The sole purpose is to issue the recipient's opaque push capability during redemption.
- Supabase Edge Functions and Render are both trusted decryptors using the shared service key. No browser has the key or any ability to decrypt a peer's ID/capability.
- Successful invitation redemption must atomically consume and delete the invitation-scoped ciphertext. No permanent device registration, nonce copy, routing directory, backup, or post-redemption copy of the Subscription ID is allowed in Supabase.
- After redemption, the peer ID remains only inside the receiving browser's opaque capability in IndexedDB; Render decrypts that capability at push delivery. Supabase must not retain the peer ID in plaintext or ciphertext.
- Current implementation is non-compliant: `private.device_registrations.subscription_id` and `private.device_registration_nonces.subscription_id` contain plaintext IDs; `register_device_attestation` writes them; `get_push_permission_pair_material_v1` returns plaintext IDs to Edge Function; current invitation creation/redemption does not manage invitation-scoped ciphertext. The post-contact permission refresh path also relies on permanent device registrations.
- Both Edge Functions and Render are authorized decryptors; the earlier proposal to make Render the sole decryptor is rejected.
- Reverse-direction capability delivery to the inviter must be handled through the existing authenticated contact/inbox exchange, without creating a persistent Subscription ID or permission registry. Preserve active pairwise contact and message data during migration.
- No runtime or database changes have been made at this audit checkpoint. Do not call the migration complete until the invitation-scoped lifecycle, cleanup, and fresh bidirectional two-browser push E2E all pass.


## 12.20 Random 64-bit contact aliases and intentional contact reset (2026-12-22)

- The live pair table now stores two independent 8-byte random values per pair, rendered as 16 lowercase hexadecimal characters. They are generated only when the pair row is first created; repeat invitations reuse the existing directional aliases.
- New-pair preview returns no predicted alias. The actual random aliases are created atomically during redemption and returned to the trusted Edge Function, which then builds the directional push permission.
- The pair table no longer stores `created_at`. It retains `invitation_key_hash`, the SHA-256 hash of the original invitation secret; this lets a browser match an issued invitation it still holds to the stable pair row without exposing the secret to Supabase.
- Existing pair rows were intentionally deleted, and IndexedDB schema v11 clears old local pairwise contact/history/outbox/sequence stores. Old local contacts are not migrated; users re-add them with a fresh invitation. Supabase Auth identities are unchanged.
- The first complete E2E after the alias-size cutover found and fixed stale 64-hex validators in the Inbox client, SharedWorker processor/runtime, and `submit-pairwise-message` Edge Function. The updated Edge Function is active; all delivery layers now validate 16-hex aliases.
- Live SQL test, full 307-test repository suite, browser syntax checks, Pages deployment, and two-browser push E2E passed. The E2E covers invitation redemption, reverse bootstrap in the first normal message, bidirectional push delivery, local-delete suppression, and stable alias/permission restoration after refresh.
