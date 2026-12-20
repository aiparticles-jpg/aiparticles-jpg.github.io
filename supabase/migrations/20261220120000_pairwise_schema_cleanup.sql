-- Remove the legacy UUID messaging/invitation schema after pairwise cutover.
-- Preserve contact relationships by moving them into the private pairwise schema.
-- New invitation hashes live only in pairwise_invitation_bindings.

begin;

-- The old public.links relation is the data backing for already-migrated pairwise
-- contacts. Move it without changing its rows or canonical pair keys.
alter table public.links set schema private;
alter table private.links rename to pairwise_contacts;
alter table private.pairwise_contacts rename constraint links_pair_pk to pairwise_contacts_pair_pk;
alter table private.pairwise_contacts rename constraint links_distinct_users to pairwise_contacts_distinct_users;
alter table private.pairwise_contacts rename constraint links_user_a_fkey to pairwise_contacts_user_a_fkey;
alter table private.pairwise_contacts rename constraint links_user_b_fkey to pairwise_contacts_user_b_fkey;
alter table private.pairwise_contacts enable row level security;
revoke all on table private.pairwise_contacts from public, anon, authenticated;
comment on table private.pairwise_contacts is
  'Canonical server-only pair relationships for the pairwise surrogate identity protocol. Client-facing RPCs expose only viewer-specific surrogates.';

-- Rewrite every remaining PL/pgSQL function that resolved contacts through the
-- old public.links name. This includes the active v2 contacts, inbox, push and
-- local-contact migration RPCs. Their signatures and grants remain unchanged.
do $rewrite$
declare
  v_function record;
  v_definition text;
begin
  for v_function in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private')
      and p.prokind = 'f'
      and pg_get_functiondef(p.oid) like '%public.links%'
  loop
    v_definition := pg_get_functiondef(v_function.oid);
    v_definition := replace(v_definition, 'public.links', 'private.pairwise_contacts');
    execute v_definition;
  end loop;
end;
$rewrite$;

-- Pairwise invitations are now stored solely in the private binding table.
-- Legacy public.invitations tokens have no corresponding binding and therefore
-- cannot be redeemed by this RPC.
create or replace function public.create_pairwise_invitation_v2()
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner_id uuid := auth.uid();
  v_invitation_id text;
  v_token_hash bytea;
begin
  if v_owner_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from private.device_registrations d where d.user_id = v_owner_id
  ) then
    raise exception 'device_registration_required' using errcode = '42501';
  end if;

  v_invitation_id := translate(
    rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='),
    '+/', '-_'
  );
  v_token_hash := extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256');

  insert into private.pairwise_invitation_bindings (token_hash, owner_id)
  values (v_token_hash, v_owner_id);

  return v_invitation_id;
end;
$function$;

create or replace function public.redeem_pairwise_invitation_v2(p_invitation_id text)
returns table (
  contact_surrogate text,
  conversation_context text,
  invitation_key_hash text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_redeemer_id uuid := auth.uid();
  v_owner_id uuid;
  v_token_hash bytea;
begin
  if v_redeemer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;
  if not exists (
    select 1 from private.device_registrations d where d.user_id = v_redeemer_id
  ) then
    raise exception 'device_registration_required' using errcode = '42501';
  end if;
  if p_invitation_id is null
     or length(p_invitation_id) <> 43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;

  v_token_hash := extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256');

  -- Atomic one-time claim. Old public.invitations rows are not consulted.
  update private.pairwise_invitation_bindings
  set redeemer_id = v_redeemer_id,
      redeemed_at = clock_timestamp()
  where token_hash = v_token_hash
    and redeemer_id is null
  returning owner_id into v_owner_id;

  if v_owner_id is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  if v_owner_id = v_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;

  insert into private.pairwise_contacts (user_a, user_b)
  values (least(v_owner_id, v_redeemer_id), greatest(v_owner_id, v_redeemer_id))
  on conflict (user_a, user_b) do nothing;

  return query
  select
    private.derive_pairwise_surrogate_v1(v_redeemer_id, v_owner_id),
    private.derive_conversation_context_v1(v_owner_id, v_redeemer_id),
    encode(v_token_hash, 'hex');
end;
$function$;

-- Remove obsolete UUID-era RPCs and the old inbox broadcast function.
drop function if exists public.create_invitation(text);
drop function if exists public.create_invitation_v1();
drop function if exists public.redeem_invitation_v1(text);
drop function if exists public.submit_message(jsonb, uuid, text);
drop function if exists public.get_pairwise_contacts_v1();
drop function if exists public.broadcast_message_to_inbox();

-- These tables contain only the old invitation and UUID-message protocol.
-- The new pairwise inbox and invitation bindings remain intact.
drop table public.invitations;
drop table public.messages;
drop table public.recipient_counters;

comment on table private.pairwise_invitation_bindings is
  'Server-only one-time pairwise invitation hashes and redeemed pair bindings. Legacy invitation tokens are never stored or accepted here.';

-- map_legacy_pairwise_contacts_v1 is intentionally retained as a narrow,
-- temporary bridge for any browser-local UUID contact records that still need
-- conversion. It now reads only private.pairwise_contacts and cannot redeem
-- legacy invitations or send legacy messages.

commit;
