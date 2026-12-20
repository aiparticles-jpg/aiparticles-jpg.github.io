# VoiceLink identity model

> **Historical UUID-era reference — superseded for active invitations and contacts (2026-12-20).** The package examples and UUID-keyed contact migration below describe the earlier protocol. The active pairwise invitation contains only `version`, `invitation_id`, and optional `display_name`; it must not contain a Supabase `user_id` or OneSignal Subscription ID. See [the current invitation/push architecture](docs/plans/INVITATION-PACKAGE-REDESIGN.md).

## Canonical user identity

The only participant `user_id` is the Supabase Anonymous Auth UUID. It is assigned by Supabase and is used for contact keys, inbox routing, signaling, push sender identity, and conversation ownership. The former client-generated 64-character hexadecimal VoiceLink identity is no longer created or used.

## Invitation package

The current invitation format is `2026-12-03T00:00:00Z` and contains only:

```json
{
  "version": "2026-12-03T00:00:00Z",
  "user_id": "<Supabase Auth UUID>",
  "push_subscription_id": "<optional OneSignal subscription ID>",
  "invitation_id": "<43-character Base64URL value representing 32 random bytes>",
  "display_name": "<optional>"
}
```

The same raw `invitation_id` is used as the initial E2EE shared key and as the one-time Supabase invitation bearer token. PostgreSQL stores only its SHA-256 hash and atomically deletes the invitation on redemption. There is no separate `supabase_user_id`, `supabase_invitation_id`, or `invitation_secret` in the package.

## Local-only contact metadata

- `grant_id` is the stable local activation-grant key. It is initialized from the invitation's `invitation_id` and remains unchanged when the E2EE key rotates. It is never included in the invitation package.
- `invitation_id` stores the current 256-bit E2EE key. It changes during the existing RSA-OAEP key-rotation flow.
- `shared_secret_created_at` is local-only and is refreshed after key rotation. It is not sent in the invitation or contact-acceptance message.
- `previous_secret` and `pending_secret` remain local rotation state.

## Existing local data migration

On startup, after Supabase Auth is ready, the app atomically migrates existing contacts:
- contact `user_id` becomes the saved `supabase_user_id`;
- current key `invitation_secret` becomes `invitation_id`;
- old stable invitation ID becomes local `grant_id`;
- activation records, conversation entries, and call-history references are remapped to Supabase UUIDs;
- obsolete duplicate Supabase fields and the old local identity record are removed.

The migration aborts without committing if a contact has no Supabase UUID or no valid 256-bit key. It does not invent identities or keys.

## Push and signaling

The push backend validates `user_id` as a UUID. Existing-contact inbox messages use Supabase UUIDs directly for sender and recipient routing. The signaling payload keeps the stable local grant identifier in its existing `invitation_id` field, while AES-GCM encryption uses the contact's current `invitation_id` key.
