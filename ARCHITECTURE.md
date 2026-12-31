# VoiceLink architecture

This document describes the active Pairwise v2 application. Retired UUID-era contact packages, ntfy signaling, and the abandoned Cloudflare Worker transport are not part of the current design.

## Design principles

## Mandatory working rules

- **No migrations, ever.** VoiceLink has no real end users or production user data. For the post-quantum transition, all Supabase databases will be recreated from scratch using the then-current schema, and every browser installation will be reinitialized with a fresh current IndexedDB. There is no historical user data, old cryptographic material, or deployed user state that must be preserved. Do not create or run database migrations, IndexedDB migrations/upgrades, legacy-data conversions, compatibility shims for old stored data, cleanup migrations, or one-time migration scripts. Do not retain migration code or migration paths. Build the final schema and current browser storage directly from scratch. This is a firm project constraint, not a default that can be overridden by arguing a migration is indispensable.
- **Diagnostics location.** The user generates diagnostics inside the VoiceLink app by opening the **«Диагностика»** screen/button. Opening that screen uploads the accumulated diagnostic logs to Supabase automatically. Inspect the resulting rows in the Supabase **`diagnostic_sessions`** table (including all chunks for the same captured diagnostic); do not look for a diagnostic attachment in chat or the file Library, and do not infer its contents from partial snippets.

- **Absolute service boundary:** Render must never make requests to Supabase (including Supabase Auth). Supabase must never make requests to Render. Neither service may use the other as an identity-verification endpoint. This is a hard architectural invariant.
- Render validates push requests locally using the supplied `user_id`, the signed permission, its configured cryptographic keys, and the request fields. It must not obtain or confirm that UUID by forwarding a Supabase access token to Supabase.
- Supabase may verify a Render signature locally using the configured Render public key. This is cryptographic verification inside Supabase, not a request to Render.

- At equal correctness and security, minimize bytes stored or transmitted and minimize the number of network transfers.
- Do not duplicate information or add optional acknowledgements, checks, fallbacks, or defensive layers without a distinct requirement.
- A successful verification step establishes its stated invariant. Do not repeat it later unless a later step receives a new, independently untrusted value.
- Prefer the smallest protocol and implementation that meet the required behavior. Every field, request, state, and check must have a concrete purpose.

## UI validation and error placement

- The plus action is labeled **Ещё контакт** and opens a landing screen titled **Ещё контакт**. The landing screen contains a standalone **Как назвать контакт в вашем списке?** field, followed by the optional **Как вас увидит собеседник?** sender-name section, then **Создать приглашение**, then **Принять приглашение**. The local contact-name field supplies the invitee name stored with the issued invitation. The sender-name section is shown only when the local profile name is empty; when hidden, invitation creation uses the profile name. When shown, its save checkbox appears when a name is entered and is selected automatically when the field changes from empty to non-empty. Creating an invitation uses the entered sender name; if the checkbox remains selected, that name is saved as the profile name after successful invitation creation. Invitation creation is available only from **Ещё контакт**; the Profile screen contains only the local profile display name. The invitation-sharing screen returns to **Ещё контакт**. Push permission is managed separately in **Настройки → Уведомления** and is not part of invitation creation. Selecting **Принять приглашение** opens a separate invitation-entry screen with the same title, containing the invitation URL field and QR scanner. After a new invitation passes local validation and the existing-contact lookup, the invitation-entry screen is replaced by a separate **Добавить контакт** screen for the contact-name form. Back from the name screen returns to invitation entry without discarding the entered invitation; Back from invitation entry returns to **Ещё контакт**. A deep link containing an invitation opens invitation entry directly, bypassing the landing screen. Keep the invitation URL field visible while validating the decoded invitation against local contact state and the server preview; do not reveal the name screen before validation and lookup complete.
- If the invitation resolves to an already saved local contact, open that contact directly; do not briefly show the name-entry stage. The lookup uses the invitation fingerprint and, when needed, the server preview surrogate; it does not depend on the user-entered contact name.
- Invitation syntax, payload, expiry/used-state, and server-preview errors belong to the invitation URL field on **Принять приглашение**. On failure, remain on that screen and display the message immediately below the URL field. Do not place invitation errors on the name form or in the generic QR status area. The server preview rejects an invitation when its authenticated creator tries to accept it (`cannot_redeem_own_invitation`); preview does not consume the invitation. The app routes this result to **Ваше приглашение**, which shows the server-confirmed pending state and offers an explicit confirmation before revocation. Do not weaken the server-side self-redemption prohibition.
- The **Ваше приглашение** screen is shown only when the authenticated server preview confirms that the pasted invitation belongs to the current user. It displays **Ожидает принятия** while the invitation row exists. Revocation requires a second in-app confirmation and calls the existing `redeem-pairwise-invitation` Edge Function with only the SHA-256 invitation hash and `revoke: true`; the Edge Function derives the owner from the verified anonymous Auth session. The service-only SQL RPC `revoke_pairwise_invitation_for_service_v1(text, uuid)` deletes only the row matching both the hash and authenticated owner. It returns false for an already-used, already-revoked, or non-owned invitation. After successful server revocation, the browser also deletes its local issued-invitation record and creator private key. Raw invitation IDs and peer UUIDs are never sent to the server. Redemption and revocation serialize on the same invitation row, so only one can consume it.
- The **Добавить контакт** screen is shown only for a valid invitation that does not resolve to an existing local contact. If the invitation resolves to an existing contact, open that contact directly without showing the name screen. Name conflicts and other name-field validation messages appear immediately below the contact-name field. Errors caused by the add/save operation itself appear immediately below the Add button. QR scanner/camera errors remain beside the QR scanner controls.
- Every validation or operation error is rendered adjacent to the UI element responsible for it. Do not use a generic screen-level error for field validation, and do not silently write an error into a hidden stage.

- The invitation field accepts copied message text, not only a bare URL. It scans the text from left to right for HTTP(S) URL candidates, removes trailing sentence punctuation, and selects the first candidate that decodes as a valid current Pairwise v2 invitation. Later links are ignored. The original field text may remain visible; preview, existing-contact lookup, and redemption use the extracted invitation.
- A non-empty value with no extractable valid invitation link shows the single message “Введённый текст не содержит ссылки-приглашения.” below the invitation field. Whitespace, line breaks, surrounding prose, and unrelated links are not separate validation errors. Once a candidate is extracted, normal local/server validation, expiry/used-state handling, and redemption continue unchanged.

## Diagnostic contact information

- The Diagnostics screen shows the local Pairwise v2 address book only. There is no server contact-list API; do not enumerate contacts through Supabase or expose peer UUIDs.
- Contact search matches the local display name. With an empty search, show the first contact in the existing local address-book order; with a query, show the first matching contact.
- Per-contact sequence diagnostics read the existing IndexedDB state: outgoing/incoming transport `sender_seq` values from `pairwise_transport_sequence`, outgoing/incoming inner message sequences from `pairwise_sequence`, and the device-wide Inbox cursor from `pairwise_meta`. Label the Inbox cursor as device-wide, not per-contact.
- Invitation counts are limited to invitation records and fingerprints available locally on this device. Count locally created invitations by the presence of their locally retained creator key pair; count them as redeemed only when their invitation hash is present in a saved contact's `invitation_hashes`. These are local visibility counts, not a server-wide invitation inventory.

## iOS Home Screen Web App and Push

- The app serves `/manifest.webmanifest` with `id` and `start_url` set to the site root, `scope: /`, and `display: standalone`. The manifest provides the 512px app icon; the HTML head provides the 180px Apple touch icon and iOS web-app metadata.
- iOS/iPadOS Web Push requires version 16.4 or later and the site to be added to the Home Screen and launched from that icon. A normal browser tab on iOS cannot request Web Push permission.
- In an iOS browser tab, **Настройки → Уведомления** explains how to add VoiceLink to the Home Screen and hides the push-enable action. In the installed Home Screen app, the same settings action requests permission through the existing OneSignal SDK; no separate iOS push transport or native APNs credentials are used.
- The OneSignal service worker remains the existing root `/OneSignalSDKWorker.js`; no second service worker is registered.

## Components

### Browser application

The frontend is a static application served from GitHub Pages. It owns presentation, local contact names, local conversation history, invitation handling, cryptography, and WebRTC media.

The active local database is `voicelink-local-pairwise-v2`. Startup does not migrate the retired local database or import old contacts. `getLocalPairwiseContacts()` reads the address book only from browser IndexedDB. There is no Supabase RPC or SQL function that enumerates or returns contact lists. `private.resolve_pairwise_contact_v1` resolves one already-known local surrogate for one server operation; it is not a contact-list API.

### Inbox Worker execution

- The Inbox protocol and all transport state live in one shared runtime module, `sharedworker-inbox-runtime.js`. The SharedWorker and DedicatedWorker entrypoints only attach the browser endpoint to that same runtime; they do not contain separate transport implementations.
- When the browser supports SharedWorker, the app uses `sharedworker-inbox-entry.js`. This preserves one Realtime/Inbox owner shared by multiple tabs.
- When SharedWorker is unavailable, the app uses `dedicatedworker-inbox-runtime.js`. The bootstrap holds the exclusive Web Lock for the lifetime of the active tab, so only one DedicatedWorker can own the local Inbox at a time. This same lock is also enforced when `?worker=dedicated` explicitly selects DedicatedWorker in a browser that supports SharedWorker.
- A second ordinary tab displays the “already open” screen without starting another app runtime. If that tab was opened from an invitation URL containing `#invitation=...`, it places the URL in a temporary same-origin localStorage handoff; the active app tab receives it, opens the Add by Invitation screen, and removes the temporary entry. If the active app is still starting, the invitation is queued until its initialization finishes. The secondary tab remains open and tells the user to return to the active VoiceLink tab.
- For manual browser testing, append `?worker=dedicated` to the app URL to force the DedicatedWorker path even when SharedWorker is supported. Without this exact parameter value, worker selection remains automatic. The parameter affects only worker selection for that page load; it does not change browser settings or local data.
- Both entrypoints use the same Auth handoff, message protocol, Inbox recovery, Outbox, delivery receipts, key handling, and call signaling. DedicatedWorker changes only the worker lifetime and single-tab ownership; it does not introduce another transport or server protocol.
- On a fresh installation, the first normal local-store access creates the current Pairwise v2 IndexedDB schema. The Inbox runtime opens that database read/write but deliberately aborts if it would need to create or upgrade it. There is no import of a retired database, no local-data migration, and no SQL/Edge Function migration in this worker compatibility change.

### Permission creation and durable message preparation

- The `create-permission` Edge Function creates only permissions that the authenticated caller issues to a peer. Its public contract accepts `permission_name` (currently `push_permission`), `contact_surrogate`, and the caller's `signed_encrypted_push_target`. It resolves the peer and recipient-side surrogate through the existing resolver and returns the signed permission ciphertext. It has no recipient-direction selector or service-role/internal mode.
- For a normal outgoing message, the SharedWorker obtains this device's signed encrypted push target and calls `create-permission` during Outbox preparation. The returned signed permission token is inserted into a typed `permissions` item and encrypted with the same active message key.
- The complete v3 payload, including the encrypted permission item when present, is persisted in the existing IndexedDB Outbox record before the immutable `preparing → sending` boundary. An ambiguous send retries that exact payload; a definitive rejection returns the item to preparation and permits a fresh permission item to be prepared.
- Message submission performs no permission creation or signing. It sends the already prepared v3 payload through the existing `submit_pairwise_message_v1` RPC.
- The permission included in an invitation payload was issued by the inviter to the redeemer. Its private handling remains inside `redeem-pairwise-invitation`, which signs it for the authenticated redeemer using the redeemer-side surrogate. It is never passed to `create-permission` and is never created by the redeemer's browser.
- `create-permission` signs only caller-issued permissions. `redeem-pairwise-invitation` separately signs the peer-issued permission it receives. No database tables, columns, SQL functions, RPCs, or migrations are added.

### Database function scope and push-key ownership

- Invitation creation is performed by the service-only SQL RPC `create_pairwise_invitation_with_payload_v1(uuid, text, jsonb)`. The browser creates the raw 256-bit invitation bootstrap key and its SHA-256 hash; the Edge Function passes only the lowercase 64-character hash to SQL. SQL decodes that hash into the 32-byte `token_hash` primary key and stores the payload. SQL does not generate, receive, or return the raw invitation bootstrap key.
- The RPC returns `void`. Its only execution grant is to `service_role`; `anon`, `authenticated`, and `PUBLIC` cannot execute it.
- `get_pairwise_sender_heads_v1()` was removed. The current Inbox recovery contract does not use a separate sender-head query.
- `get_push_permission_key_for_service_v1()` was removed. The Render backend reads `PUSH_PERMISSION_AES256GCM_KEY` from its own environment; it does not fetch the AES key from Vault through SQL.
- The obsolete Vault entry `voicelink-push-permission-aes256gcm-v1` was deleted after confirming that no active code reads it. The AES-256-GCM key remains only in Render's `PUSH_PERMISSION_AES256GCM_KEY` environment. Render does not fetch it from Supabase Vault. Ed25519 signing keys are separate.

### Identity and contact addressing

- Supabase Auth access tokens identify the authenticated user to Supabase; database functions derive the caller with `auth.uid()` wherever possible. The server may use both participants' Supabase Auth UUIDs internally because they are stored in the private pair relationship table. **A client must never receive or be able to query the other participant's Supabase UUID.** Do not put peer UUIDs in browser-visible RPC results, Edge Function responses, message payloads, Realtime records, or push payloads. Client-facing contact addressing uses only the viewer-specific random pairwise surrogate.
- The browser knows its own Supabase UUID; it must never learn another participant's UUID. The own UUID is deliberately supplied as `user_id` in the `/v2/push` request and is required for verification of the signed permission context. Render uses the supplied value as the candidate identity context and verifies the permission against it; it must not obtain the UUID from Supabase or validate a Supabase access token. The browser must never supply a peer UUID.
- An invitation contains a random 256-bit `invitation_id`. The same secret is known to both participants and supplies the initial pairwise key material.
- The server stores only a hash of the invitation bootstrap key and consumes the invitation on successful redemption. The owner can revoke an unused invitation; the service-only revocation RPC matches both the hash and the owner UUID derived by the Edge Function from the verified Auth session.
- A pairwise relationship receives independent directional random 64-bit hexadecimal surrogates. A surrogate is a transport address, not a cryptographic key or user identity.
- Contact names and the address book remain local to each browser.
- Each local contact retains a list of SHA-256 fingerprints (`invitation_hash` values) for all invitations known locally to belong to that pair. A fingerprint is a non-secret local association identifier, not key material; it remains valid when bootstrap and directional encryption keys rotate. The raw invitation bootstrap keys are not retained for this purpose, and no server schema or RPC is added. The fingerprint of the invitation used to establish a contact is stored when that contact is saved. When a later invitation is resolved by the server to an already-existing pair, its fingerprint is appended to that contact's list after the invitation has been successfully redeemed. Reusing any invitation in the list is detected locally before contacting Supabase.

### Supabase UUID confidentiality

- Supabase Auth UUIDs are internal routing/ownership identifiers. Supabase SQL and Edge Functions may use them internally; the browser may know its own UUID but must never learn another participant's UUID. Browser-facing functions and data paths expose only the browser's own local pairwise surrogate for the other participant.
- The browser's own `user_id` is required in the `/v2/push` request. It is the identity context against which Render verifies the Supabase-signed permission. The permission signature binds the allowed-sender UUID as external signed context; Render verifies the signature using the request's `user_id`. This is the agreed proof-of-knowledge check: the request must supply the UUID for which that permission was signed. Do not remove this field or replace it with a Supabase access token.
- The same own-UUID proof-of-knowledge rule applies to `/v2/register`: the browser sends its own Supabase UUID and its own OneSignal Subscription ID in `{ "user_id": "<own Supabase UUID>", "subscription_id": "<own OneSignal Subscription ID>" }`, with no `Authorization` header or Supabase access token. Render validates both UUID formats, encrypts the supplied Subscription ID, and binds the returned encrypted push target's signature to the owner UUID. Render does not call OneSignal to look up a subscription and does not verify the UUID with Supabase. Knowledge of the UUID is the agreed caller proof; the request is transported over HTTPS.

