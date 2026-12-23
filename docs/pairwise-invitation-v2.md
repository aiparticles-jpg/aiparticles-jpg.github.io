# Pairwise invitation v2

This is the current invitation contract. It starts from an empty pairwise data set; it does not migrate or preserve legacy invitation records.

## URL package

The URL fragment contains `contact=<base64url(JSON)>`. The decoded JSON has exactly these fields:

- `version`: invitation package format version.
- `invitation_id`: random 256-bit Base64URL secret (43 characters).
- `display_name`: optional display name.

The URL does not contain the creator public key, push subscription data, or the database ciphertext.

## Database record

`private.pairwise_invitation_bindings` stores the operational fields:

- `token_hash`: SHA-256 digest of `invitation_id`.
- `owner_id`: authenticated creator's Supabase user ID.
- `created_at`: server-side record creation time.
- `invitation_payload`: JSONB wrapper containing only `ciphertext`.

The stored payload shape is:

```json
{ "ciphertext": "v1.<base64url IV>.<base64url AEAD ciphertext>" }
```

No plaintext invitation payload fields are stored in the database.

## Decrypted payload

The single ciphertext decrypts to one JSON object containing:

- `creator_public_key`: creator's RSA public key.
- `push_subscription_ciphertext`: optional OneSignal subscription ID encrypted separately with the server push-permission key.

The whole object is encrypted together with AES-256-GCM. Its key is derived from the raw 256-bit `invitation_id` using HKDF-SHA-256. The derivation uses the invitation-payload-specific salt and info labels; AES-GCM additional authenticated data includes the protocol purpose and the exact invitation ID. The ciphertext format is `v1.<base64url IV>.<base64url ciphertext>`.

The nested push ciphertext remains opaque to the browser. Only the trusted Supabase Edge Function (and the existing Render push service) can decrypt the subscription ID with the service key.

## Create and redeem

1. The browser creates the random invitation ID and creator RSA key pair.
2. The create Edge Function authenticates the anonymous owner, optionally encrypts the OneSignal subscription ID with the service key, constructs the complete payload, and encrypts the entire payload using the invitation-derived key.
3. The database receives the invitation ID only as input for hashing and stores only the single ciphertext wrapper in `invitation_payload`.
4. During preview, the Edge Function returns the stored ciphertext. The browser decrypts and validates the complete payload before requesting redemption.
5. The redemption request includes the exact ciphertext the browser authenticated. The Edge Function also decrypts the full payload for server-side push handling.
6. The redemption SQL function locks the invitation row, verifies that the stored ciphertext exactly matches the previewed ciphertext, creates or reuses the pair, and deletes the one-time invitation in the same transaction.

This prevents a database-only attacker from substituting a different creator public key or changing other payload fields without failing AEAD authentication. The exact-ciphertext comparison also prevents the stored payload from being swapped between preview and atomic redemption.

## Direct database setup

`supabase/manual/pairwise_invitation_payload.sql` updates the existing empty schema's payload size constraint and replaces the existing invitation RPC definitions in place. It is a direct schema setup script, not a data migration and not a new migration-history entry.
