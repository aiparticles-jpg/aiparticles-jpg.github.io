# Pairwise Inbox v2 — SQL contract draft

**Branch:** pairwise-active-protocol-v1  
**Status:** design rationale for the executable branch migration at supabase/migrations/20261218234034_pairwise_inbox_v2.sql. The migration is tested on PostgreSQL 17 in CI; it is not applied to Supabase.  
**Live project inspection:** 2026-12-19, read-only.

## 1. Why a new inbox table is mandatory

The live public.messages table is recipient-RLS protected, but each returned row still includes sender_id and recipient_id. Its live AFTER INSERT trigger messages_broadcast_insert calls public.broadcast_message_to_inbox(), which invokes realtime.broadcast_changes() with the complete NEW row. This exposes the peer UUID in both durable fetch results and Realtime payloads. RLS cannot hide individual columns.

The v2 path must therefore use a separate private table. The trigger must construct a sanitized JSON payload and call realtime.send(), never broadcast_changes(NEW, OLD).

Verified live signature:
- realtime.send(payload jsonb, event text, topic text, private boolean) returns void.
- realtime.broadcast_changes(topic_name text, event_name text, operation text, table_name text, table_schema text, new record, old record, level text) returns void.

Supabase docs: https://supabase.com/docs/guides/realtime/broadcast

## 2. Proposed private storage

Draft schema, subject to SQL review:

- private.pairwise_recipient_counters
  - recipient_id uuid primary key references auth.users(id) on delete cascade
  - last_seq bigint not null default 0 check (last_seq >= 0)

- private.pairwise_inbox_messages
  - message_id bigint generated always as identity primary key
  - sender_id uuid not null references auth.users(id) on delete cascade
  - recipient_id uuid not null references auth.users(id) on delete cascade
  - sender_surrogate text not null check (64 lowercase hex)
  - conversation_context text not null check (64 lowercase hex)
  - sender_seq bigint not null check (sender_seq > 0)
  - recipient_seq bigint not null check (recipient_seq > 0)
  - payload jsonb not null check (jsonb_typeof(payload) = 'object')
  - created_at timestamptz not null default clock_timestamp()
  - unique (sender_id, recipient_id, sender_seq)
  - unique (recipient_id, recipient_seq)

Enable RLS and revoke all direct privileges from public, anon, and authenticated. Do not expose this table through the Data API. All reads/writes go through narrow SECURITY DEFINER RPCs in public, with auth.uid() checks and fixed search_path.

Real UUIDs exist only in this private table and inside server-side function execution. They are not included in any returned row or Broadcast payload.

## 3. Submit contract

Proposed RPC:
public.submit_pairwise_message_v1(
  p_contact_surrogate text,
  p_conversation_context text,
  p_sender_seq bigint,
  p_payload jsonb
)
returns (message_id bigint, recipient_seq bigint, created_at timestamptz)

Required behavior:

1. Require auth.uid() and an anonymous Auth JWT.
2. Validate the contact surrogate and context as 64 lowercase hex; sender_seq must be a positive bigint; payload must be an object and within a strict byte-size limit.
3. Resolve the peer only by matching the caller-specific HMAC surrogate against public.links. Never accept a recipient UUID or Subscription ID from the browser.
4. Derive the canonical conversation_context and recipient-view sender surrogate on the server. Reject a mismatched supplied context.
5. Lock the canonical public.links pair row FOR UPDATE before checking idempotency. This serializes duplicate sends for the same pair and avoids consuming a recipient_seq on a duplicate retry.
6. If (sender_id, recipient_id, sender_seq) already exists, return the original message_id/recipient_seq/created_at only when the payload and context match exactly. If they differ, raise a generic idempotency conflict.
7. Otherwise increment the recipient's private counter transactionally and insert the encrypted envelope. Return only message_id, recipient_seq, created_at; never return peer UUID.
8. No client-supplied metadata may override sender identity; sender_id always comes from auth.uid().

The browser continues to keep its own local outbox keyed by its viewer-specific contact surrogate. sender_seq is the per-direction message sequence and is part of the idempotency contract.

## 4. Sanitized Realtime trigger

Proposed trigger function:
private.broadcast_pairwise_inbox_message_v1()

On insert, call:

realtime.send(
  jsonb_build_object(
    'record', jsonb_build_object(
      'message_id', NEW.message_id,
      'recipient_seq', NEW.recipient_seq,
      'sender_surrogate', NEW.sender_surrogate,
      'conversation_context', NEW.conversation_context,
      'sender_seq', NEW.sender_seq,
      'payload', NEW.payload,
      'created_at', NEW.created_at
    )
  ),
  'INSERT',
  'inbox:' || NEW.recipient_id::text,
  true
)

Important:
- Do not include NEW.sender_id or NEW.recipient_id.
- Do not call realtime.broadcast_changes() on the private row because it serializes the full record.
- The topic uses the recipient's own Auth UUID; the recipient already knows its own UUID. The peer UUID is absent from the payload.
- Existing realtime_read_own_inbox_topic policy already authorizes only inbox:<auth.uid()> for authenticated clients. Confirm that it remains valid for the private Broadcast event.
- Keep the existing public.messages trigger and v1 inbox untouched until full active-app cutover.

## 5. Durable fetch contract

Proposed RPC:
public.fetch_pairwise_inbox_v1(p_after_recipient_seq bigint, p_limit integer)

Returns only:
- message_id
- recipient_seq
- sender_surrogate
- conversation_context
- sender_seq
- encrypted payload
- created_at

It must select only rows where recipient_id = auth.uid(), order by recipient_seq ascending, and cap page size. It must never return sender_id or recipient_id.

Proposed cursor RPC:
public.get_pairwise_inbox_cursor_v1()
returns the current recipient counter for auth.uid() only.