### Pairwise invitation and contact-linking protocol

The invitation flow has two distinct server operations: a non-consuming preview and the actual one-time redemption. Opening or validating a link does not, by itself, create a local contact or consume the invitation.

#### Invitation creation (A)

1. A is the invitation creator. The browser requests a new invitation from the `create-pairwise-invitation` Edge Function. The request does **not** contain `user_id` or `owner_id`.
2. The Edge Function validates the Supabase access token by calling Supabase Auth `getUser()`. Supabase derives the authenticated creator's user ID from that verified token. The client does not choose or submit the creator's ID. The Edge Function passes that server-derived ID to the invitation-creation RPC as `p_owner_id`.
3. The browser generates a random 256-bit `invitation_id`. The internal parsed invitation object carries the current protocol version, this secret, and an optional display name. The URL itself stays minimal: `#invitation=<43-character Base64URL invitation_id>` plus optional `&name=<URL-encoded display name>`; the version is implicit in the current parser. The raw ID is the invitation bootstrap key and remains in the browsers of A and B.
4. Before making the creation request, A's browser computes SHA-256 of the `invitation_id`. It sends the hash, the creator's compact 2048-bit RSA public key, and optional `signed_encrypted_push_target` to `create-pairwise-invitation`; the raw `invitation_id` is never sent to Supabase. The Edge Function passes the hash to the creation RPC, which stores the hash with the owner binding and invitation payload. The invitation link containing the raw ID is assembled locally by A.
5. No pairwise contact or directional contact surrogate is created for A at this point.

**Implementation status (creation):** the browser generates the random 256-bit `invitation_id` with Web Crypto, computes its SHA-256 hash, and sends the 64-character lowercase hexadecimal hash, the compact RSA public key (the 256-byte modulus encoded as 342 Base64URL characters), and optional `signed_encrypted_push_target` to `create-pairwise-invitation`. The Edge Function verifies the Render signature, strips it, and stores the compact `creator_public_key` plus only the unsigned `encrypted_push_target`. The Edge Function derives the creator ID from the verified Auth token and does not accept a client-supplied owner ID. The SQL RPC contract is `create_pairwise_invitation_with_payload_v1(p_owner_id uuid, p_invitation_hash text, p_invitation_payload jsonb)`: it validates the hash, decodes those 32 bytes into `token_hash`, stores the owner binding and payload, and returns no invitation ID. It neither generates nor receives the raw invitation ID. The browser retains the raw ID and assembles the invitation link locally. The RPC is executable only by `service_role`; no browser role can call it directly. Preview and redemption use the same hash-only contract.

#### Preview and name matching (B)

1. B opens, pastes, or scans the invitation. The browser parses and validates the invitation package locally and computes SHA-256 of the raw invitation bootstrap key.
2. Before contacting the server, the browser searches the local contacts for a contact whose list of known `invitation_hash` values contains the calculated hash. If found, this invitation has already been redeemed to establish or identify that local contact; the browser opens the existing contact card immediately. It does not call the server to redeem the invitation again and does not modify the contact.
3. If no local contact matches, the browser calls `inspectPairwiseInvitation()`. The request sends only the invitation hash, never the raw `invitation_id`. This invokes `redeem-pairwise-invitation` with `preview: true`.
4. The Edge Function validates B's Supabase access token with Auth `getUser()`; Supabase derives B's user ID from the verified token. The client does not submit B's user ID. The preview RPC checks the invitation hash, that B is not its owner, and whether a pairwise relationship between A and B already exists. It returns the surrogate addressed to B for that existing pair, or null if no pair exists yet.

**Implementation status (preview):** the browser computes SHA-256 locally and sends only the 64-character lowercase hexadecimal `invitation_hash` with `preview: true`. The Edge Function validates that hash and passes it to the existing preview RPC as `p_invitation_hash`. The SQL function validates the hash and compares its decoded bytes directly with the stored `token_hash`; it never receives or hashes the raw invitation ID. No new database function was introduced; the existing preview SQL function was replaced in place to accept the hash.
5. If preview returns an existing pair's `contact_surrogate`, the browser searches its local contacts by that surrogate. If the contact is found, the browser redeems the newly encountered invitation through the existing standard redemption path described below, appends this invitation's hash to the contact's local list only after successful redemption, and opens the contact card. If the server identifies an existing pair but its local contact record is absent, the browser does not stop at preview: after the user presses **Add**, it redeems this fresh invitation through the same atomic RPC. The RPC returns the existing pair's directional surrogates and the new invitation's creator public key; the browser reconstructs and saves its local contact using this invitation's bootstrap secret, then queues the normal encrypted `PAIRWISE_CONTACT_LINKED` message. This also recovers the case where preview returned `null` but the atomic redemption discovers that another redemption created the pair concurrently.
6. If preview returns `null`, no pair currently exists and B proceeds to the normal name-entry and explicit Add flow described below. Preview itself does not redeem or consume the invitation, create a pair, or save a contact. A preview failure is shown as a failed invitation check and is not treated as an absent invitation.

#### Explicit redemption and local save (B)

1. When preview returns `null`, or preview identifies an existing server pair whose local contact is missing, B chooses a display name and explicitly presses **Add**. The browser calls `resolveRedeemedPairwiseContact()`, which calls `redeemPairwiseInvitation()`. The request sends only SHA-256 of the invitation bootstrap key; the raw `invitation_id` must not be sent to Supabase. This invokes the same Edge Function without `preview: true`.
2. The Edge Function validates B's Supabase access token by calling Auth `getUser()` and requires an anonymous Auth user. It obtains B's user ID from the verified Auth result; the client does not pass that ID. The Edge Function looks up the invitation using the hash and obtains its server-stored owner ID and payload, including the compact `creator_public_key` and already-verified unsigned `encrypted_push_target`. It then calls the existing atomic redemption RPC `redeem_pairwise_invitation_for_service_v2()` with the same `invitation_hash` and the server-derived redeemer ID; it does not verify a Render signature again. The RPC takes the pair advisory lock. If the pair already exists (including a pair created after preview), the RPC reuses that pair's existing row and surrogate values, deletes only the invitation being redeemed, and returns the existing pair data. It must not reject redemption merely because the pair exists or modify the existing pair record. If no pair exists, the same RPC creates the pair and consumes the invitation as usual.

**Implementation status (redemption):** the browser computes SHA-256 locally and sends only the 64-character lowercase hexadecimal `invitation_hash`. The Edge Function rejects a request containing `invitation_id` and obtains B's UUID from verified Auth. The preview, payload lookup, and atomic redemption SQL functions accept `p_invitation_hash` and compare `decode(p_invitation_hash, 'hex')` directly with the stored `token_hash`. Their old `p_invitation_id` signatures were replaced in place; no new SQL function is required. The raw invitation bootstrap key is not sent to Supabase. Pair creation continues to generate two independent random 64-bit directional surrogates.

**Implementation status (existing pair):** the existing `redeem_pairwise_invitation_for_service_v2()` now reuses the locked pair row and its existing directional surrogates when the pair already exists. It deletes only the invitation being redeemed and returns the existing pair data with `pair_created = false`; it does not update the pair row. When no pair exists, the same function creates the pair and consumes the invitation. This is the same standard redemption mechanism in both cases; no new SQL function is added.
4. **How the push permission is created:** after the RPC succeeds, the Edge Function constructs the directional permission using the already-verified unsigned `encrypted_push_target` from the stored invitation payload. It obtains B's UUID from verified Auth and uses `redeemer_surrogate_for_owner`, returned by the atomic redemption RPC, as B's surrogate in A's contact list. It calls the shared permission-signing helper, which signs with Supabase's `PUSH_PERMISSION_SIGNING_PRIVATE_KEY`. The permission is issued by Supabase only when the RPC created a new pair (`pair_created = true`); an existing pair receives no new push permission. The client does not supply or choose the permission contents. The Edge Function returns the signed permission blob and the `creator_public_key` read from the payload returned by the atomic redemption RPC, alongside B's contact surrogate and pair metadata.

   The external signed permission token is `v2.push_permission.BASE64URL(JSON).BASE64URL(ED25519_SIGNATURE)`. `v2` is the token format version and `push_permission` is the permission type. Render must reject unknown permission types before decoding the JSON. Newly issued permissions always use this typed shape. For backward compatibility, Render continues to accept previously issued untyped `v2.BASE64URL(JSON).BASE64URL(SIGNATURE)` tokens that existing clients may still have stored locally; no current component issues that legacy shape, and the SQL Inbox write validation accepts only the new typed format. The JSON payload has exactly these fields:

   ```json
   {
     "v": 2,
     "encrypted_push_target": "<unsigned encrypted push target: v1.<IV>.<CIPHERTEXT>>",
     "sender_surrogate_for_recipient": "<16 lowercase hex characters>"
   }
   ```

   The sender UUID is deliberately not duplicated in the JSON. It is bound to the signature as an external signed context:
   ```text
   voicelink:push-permission:v2:<allowed_sender_user_id>:<exact JSON text>
   ```
   During redemption, the allowed-sender UUID is B's UUID obtained by Supabase from B's authenticated session. For a permission created by `create-permission` during ordinary message preparation, it is the peer's UUID resolved by Supabase for that pair. Render takes the allowed-sender UUID from the required `user_id` field in the `/v2/push` request and verifies the signature over that UUID plus the exact JSON text. It does not check the value against Supabase Auth and does not contact Supabase. Changing the request UUID invalidates the signature. The token type is also cryptographically domain-separated: the Push permission uses the dedicated `voicelink:push-permission:v2:` signing domain; other permission types must use their own dedicated signing domains and validators.

   `sender_surrogate_for_recipient` is the target owner's local contact surrogate for the participant allowed to send that push. During invitation redemption it is the existing `redeemer_surrogate_for_owner` result. During ordinary permission creation it is returned with the peer UUID by `resolve_pairwise_push_permission_target_v1`. Render includes the surrogate in push target data so the target owner can resolve the allowed sender locally.
   - `encrypted_push_target` is only the encrypted Subscription ID. It contains no owner UUID; the Render signature that was verified before this value was stored is not carried into the permission.

   The invitation-creation Edge Function verifies the incoming `signed_encrypted_push_target` against the authenticated owner's UUID, strips the Render signature, and stores the compact creator public key together with the resulting unsigned `encrypted_push_target`. Redemption reuses that already-verified ciphertext and does not repeat the Render-signature check. Render decrypts the ciphertext directly to obtain the Subscription ID. No owner UUID is embedded in the ciphertext or exposed to B. No Render call is made during redemption. The Supabase Ed25519 signature authenticates the permission JSON but does not encrypt it.
5. If the RPC reused an existing pair, the browser resolves the returned surrogate to its existing local contact, appends the redeemed invitation hash to that contact's known-hash list, and opens the contact card. It does not create a duplicate or change the existing contact's keys, name, permissions, or history. If no local contact exists for that returned surrogate, the browser reports missing local contact data and does not create a replacement.
6. If the RPC created a new pair, B saves the new local contact with the invitation hash in its known-hash list. The invitation ID remains the temporary bootstrap key for the initial encrypted exchange, and the creator public key returned by Supabase from the stored invitation payload is stored as the peer RSA key; the invitation URL is not a source of public-key material. Redemption does not generate a second symmetric key or a pending rotation header. Only after the local save succeeds does the browser enqueue the ordinary encrypted Pairwise Inbox message `PAIRWISE_CONTACT_LINKED`. Its required body field is `invitation_id` (`<43-character Base64URL 256-bit secret>`); it may also contain `display_name`, the redeemer's optional public response name from “Как вас увидит собеседник?”. This is distinct from the redeemer's local `display_name` for the creator. The creator validates the optional field and stores it as the new local contact name, preferring it over the creator's `local_contact_name` invitation label. Older link messages containing only `invitation_id` remain valid.
7. If local contact persistence fails, this encrypted linking message is not sent. If the send is temporarily unavailable, it follows the normal Pairwise Outbox/Inbox delivery path.

#### Local display-name allocation

When either participant saves a new contact with an empty display-name field, the browser allocates the next **«Без имени N»** number from the same persistent `generated_contact_name_counter` record in the existing IndexedDB `pairwise_meta` store. This applies both when B redeems A's invitation through the Add Contact screen and when A automatically creates the contact after receiving the authenticated `PAIRWISE_CONTACT_LINKED` message. A's SharedWorker passes the same `generateDisplayNameIfEmpty` option to the same `savePairwiseContact` persistence function; there is no second counter or separate naming algorithm. If the invitation contains A's explicitly entered local contact name, that name is preserved and no automatic number is allocated. This counter is independent of the contact list and is never decremented or reset when a contact is deleted.

Allocation, collision checks, counter advancement, and contact persistence occur in the same IndexedDB read-write transaction covering `pairwise_contacts` and `pairwise_meta`. IndexedDB serializes competing read-write transactions, including saves from different tabs, so two simultaneous creations cannot receive the same number.

For each candidate, the browser checks whether that normalized display name is already used by a local contact. If occupied, it increments the counter and checks the next number; it repeats until it finds a free name, then stores the contact and final counter value atomically. Every attempted number remains consumed, including skipped occupied numbers. A manually assigned name matching «Без имени N» also advances/reserves the counter through N, so automatic allocation cannot later reuse that number. On an installation that has not yet stored the counter, existing contact names are scanned to initialize its baseline.

Deleting a contact removes the contact and its related local records but does not modify `generated_contact_name_counter`. Thus, after deleting «Без имени 1», the next automatically generated name continues from the last allocated number rather than reusing 1. The IndexedDB schema is unchanged; `pairwise_meta` already exists for Pairwise-local metadata.

#### Automatic local contact creation (A)

1. A's SharedWorker receives B's first Inbox row even though B is not yet in A's local contact list. The normal Inbox processor calls its unknown-sender resolver before processing the row as a known contact.
2. The resolver loads A's locally stored issued invitation IDs. For each issued secret, it attempts to decrypt the incoming envelope under both possible canonical-side roles.
3. It accepts a candidate only when the decrypted message type is `PAIRWISE_CONTACT_LINKED`, its body contains exactly one `invitation_id` field, and that value exactly matches one of A's locally issued invitation bootstrap keys. Exactly one matching decrypt candidate is required.
4. A's SharedWorker then creates A's local contact record using the incoming row's sender surrogate, the matched issued invitation bootstrap key, and the matched canonical-side role. It also stores the SHA-256 fingerprint of that invitation in the contact's known-hash list. It does not fetch A's address book from the server.
5. The Inbox processor validates the linking message against A's issued-invitation list, advances the normal incoming sequence, and removes the pending row. The app refreshes its contact list after the worker reports the link.
6. A does not need to click an acceptance button. The contact is created locally when the valid encrypted linking message is received and processed.

#### Important distinctions

