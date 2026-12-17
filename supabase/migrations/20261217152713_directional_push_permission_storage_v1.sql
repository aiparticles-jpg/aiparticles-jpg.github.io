-- Store permanent directional push permissions as opaque AEAD ciphertexts.
-- Encryption/decryption is performed by the trusted Supabase Edge Function and Render service.
create table if not exists private.push_permissions (
  sender_id uuid not null references auth.users(id) on delete cascade,
  recipient_id uuid not null references auth.users(id) on delete cascade,
  permission_ciphertext text not null
    check (length(permission_ciphertext) between 32 and 4096),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  constraint push_permissions_distinct_users check (sender_id <> recipient_id),
  constraint push_permissions_pair_pk primary key (sender_id, recipient_id)
);
alter table private.push_permissions enable row level security;
revoke all on table private.push_permissions from public, anon, authenticated;

-- Independent AES-256-GCM key for Supabase Edge Function <-> Render permissions.
do $block$
begin
  if not exists (
    select 1 from vault.decrypted_secrets
    where name = 'voicelink-push-permission-aes256gcm-v1'
  ) then
    perform vault.create_secret(
      encode(extensions.gen_random_bytes(32), 'hex'),
      'voicelink-push-permission-aes256gcm-v1',
      'Shared server-only AES-256-GCM key for VoiceLink directional push permissions; use only in Supabase Edge Functions and Render.'
    );
  end if;
end;
$block$;

-- Service-role-only key retrieval. Never grant this function to authenticated users.
create or replace function public.get_push_permission_key_for_service_v1()
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_secret text;
begin
  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'voicelink-push-permission-aes256gcm-v1'
  limit 1;

  if v_secret is null or v_secret !~ '^[0-9a-f]{64}$' then
    raise exception 'push_permission_key_unavailable' using errcode = '55000';
  end if;
  return v_secret;
end;
$function$;

-- Resolves a caller-specific surrogate to server-only routing material.
create or replace function public.get_push_permission_pair_material_v1(
  p_viewer_id uuid,
  p_contact_surrogate text
)
returns table (
  viewer_id uuid,
  peer_id uuid,
  viewer_subscription_id uuid,
  peer_subscription_id uuid,
  sender_surrogate_for_peer text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_count integer;
begin
  if p_viewer_id is null or p_contact_surrogate is null
     or p_contact_surrogate !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_pairwise_permission_lookup' using errcode = '22023';
  end if;

  select count(*) into v_count
  from public.links l
  where (l.user_a = p_viewer_id or l.user_b = p_viewer_id)
    and private.derive_pairwise_surrogate_v1(
      p_viewer_id,
      case when l.user_a = p_viewer_id then l.user_b else l.user_a end
    ) = p_contact_surrogate;

  if v_count <> 1 then
    raise exception 'pairwise_contact_not_found_or_ambiguous' using errcode = 'P0002';
  end if;

  return query
  select
    p_viewer_id,
    peer.user_id,
    viewer_device.subscription_id,
    peer_device.subscription_id,
    private.derive_pairwise_surrogate_v1(peer.user_id, p_viewer_id)
  from (
    select case when l.user_a = p_viewer_id then l.user_b else l.user_a end as user_id
    from public.links l
    where (l.user_a = p_viewer_id or l.user_b = p_viewer_id)
      and private.derive_pairwise_surrogate_v1(
        p_viewer_id,
        case when l.user_a = p_viewer_id then l.user_b else l.user_a end
      ) = p_contact_surrogate
  ) peer
  join private.device_registrations viewer_device on viewer_device.user_id = p_viewer_id
  join private.device_registrations peer_device on peer_device.user_id = peer.user_id;
end;
$function$;

-- Store the two directions together after the Edge Function has AEAD-encrypted them.
create or replace function public.store_pair_push_permissions_v1(
  p_viewer_id uuid,
  p_contact_surrogate text,
  p_viewer_to_peer text,
  p_peer_to_viewer text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_material record;
begin
  if p_viewer_to_peer is null or length(p_viewer_to_peer) > 4096
     or p_viewer_to_peer !~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
     or p_peer_to_viewer is null or length(p_peer_to_viewer) > 4096
     or p_peer_to_viewer !~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' then
    raise exception 'invalid_encrypted_push_permission' using errcode = '22023';
  end if;

  select * into v_material
  from public.get_push_permission_pair_material_v1(p_viewer_id, p_contact_surrogate);

  insert into private.push_permissions(sender_id, recipient_id, permission_ciphertext)
  values
    (v_material.viewer_id, v_material.peer_id, p_viewer_to_peer),
    (v_material.peer_id, v_material.viewer_id, p_peer_to_viewer)
  on conflict (sender_id, recipient_id) do update
    set permission_ciphertext = excluded.permission_ciphertext,
        updated_at = clock_timestamp();

  return jsonb_build_object('ok', true, 'stored', true);
end;
$function$;

-- Browser-facing list: only the caller's own directional permissions and own contact surrogates.
create or replace function public.get_my_push_permissions_v1()
returns table (
  contact_surrogate text,
  permission_ciphertext text
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_viewer_id uuid := auth.uid();
begin
  if v_viewer_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;

  return query
  select
    private.derive_pairwise_surrogate_v1(v_viewer_id, p.recipient_id),
    p.permission_ciphertext
  from private.push_permissions p
  where p.sender_id = v_viewer_id
    and exists (
      select 1 from public.links l
      where (l.user_a = v_viewer_id and l.user_b = p.recipient_id)
         or (l.user_b = v_viewer_id and l.user_a = p.recipient_id)
    )
  order by 1;
end;
$function$;

revoke all on function public.get_push_permission_key_for_service_v1() from public, anon, authenticated;
revoke all on function public.get_push_permission_pair_material_v1(uuid, text) from public, anon, authenticated;
revoke all on function public.store_pair_push_permissions_v1(uuid, text, text, text) from public, anon, authenticated;
grant execute on function public.get_push_permission_key_for_service_v1() to service_role;
grant execute on function public.get_push_permission_pair_material_v1(uuid, text) to service_role;
grant execute on function public.store_pair_push_permissions_v1(uuid, text, text, text) to service_role;

revoke all on function public.get_my_push_permissions_v1() from public, anon, authenticated;
grant execute on function public.get_my_push_permissions_v1() to authenticated;

comment on table private.push_permissions is
  'Permanent opaque directional push permissions; ciphertext is AES-256-GCM protected for Render and never contains plaintext recipient routing data in client-visible responses.';