Realtime is a wake-up/low-latency path. Durable fetch remains authoritative for missed events, tab recovery, and cursor replay. Supabase Broadcast messages are not the durable inbox; their retention window is limited.

## 6. Pairwise contact metadata required by calls

The existing get_pairwise_contacts_v1 returns only contact_surrogate and conversation_context. Add a v2 RPC rather than changing v1 while the isolated test harness still depends on it:

public.get_pairwise_contacts_v2()
returns:
- contact_surrogate
- conversation_context
- local_is_canonical_a boolean

local_is_canonical_a is derived server-side from the existing canonical UUID ordering. The two participants receive complementary values. It reveals no UUID and gives call arbitration a shared deterministic role without comparing viewer-specific surrogates.

A separate one-time legacy mapping RPC accepts an ordered uuid[] of already-known peer IDs and returns one row per input: input_index, is_linked, contact_surrogate, conversation_context, and local_is_canonical_a. Unlinked contacts return is_linked=false and null metadata so the client can archive their local history without aborting the whole batch. The raw input UUIDs must never be echoed.

## 7. Security and correctness tests before any deployment

- Anonymous Auth required; non-anonymous and unauthenticated calls rejected.
- A caller cannot submit another contact's surrogate or a forged context.
- No peer UUID or Subscription ID appears in any RPC result, exception text, Broadcast payload, or durable fetch row.
- A direct SELECT against private.pairwise_inbox_messages fails for anon and authenticated.
- Topic policy allows only inbox:<auth.uid()>; another user's topic cannot be joined.
- Concurrent duplicate sender_seq requests produce one durable row and one recipient_seq; same sender_seq with different payload is rejected.
- Concurrent sends from two contacts to one recipient produce contiguous recipient_seq values with no commit-order inversion.
- Realtime send occurs in the same transaction as the durable insert; a rollback emits no Broadcast.
- Broadcast contains only sanitized fields and no raw UUID columns.
- Fetch pagination is strictly ordered and cursor recovery returns every committed row exactly once.
- Existing public.messages v1 behavior remains unchanged throughout branch development.

## 8. Open design checks before turning this draft into a migration

1. Confirm whether the current live trigger/function are tracked in any non-migration source; the five applied migration-history entries do not include the original inbox schema or this trigger.
2. **Passed:** live workflow 50413739045 verified realtime.send() on a private own-inbox topic, denied a cross-user inbox topic, confirmed no Auth UUID in the event payload, and cleaned the temporary Auth user and Broadcast row. No schema changes were made.
3. Define the v2 envelope format and authenticated associated data before freezing the RPC payload contract.
4. Decide how old unread v1 inbox rows and pending v1 outbox entries are drained and locally migrated before cutover.
5. Confirm payload byte-size and recipient_seq/idempotency constraints against current SharedWorker recovery logic.

No DDL has been applied to the live Supabase project.

## 9. Implementation/test status

- The SQL contract in this draft is implemented in the branch migration file.
- PostgreSQL 17 CI test run [50412457528](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50412457528) passed. This test harness stubs Auth, Realtime, and the existing pairwise derivation functions; it proves SQL syntax and the contract logic, not Supabase-hosted Realtime authorization.
- No production DDL was applied. The migration remains branch-only until the Realtime topic authorization and E2EE v2 envelope contract are validated.


## 10. Live Realtime primitive verification

- Workflow [50413739045](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50413739045) passed against the live Supabase project without applying DDL. A disposable anonymous user subscribed to inbox:<own UUID>, received a private realtime.send() event, and was denied access to a different inbox topic. The Broadcast payload contained no Auth UUID.
- The script deleted its temporary anonymous Auth user and Broadcast row. A read-only SQL query confirmed zero leftover rows for PAIRWISE_PRIVATE_BROADCAST_PROBE.
- Live realtime.send(jsonb,text,text,boolean) is SECURITY INVOKER, owned by supabase_realtime_admin; postgres has EXECUTE and INSERT privileges. The pairwise trigger must therefore remain SECURITY DEFINER and run as postgres.
- The existing realtime_read_own_inbox_topic policy authorizes only the own inbox topic. Realtime server-side topic filtering is separate from direct SQL SELECT on realtime.messages; the PostgreSQL test harness models the topic filter explicitly.

## 11. Invitation-to-pair key binding (implemented in branch migration)

The v2 E2EE client needs both participants to retain the same 256-bit invitation secret while neither the server nor the public contact list exposes that secret. The original v1 redemption deletes the invitation row and does not retain a link between the invitation hash and the created pair.

The branch migration therefore adds:

- `private.pairwise_invitation_bindings`: server-only rows keyed by SHA-256 invitation hash, with owner/redeemer UUIDs and timestamps. Direct client table privileges are revoked.
- `public.create_pairwise_invitation_v2()`: creates the one-time invitation and stores the hash-to-owner binding.
- `public.redeem_pairwise_invitation_v2(text)`: atomically consumes the invitation, binds its hash to the canonical pair, creates the link, and returns the redeemer-view surrogate/context plus the non-secret hash.
- `public.get_pairwise_contacts_v2()` now also returns the latest redeemed invitation hash for each linked pair. Both participants receive the same hash; neither receives the raw invitation secret or peer UUID.

The browser retains the raw secret locally on invitation creation/redemption and matches it to the returned SHA-256 hash. PostgreSQL 17 contract test workflow [50470352002](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470352002) passed. This SQL remains branch-only and is not applied to live Supabase.

- Additional security assertions now verify that authenticated/anon cannot directly SELECT the invitation binding table and that a redeemed invitation cannot be replayed. PostgreSQL 17 workflow [50470660106](https://github.com/aiparticles-jpg/aiparticles-jpg.github.io/actions/runs/50470660106) passed.