- **An invitation for an existing pair is consumed without recreating or modifying the pair.** If the invitation hash is already in a local contact's known-hash list, the browser opens that contact directly; no server redemption call is made because that invitation was already consumed when it established or identified the local contact. If preview discovers an existing pair and its local contact is present, the browser redeems the new invitation, appends its hash locally, and opens the contact. If the local contact is absent, the user can still press Add: the browser redeems the fresh invitation, reconstructs the missing local contact from that invitation's bootstrap secret and creator public key, saves it, and queues the ordinary encrypted `PAIRWISE_CONTACT_LINKED` message. The same reconstruction applies if preview returns null but the atomic redemption discovers that the pair was concurrently created. The existing SQL RPC `redeem_pairwise_invitation_for_service_v2()` reuses the existing pair row and surrogates, deletes only the invitation being redeemed, and leaves the pair record unchanged.
- **Preview is non-consuming.** The preview RPC itself never consumes an invitation. If preview finds an existing pair and its local contact is present, the client then redeems the newly encountered invitation through the existing standard redemption path. If preview returns `null`, redemption occurs only after B explicitly chooses Add.
- **Local persistence precedes notification.** B's contact is saved before B queues `PAIRWISE_CONTACT_LINKED`; a failed local save must not produce the notification.
- **The linking notification is an encrypted Inbox message.** It uses the existing Pairwise message transport and Outbox, not a separate contact-link table or plaintext contact event. It is sent after a new contact is saved, including when a missing local contact is reconstructed from a fresh invitation for an already-existing server pair. When the local contact already exists, redeeming another invitation only appends that invitation's fingerprint locally and does not send another linking message.
- **The invitation owner is identified locally.** A recognizes B by decrypting the first `rotation` item with an issued invitation bootstrap key, unwrapping the new outgoing key with the matching locally retained RSA private key, then authenticating and decrypting the remaining v3 items. The server does not send A a peer contact list.
- **The first fresh key is generated by Outbox preparation.** B keeps the invitation ID as its bootstrap key through redemption. When the first real outgoing message enters `preparing`, `preparePairwiseOutboxEnvelope()` generates the fresh directional key, wraps it to A's invitation public key, encrypts the `rotation` item with the invitation bootstrap key, and encrypts every following item—including the main message—with the new key. This avoids creating a pending key during redemption only to replace it immediately during Outbox preparation.
- **Invitation-bootstrap-key transport rule:** the raw `invitation_id` remains in the invitation package and local browser state because it is the invitation E2EE bootstrap key. Supabase receives only its SHA-256 hash in creation, preview, payload lookup, and redemption requests. The encrypted contact-link message carries the raw invitation ID only inside its client-encrypted body so the invitation owner can match it locally; Supabase sees only ciphertext. The raw bootstrap key must never appear in a Supabase request body, RPC argument, database column, log, or other server-visible plaintext parameter.
- `PAIRWISE_CONTACT_LINKED` is only an encrypted Pairwise Inbox message. There is no separate plaintext contact-link Broadcast or server-side contact-list event.

### Encrypted Inbox

- User messages and call-control events use Pairwise v2 AES-GCM envelopes.
- Supabase stores durable Inbox rows and enforces authenticated routing and recipient-only reads.
- The database Realtime Broadcast contains the complete inserted Inbox record (`message_id`, `inbox_seq`, sender identifiers/sequences, encrypted `payload`, and `created_at`). It is the primary delivery path, not merely a wake-up signal.
- Per-contact directional sequence numbers provide message ordering and duplicate detection. The Inbox row's `inbox_seq` is the recipient-wide transport cursor; physical pair deletion may leave legitimate holes in that sequence.
- The durable Pairwise Inbox table is used only to recover messages after a successful Realtime channel subscription.

### Realtime delivery and Inbox recovery

- **Every successful Realtime `SUBSCRIBED` event triggers one Inbox recovery pass.** This includes the first `SUBSCRIBED` after application startup and every subsequent `SUBSCRIBED` after the Realtime client reconnects.
- The recovery pass reads Inbox rows after the last locally persisted `inbox_seq` cursor. The existing ordered Inbox query and pagination process all available rows and advance that cursor.
- **Process each ordinary Realtime `INSERT` directly from its complete event payload.** Do not query Inbox after an ordinary live event.
- No other event or condition triggers an Inbox read. In particular, do not read Inbox on `CHANNEL_ERROR`, `TIMED_OUT`, `CLOSED`, network loss, `visibilitychange`, `pageshow`, `focus`, `online`, push receipt/click, or a page connecting to the SharedWorker.
- Do not use Broadcast Replay, heartbeat monitoring, timers, retry schedulers, gap-triggered Inbox reads, or other fallback recovery paths. Supabase Realtime manages reconnection; the next `SUBSCRIBED` event is the sole recovery trigger.
- A per-contact `sender_seq` gap is retained by the existing message processor, but it does not independently trigger a database read. The next `SUBSCRIBED` recovery pass reads from the global Inbox cursor.

### Permanent contact deletion and silent sends

- Deletion synchronously blocks new sends for the contact and waits for Inbox work plus any already-running Outbox network attempt to settle. In one IndexedDB transaction, it preserves at most the one ordinary `sending` head whose result is still ambiguous, removes its plaintext body, deletes every `pending`/`preparing` message and every later Outbox record, and appends the typed `delete_contact` operation as the final item in that same per-contact queue. It then immediately erases the local contact, symmetric key, retained invitation bootstrap key, conversation/call history, pending Inbox rows, per-contact sequences, pending call cancellations, and call state. The current own invitation URL is cleared only when it contains that same pair secret. The temporary send lock is released after this transaction commits; the deleted-contact block remains. The deletion operation is the only contact-specific record retained locally after the transaction, apart from the one immutable `sending` envelope retained solely for an exact retry.
- The recipient-wide Inbox counter and cursor are shared across contacts and are not deleted with one pair. Because physically deleting one pair's Inbox rows leaves sequence holes, the client advances over missing global Inbox sequence values while processing the ordered authoritative Inbox query. Per-contact sender sequences still enforce message ordering and gap detection.
- Sending to an unknown or deleted pair returns the ordinary successful submit acknowledgement but stores no message, creates no pair marker, emits no Realtime event or push, and creates no delivery state. There is no deletion tombstone or retained deleted-pair record. The sender therefore sees an ordinary send acknowledgement, while no delivery receipt arrives.

### Durable Inbox immutability
- **Inbox processing failure is fail-stop, except for explicitly valid protocol-level ignore outcomes.** If validation, decryption, permission handling, message handling, or the durable commit fails, leave the original encrypted Inbox row in `pairwise_inbox_pending` unchanged. Do not move or copy it to another store, delete it, skip it, or advance the authenticated per-contact incoming sequence or key state. Stop processing later rows for that contact. A missing or genuinely unprocessable message therefore blocks that contact's subsequent messages; there is no repair path that can safely skip the missing sequence. A structurally valid incoming `call_offer` whose 45-second expiry has passed is not a processing failure: record the reducer outcome `action=ignore`, `reason=offer_expired`, commit its normal authenticated inner sequence, remove only its local pending copy as part of the normal successful Inbox commit, and continue with the next message. Subsequent call signals are processed by the call reducer and applied only when they match the currently active `call_id` and valid call state; unrelated or stale signals are ignored normally.
- No quarantine, dead-letter store, or separate quarantine/error-recovery mechanism is provided or permitted.
- If a transport row cannot be persisted locally because its transport fields are invalid, do not advance the global Inbox cursor past it. Leave the server-side row at the cursor boundary for the next ordinary `SUBSCRIBED` recovery pass. Advance the global cursor only after the row is durably retained in the local pending Inbox, or deliberately ignored because its contact has been deleted.


- A row becomes final when it is inserted into `private.pairwise_inbox_messages`. Its payload and all other fields are read-only after insertion; retries may return the original acknowledgement only when the complete submitted payload matches the stored payload. A retry that changes any part of the payload is an idempotency conflict. Push permission data must be included in the original insert; it cannot be attached to an existing queued row later.
- Realtime Broadcast is emitted only for the row's `INSERT`. There is no Inbox-row update path or update-trigger behavior.

### Multi-tab processing

A SharedWorker coordinates Inbox and Realtime processing across open tabs. Tabs keep independent UI state while receiving conversation and call activity updates from the shared worker. Call ownership is coordinated separately so one contact's call is not duplicated across tabs.

### Pairwise contact deletion

Deletion is silent to the other participant. It does not send a contact-deleted event or create a tombstone. A sender who still has the contact receives the ordinary submit acknowledgement, but no Inbox row or push is created; without an incoming message there is no delivery receipt.

The operation is ordered as follows:

1. The SharedWorker synchronously places a per-contact send barrier. It waits for Inbox work already queued and for the currently active Outbox request, if any, to settle. The active drain checks the barrier after that request and cannot start another ordinary message. The deletion transaction then retains at most one still-ambiguous `sending` message, deletes its plaintext body, removes all `pending` and `preparing` messages and all other later queue records, and appends `delete_contact` as the final record in the same `pairwise_outbox`. A `sending` record already marked with a definitive rejection is discarded: it is known not to have reached the server, and no later ordinary message will be sent for a pair being deleted. If the retained ambiguous message is retried and the server definitively rejects that exact request, the common dispatcher also discards that message and advances to `delete_contact`; an ambiguous result keeps the exact `sending` record at the head. In that same transaction it erases the local contact, secrets, conversation/call history, pending Inbox rows, per-contact sequences, pending call cancellations, and call state. Other tabs are notified after commit; the UI never waits for the server. The temporary send barrier is then released, while the deleted-contact block remains.
2. The operation is a local Outbox record with the same `id` field convention as ordinary Outbox records and a local-only status (`pending`, then `sending`). The server receives neither that ID nor the local status. The operation carries only `operation: "delete_contact"` and `contact_surrogate`; it has no message body, encrypted envelope, `sender_seq`, or push target. It is not an encrypted message and consumes no message sequence. Local contact saving rejects reuse of the same surrogate while this operation exists. New ordinary Outbox enqueueing checks for the queued deletion operation inside the same IndexedDB transaction and rejects the enqueue, closing the race with a tab that began sending just before the deletion barrier.
3. The SharedWorker loads pending deletion operations before starting Inbox recovery, treating their surrogates as deleted so late rows are silently ignored and cannot trigger invitation relinking. The ordinary per-contact Outbox drain processes the queue head in order. When the typed deletion operation reaches the head, that same dispatcher calls the existing `delete_pairwise_contact_v1` RPC, and only while Realtime is exactly `SUBSCRIBED`. There is no separate deletion loop or deletion queue. The existing RPC atomically locks the pair against concurrent message submission, deletes both directions of durable Inbox messages and pair-specific sender counters, removes matching Realtime Broadcast records, then deletes the pair identity row last. No new SQL function, table, migration, or server-side queue is introduced.
4. After a successful RPC acknowledgement, the standard Outbox removal path for a `delete_contact` item performs final cleanup in one IndexedDB transaction: it removes the operation, every remaining Outbox record for that contact, and all remaining contact-specific local records. This is an idempotent final sweep; the earlier deletion transaction must already have removed everything not needed for an in-flight retry. If the RPC outcome is ambiguous, the operation remains `sending` and the same idempotent RPC is retried only after a subsequent `SUBSCRIBED` event. A definitive rejection remains blocked for inspection; it does not recreate the contact or its local data. The in-memory deleted-contact block remains for the lifetime of the SharedWorker.

The recipient Inbox counter is global across a user's contacts and is retained; deleting it would damage unrelated conversations. The global message ID sequence is also retained and its gaps do not identify a pair. Unredeemed invitation bindings are not tied to a recipient yet, so they are not contact records. User Auth identities and the user's other contacts are retained. No persistent deletion tombstone or audit row is created.

### Voice and push

#### Parallel startup and local subscription registration

- At application startup, three independent asynchronous branches begin without waiting for one another: (1) OneSignal SDK initialization and subscription preparation, (2) Supabase Anonymous Auth identity restoration/creation, and (3) a fire-and-forget Render wake request. The wake request is sent on every application startup, regardless of whether push permission or a cached push target already exists; it is deliberately started early to overlap Render's free-instance cold-start delay with the user's normal app-startup and contact-entry time.
- The Render wake request is a plain `GET https://signal-backend-9tai.onrender.com/api/health`. The response is deliberately ignored; startup does not wait for it. This is the known working health route used to wake the Render service.
- OneSignal initialization installs a `PushSubscription` `change` listener immediately. If browser notification permission is already `granted`, OneSignal opt-in starts in the background; it never opens the permission prompt during startup. If permission is `default`, opt-in waits for an explicit user action.
- Supabase Auth runs in parallel and returns this browser's own `user_id`. Once it is available, the browser calls `OneSignal.login(user_id)`. If the subscription was ready before login completed, the browser checks its current state; otherwise it waits for the `change` event. Registration starts only after both the Supabase UUID and a ready OneSignal Subscription ID are available.
- The browser reads only its own OneSignal Subscription ID from the local SDK state. It sends that ID and its own Supabase UUID directly to Render; the ID is never sent to Supabase or another browser.
- Render registration accepts exactly `{ "user_id": "<owner UUID>", "subscription_id": "<this browser's OneSignal Subscription ID>" }`. Render encrypts the supplied Subscription ID and signs the result with the owner UUID as external context. The registration route does not call OneSignal's user lookup API or use `ONESIGNAL_REST_API_KEY`; that key remains necessary only for the separate `/v2/push` delivery route. Render does not call Supabase.
- The signed target is cached locally under `user_id` plus a SHA-256 fingerprint of `subscription_id`; the plaintext Subscription ID is not persisted in VoiceLink's database. The current architecture assumes that the OneSignal Subscription ID remains stable for the lifetime of the active browser push subscription. We do not implement planned rotation, periodic refresh, or polling for a replacement ID. The `PushSubscription` change listener reports ready IDs from the SDK; it is not a planned rotation or refresh mechanism. The normal operating assumption is that the ID stays stable. An intentional rotation policy would require a separately agreed lifecycle change. Registration is deduplicated for the exact `(user_id, subscription_id)` pair and never blocks Inbox startup, contact loading, ordinary messages, calls, invitation creation, or contact linking. If no target is available yet, those operations continue without push bootstrap.
- App startup never opens the browser notification permission prompt. If permission is `denied`, the user must change the site permission in browser settings.
- When permission is `default`, the explicit user actions **Ещё контакт**, **Создать приглашение**, and successful **Принять приглашение** each request browser notification permission. Invitation acceptance does this whether it creates a new pair or reuses an existing pair. If permission is `denied`, the browser cannot show the prompt again; the user must allow notifications in the site settings.

#### Initial transfer: invitation creator A to redeemer B

- When A creates an invitation, the browser includes A's already-cached `signed_encrypted_push_target` if one is available. The create-invitation Edge Function verifies the Render signature against A's authenticated Supabase UUID, removes that signature, and stores the compact creator public key together with the unsigned `encrypted_push_target` (when available) in the invitation payload. If A has no target yet, the invitation is created without one; invitation creation does not wait for push registration.
- When B redeems the invitation, `redeem-pairwise-invitation` privately reads the unsigned `encrypted_push_target` already stored in the invitation. If it exists, the function itself signs the directional permission using A's target, B's sender surrogate as A knows B, and B's UUID from verified Auth. The permission is returned to B and saved in B's local contact record for A. This is the permission A issued to B; it is not created by B's browser and is not sent to `create-permission`.
- This permission allows B to send Push to A. It does not give B A's plaintext Subscription ID: the target remains opaque, and only Render decrypts it during push delivery.
- If the invitation had no target, redemption succeeds normally and returns no push permission. A can provide the missing target later through the ordinary outbound-message mechanism described below.

#### Symmetric deferred transfer: either participant to the other

- Each participant can register their own encrypted push target at any time after the contact exists. This includes a participant who initially denied browser notifications and later grants permission, or whose OneSignal Subscription ID becomes available only after contact creation.
- Push-target lookup is part of Outbox preparation after the head item enters `preparing`. The SharedWorker asks an available page to read the locally cached `signed_encrypted_push_target` only when browser permission is `granted`. The target is supplied to `create-permission`; it is not sent to the message-submission RPC.
- The SharedWorker calls `create-permission` with `permission_name: "push_permission"`, the contact's local surrogate, and its own `signed_encrypted_push_target`. The Edge Function verifies the Render signature against the authenticated caller's UUID, strips it to obtain `encrypted_push_target`, and resolves the peer UUID plus the peer's local surrogate for the caller through `resolve_pairwise_push_permission_target_v1`. It signs the permission with the peer as the allowed sender in the external signed context and returns the signed permission token.
- The sender places that token in the encrypted `permissions` payload item. The recipient decrypts the item with the same key as the main message and saves the permission in that contact's local record. It allows the recipient to send Push to the participant who sent the message and supplied the target.
- Permissions are no longer transport metadata. The Inbox transport contains only the versioned `items` array; the permission token is inside the encrypted `permissions` item. The same strict v3 validator and decryptor are used by known-contact Inbox processing. Unknown-sender invitation resolution remains a separate invitation-bootstrap flow.
- Therefore the mechanism is symmetric: A can transfer A's target to B in an outgoing message, and B can transfer B's target to A in an outgoing message. The invitation is only the initial A-to-B opportunity; it is not required for later target transfer.
- If a participant has no target when they send a message, the message is submitted normally without push bootstrap. When the target becomes available later, the next outgoing message to that contact can carry it. No polling, timer, separate registration message, or contact-wide database lookup is used for this deferred transfer.
- The per-contact `push_bootstrap_sent_at` marker is written locally only after the message carrying the target has been successfully submitted. It prevents repeated bootstrap transfers for that contact. If the target was unavailable, or submission failed before acknowledgement, the marker is not written and a later outgoing message can try again.
- This marker tracks whether the target was transferred for that contact; it is not a global marker for the user's device. Each contact has its own first successful transfer.

#### Durable Outbox and sequential submission

- The existing local `pairwise_outbox` stores typed outbound work. Message records and `delete_contact` operations are distinct record kinds but share one per-contact ordered queue and one SharedWorker drain lock. Contact deletion is never encoded as an encrypted message and never consumes a message sequence.
- **Message lifecycle:** a newly enqueued message starts as `pending` and stores its original, unencrypted `body`, along with its reserved message and transport sequences. Only the oldest record for a contact may leave `pending`. When processing begins, it atomically enters `preparing`; the original `body` remains present while the typed v3 items are assembled and encrypted. The current signed push target is requested and passed to `create-permission`; its returned token becomes part of the encrypted `permissions` item. Only after the complete v3 payload is persisted does one atomic transition change the record from `preparing` to `sending`. The original `body` remains present throughout normal `preparing` and `sending` processing and is removed when the acknowledged Outbox record is deleted. Contact deletion is the explicit exception: it removes plaintext from the one retained ambiguous `sending` record while preserving that immutable prepared payload for exact retry.
- Preparation is a reusable operation for both first send and every deterministic retry. If a submit result definitively establishes that the message was not accepted, the same queue head atomically returns from `sending` to `preparing` while the per-contact drain lock is still held. That transition discards the old encrypted envelope, key metadata, prepared permission ciphertext, and send timestamp, but retains the original `body`, message sequence, and `sender_seq`. The next `SUBSCRIBED` pass runs the same preparation operation again using the latest contact key and current local signed push target. No other tab or worker may send the record during the reset/re-preparation transition. If preparation itself fails before the send boundary, the record remains `preparing` and is retried on a later `SUBSCRIBED` pass.
- Once a record is `sending`, its prepared v3 payload, `sender_seq`, and ordered encrypted items are immutable. An ambiguous outcome leaves it in `sending`; after the next `SUBSCRIBED`, retry the exact same prepared request. Never re-prepare an ambiguous `sending` record. After successful acknowledgement, delete the record; absence means complete, so no `sent` state is needed.
- The obsolete `legacy_requires_reencrypt` status is removed. A message record without its required `sender_seq` is treated as malformed and blocked; it is not routed through a legacy repair path.
- Outgoing messages are persisted locally and enqueueing never waits for a server request.
- The SharedWorker submits Outbox records and deletion operations only while Realtime is exactly `SUBSCRIBED`. A single SharedWorker drain lock serializes each contact across tabs, while different contacts can drain concurrently. A new enqueue starts processing immediately if already subscribed; otherwise it waits for the next `SUBSCRIBED` event. The same per-contact queue processor is used for new messages, reconnect recovery, and the final `delete_contact` operation.
- Each contact has one strictly ordered queue. Only its oldest record may be processed; later records remain `pending`. The head first changes from `pending` to `preparing`, is encrypted and receives its optional prepared permission ciphertext, and only then changes atomically to `sending` immediately before the request. A successful server acknowledgement deletes that local record, after which the next record may be processed. Text-message and incoming-call Push notifications are emitted only after the corresponding Outbox record receives that successful acknowledgement; enqueueing alone never sends a Push.
- For a text message, the push event UUID is the message's existing client-generated `body.message_id`, preserved on the durable Outbox record and returned as `push_call_id`. It is not the numeric Supabase Inbox `message_id`. The SharedWorker forwards this stable UUID to the page as `pushCallId`; retries of the same acknowledged Outbox item therefore reuse the same Render `call_id` idempotency key. For call events, the existing UUID `call_id` remains the push identifier.
- An ambiguous network outcome leaves the head in `sending`. Only that record is retried, with the identical v3 payload and `sender_seq`. Processing pauses until Realtime emits `SUBSCRIBED` again.
- A definitive submit rejection classified as not accepted resets the head to `preparing`; the old prepared data is discarded and the same message is rebuilt only on a later `SUBSCRIBED` pass. Later queue records remain blocked behind that head. A malformed record or an impossible local state may still be marked blocked for inspection. Different contacts may drain independently.
- The `signed_encrypted_push_target` is consumed during preparation by `create-permission`; it is not copied into the payload. The resulting permission token is encrypted inside the `permissions` item before the atomic `preparing → sending` transition and remains immutable across ambiguous retries. If no signed target is available during preparation, that message carries no new permission; a later message may carry one.

#### Encrypted target and signed permission formats

- **`signed_encrypted_push_target`** is the complete Render-issued token: `v2.<IV>.<CIPHERTEXT>.<RENDER_SIGNATURE>`. The ciphertext is AES-256-GCM encryption of the raw UTF-8 OneSignal Subscription ID, with AAD `voicelink:encrypted-push-target:v2`. The Render Ed25519 signature binds the IV and ciphertext to the registering owner's UUID as external signed context: `voicelink:encrypted-push-target:v2:<owner_user_id>:<IV>.<CIPHERTEXT>`.
- **`encrypted_push_target`** is only the encrypted Subscription ID, with no Render signature: `v1.<IV>.<CIPHERTEXT>`. This compact value is stored in invitation payloads and embedded in permissions. The Subscription ID is never sent to Supabase or exposed to the other browser.
- Supabase verifies `signed_encrypted_push_target` with the configured Render public key when it first accepts the value. The deployed environment variable currently retains the historical name `PUSH_CREDENTIAL_VERIFY_PUBLIC_KEY`; it verifies only the Render signature on `signed_encrypted_push_target` and does not represent a separate push-credential object. Supabase strips the signature and retains only `encrypted_push_target`. Invitation creation and `create-permission` perform this verification; redemption reuses the already-verified unsigned invitation value.
- **One permission wire contract, two directional issuance paths:** invitation redemption and `create-permission` both use the shared signing helper and exact same permission structure. They remain separate operations because they issue permissions in opposite directions. The shared JSON payload is defined once:
  ```json
  {
    "v": 2,
    "encrypted_push_target": "<v1.<IV>.<CIPHERTEXT>, without Render signature>",
    "sender_surrogate_for_recipient": "<16 lowercase hex characters>"
  }
  ```
  The permission wire format is `v2.<BASE64URL_JSON>.<ED25519_SIGNATURE>`. The allowed sender's UUID is external signed context, not a JSON field: `voicelink:push-permission:v2:<allowed_sender_user_id>:<exact JSON text>`. For invitation redemption, the unsigned target comes from the invitation payload and the allowed sender is the redeemer. For `create-permission`, it comes from the caller's just-verified signed request and the allowed sender is the peer resolved by Supabase. The directional surrogate identifies the target owner as that owner appears in the allowed sender's local contact list.
- `sender_surrogate_for_recipient` is the target owner's local surrogate for the participant allowed to send that push. On invitation redemption it comes directly from `redeemer_surrogate_for_owner` in the redemption RPC result. For ordinary permission creation, `resolve_pairwise_push_permission_target_v1` returns both the peer `recipient_id` and `sender_surrogate_for_recipient` from the pair table. No separate `resolve_pairwise_push_sender_surrogate_v1` function is needed. Peer UUIDs are resolved server-side and are not supplied by the browser as peer identity. No plaintext user UUID is included in the permission JSON.
- Render requires `user_id` in the `/v2/push` request. It uses that value as the external signed context when verifying the Supabase permission signature with `PUSH_PERMISSION_SIGNING_PUBLIC_KEY`. It does not authenticate by calling Supabase, does not receive or forward a Supabase access token, and does not compare the UUID with Supabase Auth. After the signature and request fields validate, Render decrypts the unsigned `encrypted_push_target` and sends the push through OneSignal. The Render signature is not present inside the permission and is not checked again.
- `/v2/register` accepts exactly `{ "user_id": "<owner UUID>", "subscription_id": "<this browser's OneSignal Subscription ID>" }`. It encrypts the supplied Subscription ID and returns `signed_encrypted_push_target` signed with the owner UUID as external context. It does not query OneSignal, does not need `ONESIGNAL_REST_API_KEY`, and does not accept or require a Supabase access token. `/v2/push` likewise accepts no Supabase `Authorization` header; its required `user_id` remains the proof-of-knowledge value used to verify the signed permission.
- The browser calls Render only for signed-target registration and actual push delivery. Supabase Edge Functions do not call Render. Render does not call Supabase. Supabase may verify Render signatures locally using its configured public key; no network request to Render is involved. `create-permission` is the public Edge Function used by ordinary message preparation to issue the caller's own permission to a peer. The message submission path sends the already-prepared payload to the existing `submit_pairwise_message_v1` RPC and does not create or sign permissions.
- The existing `submit_pairwise_message_v1` RPC validates the v3 container, canonical item order, per-item version, and encrypted item framing. The permission token itself remains the typed external token `v2.push_permission.BASE64URL(JSON).BASE64URL(ED25519_SIGNATURE)`, but it is carried only inside the encrypted `permissions` item. No push-specific table or new database function is required.
- The browser never reads or chooses a recipient's Subscription ID. It supplies only its own signed target to `create-permission` when preparing a permission for a peer; the recipient target is obtained only by Render from the Supabase-signed permission.

## UI responsiveness and Render backend availability

- A user click must not freeze or delay the interface while the browser tries to establish or wake a connection to Render.
- UI state changes and local actions must not synchronously wait for Render availability. A Render request may run asynchronously when the specific operation actually needs it; its connection delay, timeout, or failure must not block unrelated controls or the rest of the application.
- Do not put a shared "connect to Render first" wait in a common button handler, UI event dispatcher, or application startup path.
- Before changing this behavior, trace every Render request and its callers. Identify which user actions genuinely require a Render response and which only became coupled to Render accidentally. Preserve the required operation semantics, but remove unnecessary waits from unrelated actions.
- The encrypted-push-target registration request is only needed to prepare push bootstrap data. It is never awaited by message/call submission or by invitation/contact operations; those operations use a cached encrypted push target or proceed without it.
- **Implementation status: fixed in the push registration call paths and covered by regression tests.** Browser-level latency verification remains pending.

## Automated verification

- **Mandatory regression protocol:** reproduce the reported defect before changing production code. First add a regression test that exercises the real affected data path and run it against the unfixed code; it must fail for the reported behavior (red). Only then implement the fix and rerun that same test; it must pass (green). Keep the test permanently in the suite. A source-text assertion or a test that merely checks implementation details is not sufficient evidence of reproduction.
- If a reliable automated test cannot exercise the affected behavior, perform a manual end-to-end test in two independent browsers using the deployed VoiceLink application. Capture the starting and ending diagnostics and verify the user-visible result. Do not claim a manual test unless the interaction was actually performed.
- `tests/` contains the active Pairwise v2 unit, integration-contract, browser-startup, and UI regression tests, including the contract that only `SUBSCRIBED` triggers Inbox recovery.
- `.github/workflows/voicelink-syntax.yml` checks JavaScript syntax and runs the Node test suite.
- `.github/workflows/pairwise-contact-import-tests.yml` runs the full Node suite and browser contact-import scenarios.
- `.github/workflows/voicelink-two-user-e2e.yml` exercises two-user invitation, messaging, and call flows; the 2026-12-23 run also passed the full bidirectional audio and hangup scenario after the Realtime contact-processing assertion was corrected.
- VoiceLink has no runtime database migration runner, automatic schema upgrade, legacy-record conversion, or versioned IndexedDB upgrade path. `local-store.js` opens the current database at its original version 1; its `onupgradeneeded` handler creates the initial Pairwise v2 object stores only when that database is first created. It does not transform, upgrade, or clean up an existing database. All application modules use the same version 1; normal startup never performs a local IndexedDB migration. `bootstrap.js` does not clear browser storage, delete legacy databases, or run a one-time cleanup. Application startup assumes that local IndexedDB and Supabase already have the current expected shape; startup must not alter an existing schema. Supabase schema changes are performed separately from the application. `supabase/schema.sql` is the canonical complete definition of VoiceLink-owned database objects, and `supabase/verify-schema.sql` verifies the resulting structure. The existing Supabase project and its managed services are retained; a controlled rebuild may remove and recreate only the inventoried VoiceLink-owned database objects. Local IndexedDB schema changes, when required, must likewise be handled outside normal application startup rather than by a runtime migration path.


## Supabase schema rebuild and parity protocol

- The Supabase project is never recreated for a VoiceLink schema rebuild. Supabase-managed schemas and configuration remain untouched: Auth and its users/settings, Realtime, Storage, Vault, Extensions, project/API keys, JWT secrets, and service configuration are outside the rebuild boundary. The Supabase migration-history ledger is not a substitute for the canonical schema and is not manually edited; Supabase tooling may append an execution record when applying the one-time rebuild.
- Before deleting any VoiceLink database object, inventory the live objects and capture their definitions. This includes tables and columns, constraints, indexes, sequences, RLS state and policies, grants, SQL functions and triggers. Preserve a copy of the deployed Edge Function sources as well.
- Compare every live VoiceLink object with the canonical recreation source (`supabase/schema.sql` for database objects and `supabase/functions/` for Edge Functions). A live object may be deleted only after its replacement is present and semantically equivalent. Differences caused only by PostgreSQL's deparser formatting or type aliases are not semantic differences; behavioral or structural differences must be shown to the user and resolved before deletion.
- Work object by object. If an object is absent from the recreation source, or its live definition differs in behavior, stop and discuss the exact difference. Do not silently choose one implementation, invent a replacement, or delete the only working copy.
- Once the complete inventory has passed parity review, remove only the agreed VoiceLink-owned database objects and data, then apply `supabase/schema.sql` as one clean schema installation and run `supabase/verify-schema.sql`. Verify the resulting object inventory, grants, RLS policies, triggers, and application-level behavior before considering the rebuild complete.
- Do not add a sequence of incremental migration files to perform this rebuild. Keep the canonical creation and verification scripts authoritative. Do not introduce new database functions without explicit user agreement.
- Preserve or clear application data only according to the explicit rebuild decision. In particular, diagnostic snapshots are not silently discarded as a side effect of rebuilding the schema.
- **Rebuild completed (2026-12-25):** the live schema was compared with the canonical SQL and deployed Edge Function sources before deletion. All 10 SQL function bodies and all 3 deployed Edge Function entrypoints plus their shared helper matched their recreation sources; textual differences in three SQL function renderings were PostgreSQL formatting/type-alias normalization only. The six VoiceLink tables, ten SQL functions, two RLS policies, and Inbox Broadcast trigger were recreated from `supabase/schema.sql`. The 38 diagnostic snapshots and all 21 Auth users were preserved; pairwise contacts, Inbox rows/counters, and pending invitations were cleared. `supabase/verify-schema.sql`, `pairwise_invitation_v2.sql`, and `pairwise_contact_deletion_v2.sql` passed after rebuild.

## Application versioning and browser cache

- Every GitHub Pages deployment from `main` generates an application version and a release cache key from the application commit. The deploy workflow rewrites the cache key on the HTML bootstrap URL and on every local JavaScript module URL (`.js`/`.mjs`) under `js/`, including static/dynamic imports and SharedWorker/DedicatedWorker entrypoints. All local modules in one published release therefore use the same new key; external CDN URLs are not rewritten.
- `version.json` is published with the application version and commit key. On **every page load/reload**, the app fetches it immediately with cache bypass, regardless of when the previous check occurred. This ensures that actively reloading the page always checks for the currently published release.
- While a page remains open, returning to it (visibility change or focus) checks `version.json` at most once per 24 hours. There is no periodic five-minute timer. The last check time is shared through localStorage between tabs.
- If a newer release is found, the page reloads automatically when no call is active. During an active call, reload is deferred; the pending update is applied when the call has ended and the page is activated again.
- This release/version mechanism does not clear or migrate IndexedDB, localStorage, contacts, messages, or other application data. Cache-busting changes only the URLs used to fetch published application code.

## Deployment

- GitHub Pages publishes the static frontend from `main`.
- The Render service runs from `backend/`.
- Supabase Edge Functions and the canonical current-schema/verification SQL are maintained under `supabase/`; schema changes are applied separately to the existing project before dependent application code is deployed.


## Incoming call restoration and cancellation notifications

- The SharedWorker persists the latest pairwise call state in the existing local IndexedDB pairwise_meta store before broadcasting a call event. The page does not treat a broadcast as the only copy of an incoming ring.
- If a page receives a ring event while hidden, its UI handler does not open the call screen or start ringing in the background. When the page becomes visible again (including pageshow and focus), and after the SharedWorker connects, it requests the current call state from the SharedWorker for each local contact.
- The page restores only a state whose direction is incoming, status is incoming_ringing, call ID is valid, and expires_at is still in the future. A cancellation already processed by the SharedWorker changes the persisted state to ended, so it cannot be restored. Expired calls are likewise ignored. The existing per-contact tab lock still decides which visible tab may own the incoming call.
- call_cancel remains an encrypted pairwise Inbox control message and remains authoritative for changing the recipient's call state. The accompanying call_cancelled Push is queued only after the call_cancel Outbox item is acknowledged by Inbox, and is serialized behind the earlier incoming_call Push for that contact. It is retained only as a silent Service Worker control event: it closes the already displayed incoming_call notification for the same sender and call_id. It never creates a second visible “call cancelled” notification. If the notification has already been dismissed or is absent, the control event does nothing.
- The call reducer checks the persisted state expiry against the current processing time before every incoming signal. An expired outgoing or incoming ring is persisted as expired and cannot block a new call; late signals for it are ignored. The page finalizes local timeout, dismissal, rejection, and hangup through the SharedWorker using the exact call_id, so an older timer cannot terminate a newer call. The SharedWorker serializes this finalization with its other queued state work.
- A call_answer extends the persisted call-state expiry from the 45-second offer deadline to the answer message’s 24-hour session deadline on both sides. Thus an established call is not incorrectly expired when the initial ringing deadline passes.
- These changes use the existing IndexedDB state, SharedWorker, Inbox, and Push path. They add no Supabase tables, migrations, RPCs, or Edge Functions.


### Pairwise call busy rejection

- A valid incoming `call_offer` that cannot be accepted because another call is active is rejected with an encrypted Pairwise v2 `call_reject` control message. The rejection uses the incoming offer's exact `call_id`, a fresh control-message expiry, and the reason `busy`. It is durably queued through the existing per-contact Outbox; it does not alter or terminate the active call state.
- This applies when the local side is already ringing for another incoming call, is connecting, or is in an established call. It also applies to crossed outgoing offers when canonical side A keeps its own outgoing call: A explicitly rejects the competing incoming offer as busy.
- In the crossed-offer case, canonical side B yields to A's offer and rings it. The deterministic canonical-side arbitration remains unchanged; the busy rejection is for the competing offer's own call ID and must never reject or end the winning call.
- The caller accepts `call_reject` only when its `call_id` matches its current outgoing-ringing call. A matching rejection with reason `busy` changes the existing call-screen status line (the same line that shows «Вызываем…», «Соединяемся…» and «На связи») to **«Занято»**, then plays the busy cadence in that same call screen. After the final tone and pause, the normal call teardown runs and closes the call screen. A stale, duplicate, or mismatched rejection is ignored and cannot affect another call.
- The busy rejection is an ordinary encrypted Inbox message and uses the existing Outbox/Inbox sequencing and retry rules. No separate transport, push type, database object, schema change, or migration is introduced.


- Before accepting an incoming `call_offer`, the SharedWorker checks the persisted call state for every local contact, including the sender. If a different contact already has a non-expired active call, the new offer is rejected with the existing encrypted `call_reject(busy)` message addressed to that sender. The active call state is left unchanged. The check and offer handling are serialized in the SharedWorker so two incoming offers cannot both pass a concurrent per-contact check. If the active state belongs to the same sender, the existing per-contact reducer handles it (including duplicate and crossed-offer arbitration).
- Busy feedback reuses only the existing call-screen status line; it does not create a toast, banner, notification, or another UI mechanism. The existing status line reads «Занято» while five 425 Hz busy pulses play (0.48 seconds tone, 0.52 seconds silence). After the fifth pulse's final pause, the ordinary call teardown closes the call screen. If audio playback cannot start, the call is torn down immediately.

### SharedWorker call-state response contract

- GET_PAIRWISE_CALL_STATE replies with a result envelope containing both contactSurrogate and state. The page must validate and restore result.state, not the envelope itself. The app's activation reconciliation explicitly unwraps this field before checking direction, status, call_id, and expires_at.

## Pairwise v2 directional key rotation

### Target protocol

Pairwise v2 uses independent directional cryptographic state. Each participant owns one active symmetric key for messages it sends and separately maintains the peer's accepted inbound key history. Receiving or accepting a peer key must never replace the local outgoing key.

- The invitation-derived 256-bit key is a bootstrap key only. It is not the long-term directional key and must be retired from active use after the first successful directional rotation.
- At invitation creation, the creator generates an RSA-OAEP key pair. The public key is included in the invitation payload encrypted with the invitation bootstrap key; the private key remains local to the creator.
- Before redemption, the redeemer decrypts and validates the creator public key. Redemption stores that peer key and the invitation bootstrap key; it does not generate a pending rotation key or RSA pair.
- During preparation of the first real post-redemption Outbox message, the redeemer generates a fresh random 256-bit symmetric key and a new RSA-OAEP key pair. The first v3 item is `rotation`, encrypted using the bootstrap key; it contains the new symmetric key wrapped to the creator's RSA public key, plus the redeemer's new RSA public key. All following items in the same payload are encrypted using the redeemer's new directional symmetric key.
- The creator unwraps the new key with its retained RSA private key and adopts it only as the peer's inbound key. The creator's own outgoing key remains unchanged until the creator sends its own rotation in an ordinary outgoing message.
- Each subsequent directional rotation is likewise piggybacked on a real outgoing message. There are no standalone/empty rotation messages and no request/response rotation control messages.
- A sender creates a fresh RSA key pair for each outgoing rotation. The receiver tries its retained RSA private keys to unwrap the authenticated rotation header. If the unwrap succeeds at key-history index `i`, the peer has demonstrated that it knows public key `i`: keys before `i` can be retired, while key `i` and every later key must remain. Later keys may have been generated locally but not yet advertised to the peer; retaining them is essential during simultaneous rotations. This pruning happens only on a successfully authenticated incoming rotation, never merely because a local outgoing rotation was acknowledged.
- Diagnostics record full SHA-256 fingerprints of the authenticated incoming symmetric key on every successful decrypt, plus the direction-specific derived-key fingerprint, key queue slot, and whether the message carried a rotation. Outgoing Outbox preparation records the corresponding outgoing key fingerprints, direction, rotation flag, and sender sequence. Only fingerprints are logged; raw key material, RSA private keys, wrapped keys, and ciphertext are never logged.
- Incoming decryption tries only the peer-proposed inbound key queue. On successful authenticated rotation, the receiver advances that queue to the newly proposed peer key. The sender's own outgoing key is never a decryption candidate for incoming traffic.
- The local `current_outgoing_secret` stores this side's active outgoing symmetric key. The `peer_proposed_keys` queue stores only the peer's inbound decryption keys. The local `invitation_hash` is the stable SHA-256 fingerprint used to recognize a previously redeemed invitation after key rotation; neither directional key state is used as contact identity.
- Rotation timing is local to each outgoing direction. `outgoing_key_created_at` records when this side generated its current outgoing symmetric key; it is not based on when this side received the peer's key, when its key became active, or when the server acknowledged a message. The initial value is empty/null, so the first real outgoing message must rotate. After generating a fresh outgoing key, the sender records the local generation time immediately. For later messages, it rotates when the configured 24-hour interval has elapsed from that timestamp.

### Outgoing message preparation and rotation timing

The SharedWorker's durable Outbox owns the send lifecycle. Once the head message is in `preparing`, `preparePairwiseOutboxEnvelope()` is the message-preparation function: it loads the latest local contact key state, decides whether this real outgoing message requires a directional rotation, assembles the typed message item from the queued `type`, `sequence`, and `body`, obtains any permission token, encrypts the ordered v3 items, and persists the complete payload on the same Outbox record. The rotation decision belongs to this preparation function; there is no separate rotation request or pre-send rotation operation.

`outgoing_key_created_at` is a local Unix timestamp in milliseconds for the generation time of this side's own current outgoing symmetric key. It is initially absent/null. A missing timestamp requires rotation on the next real outgoing message. When a new key is generated during preparation, its timestamp is persisted at generation time, alongside the pending rotation material. The interval is currently 24 hours.

If a prepared message receives a definitive rejection, the Outbox returns that same head to `preparing`, discards its previous encrypted envelope and push target, and later runs `preparePairwiseOutboxEnvelope()` again. That run evaluates the current time again. A still-fresh pending rotation is reused; if its generation timestamp has reached the rotation interval, its unsent candidate is replaced using the last outgoing key the peer could actually know. Once the item crosses `preparing → sending`, its envelope and sender sequence are immutable. An ambiguous result therefore retries the exact existing envelope and never re-enters message preparation.

### Envelope and durable delivery

The transport payload is version 3 and has the logical shape `{ v: 3, items: [{ type, v: 1, data }] }`. Each item is independently AES-GCM encrypted and its authenticated data binds the sender sequence, direction, item type, item version, and array index. The canonical order is: optional `rotation`, optional `permissions`, then exactly one main message item (for example `text` or `call_offer`). The `rotation` item is encrypted with the prior key. Once its header is authenticated and the new key is unwrapped, every following item—including `permissions` and the main message—is encrypted and decrypted with the new key. Without rotation, all items use the current directional key. The `permissions` item contains a list of typed permission tokens; currently only `push_permission` is supported and the list contains at most one item. New sends use v3 only. Receivers retain a read-only v2 decrypt path solely for older Inbox rows that remain stored in Supabase; v2 is never emitted by the current Outbox.

The rotation must obey the active Pairwise v2 durable Outbox contract:

1. A real message is enqueued through the existing per-contact Outbox. Rotation material and that message's ciphertext become one durable send operation; no independent rotation network request is created.
2. Before the Outbox item crosses the immutable `sending` boundary, its prepared envelope and the key-transition metadata needed to retry it must be persisted.
3. Once an item is `sending`, retries reuse the exact same envelope, `sender_seq`, and persisted push target. An ambiguous result must never trigger re-encryption or key regeneration.
4. The local outgoing key transition and pending-rotation bookkeeping are persisted before the prepared envelope and before the `preparing → sending` boundary. The implementation reuses a still-fresh pending key after a deterministic rejection and replaces an unsent candidate if the local rotation interval has elapsed.
5. On acknowledgement, the exact Outbox item can be removed and its pending outgoing-rotation bookkeeping finalized. Acknowledgement alone does not prove that the peer has adopted a new RSA public key, so it must not trigger RSA private-key retirement. RSA key-history pruning is driven only by a later authenticated incoming rotation that successfully unwraps with a newer retained key.
6. On receive, applying the authenticated inbound-key transition, advancing the inner sender sequence, and removing the pending Inbox row must remain one atomic local transaction (or the existing equivalent transaction boundary).

The creator's invitation private key is moved into the newly authenticated contact's local key history. Deleting the one-time invitation record is part of the same IndexedDB transaction as the inbound-key transition, inner-sequence advancement, and Inbox pending-row removal; a failed transaction must leave both the invitation record and Inbox row available for retry.

### Port implementation status

The Outbox message-preparation function now evaluates both bootstrap and periodic rotation. The invitation-derived bootstrap key is marked stale by `outgoing_rotation_required`; the first real outgoing message rotates it. Each generated outgoing key records `outgoing_key_created_at` immediately, and subsequent real outgoing messages rotate when the local 24-hour interval has elapsed. The timestamp is never set from acknowledgement time. A definitive rejection returns the item to preparation and re-evaluates the interval; an ambiguous send remains immutable.

The directional rotation protocol is implemented on `main`. The local contact record uses `current_outgoing_secret` only for this participant's outgoing encryption key and `peer_proposed_keys` only for accepted inbound decryption keys. Local storage starts from the clean Pairwise v2 schema; no compatibility path or migration from pre-directional key fields exists. Automated two-party cryptographic, Outbox lifecycle, IndexedDB fresh-install, contact-import, and browser startup checks cover the protocol; acceptance across real devices, reload, sleep, offline/reconnect, duplicate delivery, and contact deletion remains a manual integration check.

### Invitation payload integration

The invitation URL is deliberately minimal: `#invitation=<43-character Base64URL 256-bit invitation_id>`, with an optional `&name=<URL-encoded display name>`. It contains no JSON package, RSA public key, encrypted payload, or other key material. The raw invitation ID remains the shared bootstrap secret and is never sent to Supabase.

The creator generates a 2048-bit RSA-OAEP key pair locally. Its public modulus is exported as a compact 342-character Base64URL value (256 bytes); the exponent is fixed to 65537 and reconstructed as `AQAB` when importing the JWK. The compact public key and optional verified unsigned `encrypted_push_target` are stored together in the existing server-side `invitation_payload` JSONB field. The existing payload limit is 512 characters to accommodate both values. The creator's RSA private key remains only in the local IndexedDB issued-invitation record.

On redemption, the existing atomic `redeem_pairwise_invitation_for_service_v2` returns its stored `invitation_payload`. The Edge Function validates the compact public key and returns it to the redeemer as `creator_public_key`; the browser takes the peer key exclusively from that response and saves it locally. The browser never decrypts or reads a public key from the URL. The redeemer's first real outgoing message still creates its fresh directional symmetric key and wraps it to this database-sourced creator public key.

No new SQL function, table, or schema object is introduced. The existing invitation-creation RPC and its existing payload size constraint are updated in place; no migration file is added. Old long-format invitation links are rejected rather than interpreted as the new compact format.

Implementation status: compact URL parsing/encoding, compact RSA public-key export/import, database payload storage, authenticated redemption response, and local private-key retention are implemented together. The invitation URL carries only the 256-bit secret (plus optional display name); the receiving client obtains the creator public key from the database redemption response.

### Explicitly excluded legacy behavior

Do not restore the old UUID-era rotation protocol or its `rotation_request` / response messages, `previous_secret` / `pending_secret` model, cross-direction key selection, or legacy Supabase/SharedWorker integration. Do not merge the feature branch wholesale. The implementation source is the Pairwise v2 design from PRs #191 and #193, but every component must be reconciled with the current `main` architecture.

### Porting and verification sequence

1. **Automated protocol verification:** keep the two-party cryptographic integration, directional key-state, rotation-envelope, and durable Outbox/Inbox tests passing.
2. **Browser integration:** keep the Chromium startup, contact-import, clean IndexedDB initialization, Outbox retry, and SharedWorker integration scenarios passing.
3. **Real-device acceptance:** verify both directions and the first post-redemption message on two actual devices, then check reload, sleep, offline/reconnect, duplicate delivery, multiple tabs, and contact deletion. These are the remaining end-to-end checks; the implementation is already on `main` and deployed.

No database schema, SQL function, RPC, Edge Function, or server protocol change is implied by this architecture section. Any such change requires a separate explicit review and agreement.

## Post-quantum cryptography transition (approved direction; not implemented)

This section records the agreed direction for a future post-quantum cryptography transition. It is a design constraint, not a claim that post-quantum algorithms are already implemented. The current RSA-OAEP and Ed25519 mechanisms remain active until separately implemented and verified.

### Directional Pairwise key rotation: preserve the existing protocol

The transition must preserve the existing four-step directional key-rotation lifecycle. Do not replace it with a different key-establishment protocol in which the sender derives the message key from a KEM secret instead of generating the message key itself.

The required sender/receiver sequence remains:

1. **Sender generates the message key.** The sender independently generates a fresh random 256-bit AES key for its outgoing direction, exactly as in the current protocol. AES-256-GCM remains the message-encryption algorithm; it is not being replaced merely because the asymmetric key-wrapping mechanism becomes post-quantum.
2. **Sender protects that AES key for the recipient.** Replace RSA-OAEP key wrapping with a post-quantum construction based on the recipient's authenticated ML-KEM public key. ML-KEM does not directly encrypt arbitrary data like RSA-OAEP: the sender performs encapsulation, derives a wrapping key from the resulting shared secret using HKDF, and uses that wrapping key with authenticated symmetric encryption (for example AES-256-GCM) to wrap the already-generated message AES key. The sender-generated message key remains the key used for the actual Pairwise message contents.
3. **Sender sends the existing rotation item.** The same existing rotation item carries the protected sender-generated AES key and the sender's newly generated ML-KEM public key for the next directional rotation. The KEM ciphertext and wrapped-key data may be encoded inside the existing rotation field/container; the existing outer v3 item order and one-message piggyback behavior remain unchanged. No standalone rotation message, request/response, acknowledgement, or additional network round is introduced.
4. **Recipient recovers the sender-generated AES key.** The recipient uses the matching ML-KEM private key to decapsulate the KEM ciphertext, derives the wrapping key, unwraps the exact AES key generated by the sender, and stores the sender's newly advertised ML-KEM public key as the peer key for a later rotation.

The ML-KEM operations, HKDF derivation, and symmetric wrapping are internal cryptographic work within the existing second and fourth steps. They do not create extra protocol steps or network messages. The message key is still generated by the sender and transported to the recipient in protected form; the recipient does not independently generate a replacement message key.

### Rotation state, ordering, and delivery invariants

All existing Pairwise v2 directional rotation invariants remain mandatory:

- Keep independent outgoing and inbound directional key state. Receiving a peer key never replaces the local outgoing message key.
- Keep rotation piggybacked on a real outgoing message. Do not introduce standalone rotation messages or request/response control messages.
- Preserve the existing v3 item order: optional `rotation`, optional `permissions`, then exactly one main message item.
- Preserve the existing Outbox preparation boundary, immutable `sending` envelope, exact retry behavior for ambiguous sends, sender sequence, Inbox ordering, and atomic inbound key/sequence/pending-row commit.
- Preserve key-history behavior under simultaneous rotations. The receiver must retain the private ML-KEM keys needed to process already-created/in-flight rotations and may retire older keys only after a successfully authenticated incoming rotation proves which advertised public key the peer used. An Outbox acknowledgement alone does not prove peer adoption.
- The first post-invitation directional rotation follows the same four-step sequence. The invitation creator's ML-KEM public key is supplied through the existing encrypted invitation payload; invitation redemption must not create an extra rotation message or generate the sender's directional message key prematurely.
- The sender generates a fresh ML-KEM key pair for each outgoing rotation, and advertises its new public key in that same rotation. The receiver stores that key for the next rotation, preserving the existing public-key/key-history lifecycle.
- Keep cryptographic metadata authenticated and bind KEM ciphertext, wrapped-key ciphertext, protocol/direction context, and relevant rotation metadata to the intended rotation so components cannot be substituted across messages or directions.

ML-KEM-768 is the current candidate parameter set for the key-establishment component, subject to browser implementation availability, interoperability tests, and a final cryptographic review. The larger public-key and ciphertext sizes are expected; they change rotation payload size, not the number or order of messages.

### Digital signatures: preserve existing signing protocol shape

The post-quantum transition must also cover digital signatures that currently use Ed25519, including signed push permissions and Render-issued signed encrypted push targets.

The intended compatibility target is to preserve the existing signing and verification call positions and wire-protocol flow:

- Sign the same canonical/exact payload and the same externally bound context (including the existing domain-separation prefixes and owner/allowed-sender UUID context).
- Keep the same token structure and fields at the protocol level: payload plus signature. Replace the signature algorithm and key material, not the permission's meaning, issuance direction, validation order, or number of requests/messages.
- Keep signing in the same existing operations (permission issuance/registration) and verification in the same existing operations (Edge Function/Render validation). Do not add a signature-negotiation round trip or a separate key-discovery message.
- Expect the signature and public-key byte lengths to increase substantially. The signature field may contain a larger encoded value; any existing size limits and validators must be reviewed and adjusted as necessary without adding protocol messages.
- **Concrete size comparison (raw FIPS 204 encodings):** Ed25519 currently uses a 64-byte signature and 32-byte public key. ML-DSA sizes are:

  | Algorithm | Signature (bytes) | Public key (bytes) | Signature as unpadded Base64URL | Public key as unpadded Base64URL |
  | --- | ---: | ---: | ---: | ---: |
  | Ed25519 (current) | 64 | 32 | 86 characters | 43 characters |
  | ML-DSA-44 | 2,420 | 1,312 | 3,227 characters | 1,750 characters |
  | ML-DSA-65 | 3,309 | 1,952 | 4,412 characters | 2,603 characters |
  | ML-DSA-87 | 4,627 | 2,592 | 6,170 characters | 3,456 characters |

  Thus even the smallest ML-DSA-44 signature is about 37.8 times the raw Ed25519 signature size (and its Base64URL field is about 37.5 times as long). For example, the current 86-character Ed25519 signature component in a signed token becomes about 3,227 Base64URL characters with ML-DSA-44. These are signature-field lengths only; the existing JSON payload and token framing are additional bytes and remain logically unchanged. Base64URL lengths above are calculated from the fixed raw byte lengths with padding omitted.
- These larger fields require an explicit audit of the existing maximum token sizes, invitation payload limits, Supabase function/request limits, Render request-body limits, database column constraints, and any validation/serialization assumptions. The logical token fields and signing/verification call order can stay the same, but storage and transport capacity must be proven before selecting a parameter set. FIPS 204 defines the standardized sizes; see [NIST FIPS 204, Table 2](https://nvlpubs.nist.gov/nistpubs/fips/NIST.FIPS.204.pdf).
- **Assumed signature algorithm: FN-DSA-1024.** This replaces ML-DSA as the current intended signature candidate for VoiceLink's own signed push permissions and Render-issued signed encrypted push targets. The target parameter set is FN-DSA-1024 (NIST security category 5), primarily because its signatures are substantially smaller than ML-DSA-87 while targeting the same NIST category.
- **Standardization caveat:** as assessed on 2026-12-31, NIST FIPS 206 has not yet been published as a final standard, and the NIST team has discussed changing the Falcon-derived signing procedure to use fixed-point arithmetic. Therefore, "FN-DSA-1024" is the selected intended algorithm, not authorization to deploy an arbitrary implementation currently marketed as Falcon/FN-DSA. Do not adopt a library until it implements the final published FIPS 206 exactly, passes its final known-answer tests, and has been reviewed for constant-time/side-channel safety. Current experimental JavaScript packages explicitly warn that they implement the earlier Falcon round-3 design and are not compatible with the future FIPS 206 definition.
- **Size planning only:** the commonly cited Falcon-1024/FN-DSA-1024 encoding has a 1,793-byte public key and a 1,280-byte fixed-size signature. These figures are provisional planning estimates until checked against final FIPS 206. They are not the same encoding or assurance as a finalized FIPS 206 implementation. For comparison, ML-DSA-87 has a 2,592-byte public key and a 4,627-byte signature.
- Node.js native WebCrypto currently documents ML-KEM and ML-DSA support (starting in Node 24.7), but does not list FN-DSA. The Render service is configured with `backend/package.json` engine range `>=20`, with no `.node-version` / `.nvmrc`; the exact running Node version has not yet been confirmed. Do not assume that Render's runtime supplies FN-DSA natively.
- Supabase Edge Functions currently use Ed25519 in the deployed function code. The public Supabase Edge Runtime release line in use around this assessment is based on an older Deno runtime; Deno's newer 2.9 release documents native WebCrypto ML-KEM/ML-DSA, but not FN-DSA. Exact hosted Edge Runtime/Deno version and any support change must be verified before implementation. No FN-DSA native support has been established for the current Edge Functions runtime.
- A third-party TypeScript FN-DSA package exists, but its own documentation says there is no runtime WebCrypto implementation and that its current implementation is experimental. This is not sufficient evidence for production use. The package and its source must be independently reviewed if considered later.

Thus, **the message/request sequence and logical signing algorithm can remain the same**, but the cryptographic signature bytes and key formats cannot remain the same. This is not a literal byte-for-byte substitution: FN-DSA-1024 signatures and keys are larger than Ed25519, and public/private key formats, configuration secrets, validators, and token-size limits must be updated consistently.

### Remaining post-quantum scope to assess

The ML-KEM and ML-DSA work above covers VoiceLink's application-level Pairwise key transport and the Ed25519 signatures explicitly described in this architecture. It does not by itself make every network connection or browser-managed cryptographic subsystem post-quantum. Before calling the transition complete, review these additional boundaries:

- **HTTPS, WSS, and provider TLS:** browser connections to GitHub Pages, Supabase (including Auth and Realtime), Render, and OneSignal are protected by TLS configured by the respective platform and browser. VoiceLink application code cannot simply replace those TLS key exchanges or certificate algorithms. Check the actual TLS versions, negotiated key-exchange groups, certificate signatures, and hybrid post-quantum support offered by each provider and supported browser at the time of deployment. Record which connections are provider-managed and which, if any, can be configured by us.
- **WebRTC call media:** direct browser-to-browser calls still use browser-managed DTLS-SRTP for media transport, even without a TURN server. The DTLS handshake and its negotiated key establishment are separate from Pairwise message encryption and are not upgraded merely by changing the Pairwise rotation to ML-KEM. Determine the actual DTLS versions, cipher suites, key-exchange groups, and certificate authentication used by supported Firefox/Chrome versions, and whether those browsers offer a standardized hybrid/PQ mode. If not, decide explicitly whether PQ protection of live call media is outside the first transition scope or requires a separate media E2EE design; do not imply that Pairwise ML-KEM protects DTLS-SRTP media.
- **Supabase Auth tokens and platform identities:** inventory the JWT signing/verification algorithms and key lifecycle used by Supabase Auth and any other provider-managed identity tokens. These are distinct from the application Ed25519 signatures on push permissions and Render push-target tokens. Determine what is configurable by the project and what is controlled by Supabase; do not assume these JWTs use Ed25519.
- **Hash functions and KDFs:** SHA-256 is used for invitation hashes/fingerprints and cryptographic bookkeeping; the ML-KEM wrapping construction is expected to use HKDF. Shor's algorithm does not break these hash functions as it breaks RSA/ECC, and AES-256-GCM remains a suitable symmetric cipher with a conservative post-quantum security margin. Still, explicitly review SHA-256's quantum security margin for each use (especially collision-sensitive fingerprints) and decide whether to retain SHA-256 or move selected uses to SHA-384/SHA-512. Any hash-length change affects invitation hash encodings, database constraints, local fingerprints, and contracts, so it must not be made casually or through an unapproved migration.
- **Random-number generation:** verify that all long-term keys, invitation secrets, rotation keys, and nonces continue to come from the browser/runtime cryptographically secure random generator. This is not an algorithm replacement, but the security of ML-KEM, ML-DSA, and AES depends on sound randomness.
- **Third-party services and delivery:** distinguish VoiceLink's own signed/encrypted push-target and permission objects (covered by ML-DSA/AES review) from OneSignal delivery, provider TLS, Supabase-managed Auth/Realtime, and browser/platform cryptography. Provider-managed components need a capability/status assessment rather than an assumed in-app algorithm swap.

These are explicit open review items, not claims that the listed provider or browser services currently lack PQ support. The transition plan must identify the threat model and scope boundary (stored messages, invitations, push authorization, call signaling, live media, and network transport) and record any subsystem intentionally deferred.

### Project reset assumptions and TLS boundary (agreed 2026-12-31)

- **No real users or historical user data:** VoiceLink does not currently have real end users. There is no user history that the PQC transition must preserve.
- **Fresh server state:** all Supabase databases will be recreated from scratch from the final current schema before the PQC implementation is deployed. Do not migrate existing database contents or preserve old cryptographic rows/keys.
- **Fresh browser state:** every browser installation will be reinitialized from scratch and will create the current IndexedDB schema. No old browser database, local key, contact, message, or cryptographic state needs compatibility.
- **No migrations under any circumstances:** do not create migration files, migration runners, IndexedDB upgrade handlers, old/new key fallback paths for historical records, or one-time conversion scripts. The final database schema and browser storage are created cleanly. The project's no-migration rule is absolute.
- **TLS is not an application implementation task:** VoiceLink will not configure, replace, or add a separate TLS cryptographic layer. We rely on browser and infrastructure vendors to maintain and roll out post-quantum/hybrid transport cryptography. This is a project assumption about vendor responsibility, not a guarantee that every endpoint/client is already PQ-protected. Track provider declarations and material status changes, but do not implement custom TLS changes in VoiceLink.
- Supabase's 2026-12-04 post-quantum statement says its project HTTP APIs (Auth, Data API, Storage, Realtime and Edge Functions) negotiate hybrid X25519MLKEM768 over TLS 1.3 by default with compatible clients; clients that do not support it fall back to classical key exchange. Direct Postgres and pooler paths were still being evaluated. Supabase Auth JWT signing remains ES256 by default for new projects, with ES384/ES512 and ML-DSA under evaluation. This covers transport key exchange, not JWT signature PQ protection. See https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project.
- The VoiceLink browser uses Supabase project HTTP APIs; Render is architecturally forbidden from calling Supabase, and no application direct-Postgres connection is part of the Render backend. If that boundary changes, re-assess the new connection path separately.
- WebRTC DTLS-SRTP media is not HTTPS/WSS TLS and is not covered by the TLS assumption above. Whether live call media must be post-quantum protected remains an explicit scope decision.

### Runtime capability assessment (checked 2026-12-31)

**Render backend**
- The active Render service is `signal-backend`, Node runtime, built from `backend/`, branch `main`, with `backend/package.json` declaring only `"node": ">=20"`. No `.node-version` or `.nvmrc` was found. The exact currently running Node version is therefore not established by repository configuration or service metadata.
- The backend currently signs encrypted push targets with Node `crypto.sign(null, ...)` (Ed25519) and verifies permission signatures with `crypto.verify(null, ...)` (Ed25519) in `backend/push-permission.js`. These are active classical mechanisms.
- Current Node WebCrypto documentation lists ML-KEM and ML-DSA native algorithms from Node 24.7, but does not list FN-DSA. Native Node support for our selected FN-DSA-1024 has therefore **not** been established. The Render runtime must be pinned/verified and an approved FIPS 206 implementation selected before the backend can switch.
- Node's documented hybrid TLS support is separate from application signing. It does not supply FN-DSA signing.

**Supabase Edge Functions**
- The deployed functions inspected are `create-permission` (v1), `create-pairwise-invitation` (v18), `redeem-pairwise-invitation` (v31), and `submit-pairwise-message` (v16).
- `create-permission` verifies Render's signed encrypted push target using `crypto.subtle` Ed25519 and signs push permissions using `crypto.subtle` Ed25519. `create-pairwise-invitation` also verifies the Render signature using Ed25519. `redeem-pairwise-invitation` signs the permission using the same Ed25519 helper. `submit-pairwise-message` contains no application signature operation in the inspected source.
- The hosted function metadata does not expose the exact Deno/Edge Runtime version. Supabase's published Edge Runtime release line is based on an older Deno runtime; Deno 2.9 documents native WebCrypto ML-KEM and ML-DSA, but that does not establish that Supabase's currently hosted Edge Runtime exposes those APIs. No native FN-DSA WebCrypto API is documented by Deno 2.9 or Node's WebCrypto API.
- Consequently, **the selected FN-DSA-1024 is not currently demonstrated as natively available in either Render Node crypto or the hosted Supabase Edge Functions runtime**. A third-party implementation must not be assumed safe or standard-conformant; wait for final FIPS 206 and independently validate the implementation. The same runtime check will be required for ML-KEM-768 in the browser and any server-side encapsulation/decapsulation role.

### Decisions confirmed on 2026-12-31

1. **Downgrade protection in VoiceLink-owned cryptographic protocol:** no algorithm negotiation fallback is allowed. Wherever VoiceLink itself selects or executes cryptographic algorithms, it will use only the explicitly selected algorithms and parameter sets. In particular, no silent fallback from ML-KEM-768 to RSA-OAEP or another classical KEM, and no fallback from FN-DSA-1024 to Ed25519/ECDSA. The selected suite and exact algorithm identifiers are bound into the authenticated protocol data. If the required operation is unavailable or fails, the operation fails closed; it does not switch algorithms. This rule applies only to cryptography implemented/used directly by VoiceLink. Browser/provider TLS negotiation is vendor-managed and is not controlled by VoiceLink.
2. **Supabase Auth JWT:** temporarily accept the provider-managed classical ES256 JWT signature. This is not considered PQ protection. Reassess during the monthly security audit and revisit when Supabase offers a supported PQ signature option or changes its published status.
3. **WebRTC live media:** no VoiceLink-specific WebRTC/DTLS-SRTP patch is planned. We rely on browser vendors to provide the necessary post-quantum transport/media protection as their implementations evolve. This is an explicit vendor-responsibility assumption, not a claim that every browser/device already negotiates PQ-protected media. Reassess during monthly audits.
4. **Hash and KDF:** retain SHA-256 and HKDF-SHA-256. They are considered sufficiently strong for the current VoiceLink design. Do not switch to longer hash outputs, SHA-384/SHA-512, or another KDF unless new cryptanalytic evidence or a concrete protocol/security requirement gives reason to believe the current choice is insufficient. No precautionary algorithm change is planned.
5. **Signature key management:** retain the already agreed VoiceLink key storage, distribution, rotation, and revocation design unchanged. The FN-DSA transition changes the signature algorithm and key material formats, not the agreed lifecycle/ownership procedures. Do not invent a new key-management protocol.
6. **Historical data:** there is no real user message history to protect. VoiceLink has only a small number of test installations and test messages, none of which must be preserved. The clean reset discards all test data and cryptographic state. The project does not require retroactive protection of old messages or old captured traffic; the new protocol starts with newly generated keys and empty state.
7. **Fresh-start cutover:** perform one coordinated cutover. At the same maintenance point, recreate the Supabase databases from the final schema, update the Render backend, publish the browser application, and clear/reinitialize every browser installation. Do not introduce a staged old/new compatibility period, data conversion, key conversion, or migration. The services and clients are brought up together on the new protocol.
8. **Monthly security audit:** once every month, review the PQC status and implementation readiness. Record the audit date, sources checked, current status, changes since the previous audit, and any resulting documentation decision. The audit must cover NIST standards and implementation guidance (especially FIPS 206/FN-DSA), Supabase PQ-TLS and Auth JWT signing, Supabase Edge Runtime/Deno, Render/Node.js runtime and cryptographic APIs, browser support for the required WebCrypto operations (ML-KEM-768, FN-DSA-1024, AES-256-GCM, HKDF-SHA-256, SHA-256 and CSPRNG), and browser-vendor WebRTC/DTLS-SRTP PQ support. Reassess the accepted ES256 JWT dependency and the vendor-managed TLS/WebRTC assumptions. Update this document when material status changes; do not change implementation merely because a vendor announces an experimental feature.

### Remaining open decisions before implementation

1. **Final FN-DSA standard and implementation:** wait for the final FIPS 206 text and its known-answer tests. Select an implementation that conforms exactly to the final standard and has been reviewed for side-channel safety. Do not deploy pre-standard Falcon/FN-DSA variants.
2. **Render runtime:** establish the exact Node.js version currently used by the service; select and pin a supported runtime; test FN-DSA-1024 signing and verification in that deployed environment once a conformant implementation exists.
3. **Supabase Edge Runtime:** establish the exact hosted Deno/Edge Runtime version and test the same FN-DSA-1024 implementation in deployed Edge Functions. Decide whether one vetted portable implementation can be used consistently across Node and Deno.
4. **ML-KEM-768 availability and interoperability:** verify the actual browser runtimes and the server roles that generate, encapsulate, decapsulate, import, export, and retain keys. Test interoperability across Firefox, Chrome, Edge, Render Node, and Supabase Edge Functions wherever each role is required. Browser diagnostics report the capabilities of the current browser only; they do not prove server capability.
5. **FN-DSA wire representation and limits:** after final FIPS 206, confirm exact public/private key and signature encodings, Base64URL framing, maximum token/request sizes, environment-variable/secret storage, and validation limits for both signed token types.
6. **Pairwise KEM integration details:** finish specifying authenticated binding of the ML-KEM ciphertext, wrapped sender-generated AES-256 key, sender's new public ML-KEM key, rotation context and direction; define key-history retirement and invitation bootstrap behavior. Preserve the agreed four-step rotation and existing message/request ordering.

### Diagnostic capability reporting

- The VoiceLink **«Диагностика»** screen contains a **«Постквантовая криптография»** section. It probes the current browser's actual WebCrypto operations for ML-KEM-768 (key generation, encapsulation and decapsulation), FN-DSA-1024, ML-DSA-87 (key generation, signing and verification), AES-256-GCM, HKDF-SHA-256, SHA-256, and the browser CSPRNG.
- The section reports each capability separately as supported, unsupported, error, checking, or not determinable, and includes a short explanation. The external TLS probe is always the final row. It must not infer support merely from the browser name or user-agent string.
- The diagnostic probes use temporary in-memory test material only. They do not create, store, rotate, or replace VoiceLink identity/message keys and do not modify IndexedDB.
- The PQ capability snapshot is included in the diagnostic metadata uploaded to Supabase, so the result can be compared across browsers and audit dates.
- JavaScript cannot inspect the negotiated TLS key-exchange group of its current page connection. As the final row of the PQ diagnostics, the app asynchronously calls the public PQ Crypta Handshake Mirror (`https://pqcrypta.com/handshake/api.php`) to measure the browser's connection to that external service. It uses CORS, sends no credentials, disables caching, and aborts after at most 10 seconds. This probe starts only after the local WebCrypto checks have rendered and is not awaited by the rest of diagnostics or its initial upload. The result must be labeled as the browser-to-PQ-Crypta connection, never as the VoiceLink/GitHub Pages TLS connection. A timeout or service error is an indeterminate/error result, not evidence of classical TLS. The completed result is added to the diagnostic snapshot and uploaded separately if the diagnostics screen remains open.
- FN-DSA-1024 is reported as supported only if the browser exposes the required native algorithm operations; even then, the report must explain that final FIPS 206 conformance requires a separate standard/implementation check. No fallback is used.
- ML-DSA-87 is checked independently by generating a temporary key pair and performing a real sign/verify round trip. It is not a fallback for FN-DSA-1024: the two rows remain separate, and support for ML-DSA-87 does not imply support for FN-DSA-1024 or authorize changing VoiceLink's selected signature algorithm.

### Scope and implementation status

This is an approved direction for design and documentation only. No cryptographic implementation, key conversion, compatibility fallback, protocol version bump, database change, IndexedDB change, migration, SQL/RPC/Edge Function change, or deployment is authorized by this section alone.

Before implementation, inspect the current browser, Supabase Edge Function, and Render signing/verification code and specify the complete key lifecycle, authenticated data/context, key storage and distribution, parameter sets, maximum payload sizes, and rollback/recovery behavior. Add cross-runtime test vectors and two-party integration tests before replacing the active algorithms. Do not silently mix old and new key types or assume that renaming fields makes the transition safe.

## Planned group chats, unified Inbox and future channels (not implemented)

**Status: design proposal only.** Group chats and channels are not implemented. This section records the intended direction; it does not authorize or describe a database change, migration, new RPC, Edge Function, or application behavior that already exists. The current Pairwise v2 implementation remains authoritative until this design is separately reviewed and implementation is explicitly requested.

### Goals

- A group message is submitted by the sender once. The sender must not create one client-side network submission or one independent transport channel per group member.
- Supabase owns durable fan-out and Realtime notification. The browser sends one encrypted group message to the server; the server makes it available to all current group members.
- Realtime Broadcast is a low-latency wake-up/delivery signal, not the durable source of truth. A message must be recoverable from the database after disconnect, sleep, missed Broadcast, or worker restart.
- Pairwise conversations, group conversations, and future channels share one authenticated Inbox recovery request and one globally ordered, cursor-paginated per-user delivery stream. A page of results may contain any mixture of these conversation types.
- Group members are not automatically added to the local Pairwise address book. Group membership and group-local display names are separate from local contacts and pairwise surrogates.
- The first group version has an administrator permission. Administrators can invite and remove members and rotate the group encryption key. Message moderation/deletion is out of scope for the first version.
- Each user is also planned to have a permanent system conversation/contact. It cannot be deleted through the UI and can deliver system notices such as service information and changes. Its creation and appearance in the user's address book are intentionally unspecified at this stage.

### Message storage and server-side fan-out

The intended model is one logical encrypted group message stored once, plus server-side recipient delivery/index entries for the members entitled to receive it. The sender does not encrypt or submit N separate copies and does not open N pairwise transports. The server resolves the group's current membership, persists the message and its delivery entries atomically, and emits Realtime Broadcast notifications on the existing per-user private Inbox topics.

This gives one client-to-server submission and one encrypted payload stored per logical group message. Server-side recipient indexing and notification work still grows with the number of recipients; that cost is unavoidable if each member needs a durable, independently paginated Inbox entry. It is nevertheless materially different from making the sender perform N client submissions and N encryptions.

Broadcast payloads should be minimal wake-up metadata (for example, that the user's Inbox has advanced, optionally with its new cursor). They must not contain plaintext message content, group keys, or other secret material. Clients use the existing Inbox owner/recovery path to fetch durable rows. A missed Broadcast must never mean a missed message.

### One unified, cursor-paginated Inbox

The target is a single fetch operation for the authenticated user, not a separate pairwise fetch followed by a group fetch and later a channel fetch.

The server maintains one monotonically increasing Inbox cursor per user across all deliverable conversation types. Every durable delivery receives the next cursor for its recipient. The unified fetch operation returns rows after the supplied cursor, ordered by that cursor, with a common outer envelope and a typed conversation/message payload. The result may include:
- existing direct Pairwise messages;
- group messages addressed through group membership;
- future channel messages addressed through channel subscription.

The cursor belongs to the recipient's unified Inbox, not to an individual conversation or sender. A message may therefore have different recipient Inbox cursor values for different recipients, while retaining one stable logical message ID. Pagination advances only through the returned recipient cursor. The client persists the cursor only after the corresponding rows have been durably processed locally, preserving the existing recovery rule that unprocessed rows remain fetchable.

A likely long-term data model is:
- a logical message record containing the encrypted payload and conversation identity;
- a recipient delivery/index record containing the recipient, the recipient-wide Inbox cursor, and a reference to the logical message;
- group/channel membership records used by the server to authorize submission and determine recipients.

For a group message, the encrypted logical message is stored once and the recipient delivery/index contains one entry per entitled member. For a direct message, the same unified delivery model can represent the existing one-recipient Inbox row. This is the conceptual direction, not a final SQL schema: whether the current pairwise Inbox table is generalized in place or replaced by shared message/delivery tables remains an implementation design decision. The external fetch contract should be unified regardless of the physical table layout.

The current `private.pairwise_inbox_messages` table and `fetch_pairwise_inbox_v1` function are pairwise-only. Their `inbox_seq` is already recipient-wide for the current Pairwise Inbox, but it does not yet cover group or channel deliveries. Do not describe the current cursor as already unified.

### Realtime integration

Reuse the existing Realtime private per-user Inbox topic and SharedWorker ownership model. The server persists the durable message/delivery entries first, then emits a Broadcast wake-up to the affected users. The SharedWorker remains the single owner of Inbox recovery and processes the unified page of rows through the existing recovery lifecycle.

Realtime is not the message database and is not the pagination mechanism. On every initial subscription and subsequent `SUBSCRIBED` recovery point, the worker fetches durable Inbox pages from the last committed cursor. Broadcast events can prompt an earlier fetch, but they do not replace cursor-based recovery. Duplicate or repeated wake-ups are harmless; durable message IDs and recipient cursors support deduplication and pagination.

### Group identity and member privacy

A group has an opaque random `group_id`. Each membership has a separate opaque random `group_member_id`, stable within that group. The client must not receive other members' Supabase Auth UUIDs or any identifier that can be joined to their Pairwise contact surrogates. Server-side membership records may bind Auth UUIDs to group member IDs, but that mapping stays server-only.

Group-local display names are stored/managed as group profile data and do not create or rename Pairwise contacts. When joining, a member can use the profile display name as the initial suggested group name, with an opportunity to edit it before acceptance. The chosen group-local name is visible only in the group context.

### Group invitations and permissions

Group invitations are a planned extension of the existing invitation concept, not a reuse of pairwise redemption semantics. The invitation link remains a bearer secret generated in the browser. Its raw secret is used locally as bootstrap key material; Supabase stores only its hash and the server-side invitation binding/metadata. Redemption is atomic and server-authorized.

The invitation model is expected to gain:
- an expiry timestamp, applying to both pairwise and group invitations;
- a maximum-use counter and an atomic remaining-use count;
- an invitation scope/target that distinguishes creating a Pairwise relationship from joining a particular group.

For existing direct-contact invitations, the maximum-use value is initially fixed to 1, preserving current one-time behavior. Group invitations can allow a configured number of successful redemptions. Concurrent redemption must atomically check expiry and remaining uses, bind the new member, and decrement/consume the invitation so the counter cannot be exceeded. A used-up or expired invitation is rejected. The exact counter field names, default lifetime, and whether a group invitation is reusable until exhausted or explicitly revoked remain to be decided.

Group administration is represented by an explicit group permission, initially granted to the creator. Members with that permission can create group invitations, choose their allowed-use count within policy, remove members, and rotate the group key. The first release does not include general moderator permissions or message moderation. Non-admin members cannot issue invitations or change membership.

### Group encryption and key rotation

Group messages use one current symmetric group key per group epoch, rather than one independently encrypted copy per recipient. The sender encrypts the logical group message once; the server stores and fans out that same ciphertext. The server never receives plaintext or group key material.

The initial group key is derived locally from the invitation bootstrap secret. Group key rotation is an administrator action and advances the group to a new key epoch. Messages identify the group and key epoch needed for local decryption; raw keys are never stored by Supabase or sent in Realtime metadata.

**Security model for member removal:** when an administrator removes a member, that member is immediately excluded from future group-message fan-out. At the next group-key rotation, the new key is distributed only to the members who remain in the group; the removed member is not a recipient and therefore does not receive the new key. No local Pairwise contact is created for any group member, and the group protocol must not depend on exposing or resolving Pairwise identities.

**Approved simple key-rotation rule after member removal:** generate the new group key, encrypt it with the previous shared group key, and send the resulting encrypted key block only to the members who remain in the group. The removed member is excluded from the recipient list and must not receive that encrypted block. Because the removed member does not receive the block, possession of the previous group key alone does not give them the new key. This requires no individual Pairwise delivery and no automatically created Pairwise contacts.

Do not replace this agreed mechanism with per-member key wrapping, individual Pairwise messages, or any other more complicated key-distribution design. **Under no circumstances invent or introduce a more complex mechanism without first explaining the reason and obtaining the user's explicit agreement.**

The intended security boundary is membership-based exclusion from future delivery and future key epochs, not retroactive erasure. A removed member may retain old keys, messages, screenshots, or any information already received; VoiceLink cannot revoke those. The initial design does not attempt to defend against a removed member sharing previously received information or against a hypothetical compromise of the database.

### Ordering, identifiers and idempotency

The intended separation is:
- a stable client-generated logical `message_id` identifies one message across retries and, for a group message, across all recipients;
- the server assigns the authoritative recipient Inbox cursor when it accepts and persists each recipient's delivery;
- the recipient Inbox cursor is used for recovery and pagination, not as a conversation-local sequence;
- local Outbox ordering continues to determine the order in which a sender submits its queued messages.

The client should not reserve a server sequence for a message that is merely waiting in the local Outbox. The server assigns Inbox cursor values only at acceptance/persistence time. A retry with the same logical message ID must be idempotent and must not create duplicate logical messages or duplicate delivery entries. If the server accepted the message but its acknowledgement was lost, retrying the same ID returns the original acceptance/cursor result rather than inserting it again.

The current Pairwise v2 protocol also has per-direction `sender_seq` and an inner `pairwise_sequence`. The proposed unified model may make some existing sequence state redundant, but removing either is not assumed here. In particular, the current encrypted-item authenticated data binds the transport sender sequence, and the current receive path uses inner sequence state. Before changing Pairwise sequencing, trace every use in encryption, validation, duplicate detection, Outbox retry, Inbox processing, and diagnostics. The final design must preserve the distinction between idempotency identity and recipient-wide pagination cursor. A single global Inbox cursor does not by itself establish a total causal order between concurrent senders; it establishes the server's accepted delivery order for each recipient.

### Permanent system conversation (planned; details open)

A permanent system conversation/contact is planned for every user. It is a reserved system-provided entry and cannot be deleted through the VoiceLink UI. The system may use it to deliver notices about the service, system changes, and other operational information.

The following are deliberately open and must be described in a later design pass before implementation:
- **Creation and appearance:** how the system conversation is provisioned, when it is created in a user's lifecycle, and when/how it first becomes visible in the UI.
- **Directionality:** whether it is strictly one-way (system-to-user, like a traditional announcement channel) or supports two-way communication.
- **Interaction model:** if two-way, whether replies are handled as a normal conversation or by a system bot/assistant.

Do not assume that it is already a Pairwise contact, that it is created through the ordinary invitation flow, or that its protocol and storage are settled. Its identity, delivery, and UI behavior remain planned design topics. The only current product-level decisions are that it is system-provided, persistent/non-deletable through the UI, and intended for system information.

### Planned implementation boundaries

This is a planned architecture, not a current feature. Implementation should be staged and separately reviewed:
1. Specify the unified Inbox envelope, cursor/acknowledgement contract, idempotency behavior, and Realtime wake-up semantics.
2. Specify group membership, opaque member identity, invitation expiry/use-count semantics, and administrator permission checks.
3. Specify member-specific key wrapping and safe group-key rotation/removal before implementing group encryption.
4. Implement durable server-side group message storage and recipient fan-out, then integrate it with the one SharedWorker Inbox recovery path.
5. Integrate direct Pairwise deliveries into the unified fetch contract without breaking existing Pairwise v2 Outbox/Inbox retry, key rotation, and local contact behavior.
6. Add channels later as another conversation/subscription type using the same unified Inbox contract, not as a separate polling or transport subsystem.

No implementation, schema modification, migration, RPC/Edge Function deployment, or IndexedDB change is implied by this planned section. Existing Pairwise v2 behavior remains unchanged until the design is approved and implementation work is requested.

## Planned transfer of a user's identity between devices (not implemented)

**Status: design proposal only.** VoiceLink does not currently support exporting, transferring, or restoring a user's identity on another device. This section records a proposed mechanism for future design and implementation. It does not authorize changes to the active Pairwise v2 protocol, database, IndexedDB schema, RPCs, Edge Functions, Render service, or application behavior.

### Goal and security boundary

The goal is to let a user move their existing VoiceLink identity and active Pairwise relationships to a replacement device without asking every contact to create a new invitation. The transfer should preserve the same Supabase Auth account and the cryptographic state needed to continue existing conversations, then rotate the pairwise keys so the new device becomes the active endpoint.

The primary threat addressed by the proposed single-use activation is accidental duplication: a user should not be able to restore the same transfer file repeatedly on multiple devices, or leave the old browser installation usable after completing a normal transfer. This is an operational safeguard, not proof that only one physical copy of the identity can exist. A technically capable attacker who copies browser storage, extracts the transfer file, modifies the client, or bypasses the application can attempt to run cloned identities. The design must not claim to prevent that class of deliberate attack.

### Data that must be transferred

The export must be a complete, versioned, integrity-protected package containing the state required to resume the identity. The exact serialization format and encryption scheme remain to be specified. At minimum, assess and include:

- The current Pairwise symmetric secrets and key-state fields for every contact, including any pending/proposed rotation state that is needed to finish an operation already in progress.
- The locally retained own RSA private-key history required by the current protocol, plus the corresponding public-key/state metadata. Although old private keys should cease to be needed after peers have accepted a new rotation, an export must not discard keys that may still be required by an unfinished rotation or queued operation.
- Each contact's local surrogate/address, peer RSA public key, canonical Pairwise role/direction (A/B), invitation fingerprints, display name, and other contact metadata needed to reconstruct the local address book.
- The transport and processing state needed to continue safely: relevant sender and inner sequence values, Inbox cursor, and any pending Inbox/Outbox records and their retry/preparation state. The exact required fields must be established by tracing the current IndexedDB schema and all recovery paths before implementation; do not copy arbitrary database records without defining their semantics.
- Any other identity-bound local state found during that audit. Conversation history, attachments, profile preferences, and other user data should be explicitly classified as included or excluded; identity transfer must not silently imply that all local history is transferred.

Supabase Auth recovery is a separate part of the package/flow. A short-lived access token must not be treated as the permanent identity credential. The target device must authenticate or recover the same Supabase Auth account through a separately designed secure process, preserving the same Auth UUID. The package must not expose peer UUIDs or introduce a client-facing contact-list API.

The package contains highly sensitive cryptographic material. Its encryption, passphrase/key derivation, integrity/authenticity checks, format versioning, safe file handling, and protection against accidental disclosure must be designed before implementation. Do not assume that placing secrets in a file or encoding them is encryption.

### Export flow: make the old installation unusable

The intended user-facing operation is a move, not a copy:

1. The source browser prepares and validates a complete export package.
2. The package is encrypted and offered as a file for the user to save.
3. The user confirms that the file has actually been saved to a location they control. Browser download APIs do not necessarily provide reliable proof that the user retained the file, so the exact confirmation/recovery UX must be designed.
4. Only after the export file is safely handed off should the source installation invalidate its local identity-bearing state and enter a locked/transferred state. It must no longer start normal VoiceLink operation using that identity.
5. The export operation must coordinate all open tabs and the active SharedWorker/DedicatedWorker so another tab or worker cannot continue using the identity while the transfer is being finalized.

Do not erase the source identity before the export file is safely available: doing so could destroy the only usable copy if the download fails. Conversely, do not report a successful move while the old installation remains usable. The exact ordering, failure recovery, and treatment of pending Outbox/Inbox work must be specified and tested. Clearing unrelated browser data is not a goal; invalidate the identity-bearing VoiceLink state deliberately and completely.

### Restore flow: one-time server activation

A transfer package must carry a cryptographically random, single-use transfer identifier or activation secret. The server stores only the verifier/hash needed to validate it, bound to the authenticated owner and the transfer record; it must not store the exported Pairwise secrets or private keys.

On the target device, the proposed flow is:

1. The user selects the export file and completes the package integrity/decryption checks.
2. The target device authenticates as the same Supabase Auth account.
3. Before activating the imported identity, the client submits the transfer activation proof to a dedicated server-side operation.
4. The server atomically checks that the transfer is valid, belongs to the authenticated owner, has not expired or already been consumed, and has not already been activated. It consumes the activation exactly once; concurrent restore attempts must not both succeed.
5. Only after successful activation does the target install the imported state into its fresh current IndexedDB and continue with the post-restore procedure.

This should follow the same core property as invitation redemption: a single-use server-side record is consumed atomically, so a second ordinary redemption is rejected. The exact table/function/API and transaction design are open; no database object or migration is specified here.

A critical failure case remains to be designed: if the server consumes the activation but the target crashes or loses power before the imported state is durably installed, a naïve one-step consume can strand the user with neither a usable source identity nor an activated target. Before implementation, define a recoverable activation state machine (for example, a narrowly scoped reservation/claim followed by finalization, with explicit expiry and retry rules) that still guarantees that two targets cannot both finalize the same transfer. Do not implement a simplistic one-time delete without resolving this recovery case.

### Post-restore: establish the new device as the active endpoint

After the imported state is durably installed and the transfer is finalized:

- Generate a fresh local RSA key pair for the new device. The precise point at which this key is generated and committed must be coordinated with the activation state machine.
- For each contact, use the existing Pairwise rotation mechanism: encrypt the rotation item with the currently shared symmetric secret, publish the new sender public key in the rotation header, and wrap a fresh symmetric secret for that contact using the contact's existing RSA public key. Preserve the existing message envelope, ordering, authentication, Outbox/Inbox, and atomic state-commit rules.
- The receiving contact uses its existing private key to unwrap the new symmetric secret, authenticates/decrypts the rotation under the old shared secret, and adopts the new public key and symmetric state through the existing rotation transition.
- Do not assume the old source device's private RSA key is required by the peer to accept the new rotation. However, retain and transfer any old local private keys still needed for unfinished operations until those operations are safely resolved.
- Obtain a new OneSignal subscription/target on the target device. Register it through the existing Render path, then issue and deliver the appropriate fresh push permissions to each contact using the existing typed `permissions` item and current signing/verification boundaries. Distinguish permissions we store to push a peer from permissions a peer stores to push this device.
- Re-establish or refresh the Supabase Auth session for the same account. Do not copy a stale access token as a substitute for authentication.

The existing protocol's per-contact roles, sequence state, and Outbox/Inbox ordering must remain consistent throughout. If any contact has an unresolved rotation or pending message, the transfer procedure must explicitly preserve or safely finish that state rather than silently resetting it.

### Security properties and limitations

The intended guarantees are:

- A normal completed export disables the source installation's local identity state.
- A transfer activation can be finalized only once by the server, including under concurrent restore attempts.
- A second ordinary attempt to restore the same transfer file is rejected after successful activation.
- The server stores activation metadata/verifiers only, not the user's exported cryptographic identity package.
- The normal restore process rotates pairwise keys and refreshes device-specific push registration.

These guarantees do **not** prove that only one copy of an identity exists in the world. A user or attacker who deliberately duplicates the original browser profile or export file before invalidation, extracts secrets, patches the client, or bypasses server activation may create a clone or continue operating a copied installation. Server-side single-use activation raises the bar against accidental reuse; it is not remote attestation and cannot make a maliciously copied client state cryptographically impossible.

The design must also decide what happens if the old device comes back online after transfer, if the transfer file is copied before activation, if activation expires, if the target is lost mid-restore, and if a contact is offline during post-restore rotation. Do not claim that deleting local browser records can erase copies, backups, or data already extracted elsewhere.

### Open design work before implementation

Before implementation, inspect the current IndexedDB schema and trace every read/write path for Pairwise keys, contact metadata, Inbox cursor, sender/inner sequences, Outbox retries, pending rotations, Auth session recovery, and push permissions. Then specify:

- The exact export manifest and the minimal complete set of records/fields.
- Package encryption, integrity, versioning, and user recovery requirements.
- The source-side all-tabs/worker shutdown and invalidation sequence, including download failure behavior.
- The server-side transfer record and atomic reserve/finalize/consume state machine, including expiry, retries, concurrent claims, and crash recovery.
- The exact same-account Supabase Auth recovery procedure.
- The per-contact rotation and push-permission refresh ordering, including offline contacts and partially completed restores.
- Regression and integration tests for duplicate restore, concurrent restore, source-device reuse, interrupted export/download, interrupted activation, pending Outbox/rotation, and successful multi-contact restore.

No implementation, protocol change, database/IndexedDB change, migration, SQL/RPC/Edge Function change, Render change, or deployment is authorized by this proposal alone. The current Pairwise v2 behavior remains authoritative until the design is reviewed and implementation is explicitly requested.

## Planned follow-ups

- **Firefox video-transceiver investigation:** determine why an incoming-call negotiation in Firefox diagnostics showed two video transceiver entries (`mid=pending` and `mid=1`) while Chrome showed one. Trace transceiver creation, `setRemoteDescription()`, and transceiver binding to establish whether this is an accidental duplicate/extra transceiver or has another legitimate cause. Check the relationship to available camera devices, but do not assume that multiple cameras should create multiple WebRTC transceivers. Confirm the cause before changing call setup or video-stage behavior.
- **Browser-level latency verification:** verify on Firefox and Chrome that unrelated UI actions remain responsive while Render is unavailable; the implementation changes are already covered by regression tests.

## Local microphone level diagnostics

When the existing audio-diagnostics mode is enabled, VoiceLink measures the physical local microphone stream with a Web Audio analyser before it enters the WebRTC sender. Every five-second media-statistics record includes a `local-mic` measurement with RMS and peak levels in dBFS, an approximate zero-crossing frequency, and clipping sample count. This distinguishes a granted/live microphone track that actually contains voice from a track that is live but delivering silence. The measurement is diagnostic-only: it does not alter the captured stream, sender track, gain, or call audio path. No raw audio samples are stored or transmitted; only aggregate measurements are written to the existing diagnostic log.


## Contact-import failure diagnostics

- Add Contact logs a start/completion/failure event for local reads, invitation preview/redemption, issued-invitation persistence, local contact save, profile-name persistence, PAIRWISE_CONTACT_LINKED enqueue, and contact-list refresh.
- Failure events include exact phase, exception name/message, optional error code, HTTP status, and cause message. Invitation tokens and SHA-256 fingerprints are redacted. Diagnostic logging is best-effort.
- The generic Add Contact UI error remains unchanged. Existing diagnostics identify whether the failure occurred during local IndexedDB save, first encrypted link enqueue, or a later step. No database objects, migrations, RPCs, Edge Functions, or data cleanup are introduced.
