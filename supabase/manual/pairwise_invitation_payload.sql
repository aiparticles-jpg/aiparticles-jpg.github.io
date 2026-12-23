-- Direct schema/function update for the clean pairwise invitation model.
-- Apply once with the Supabase SQL editor or execute_sql; this is not a data migration.
-- No invitation rows are copied or transformed.

begin;

alter table private.pairwise_invitation_bindings
  drop constraint pairwise_invitation_payload_size_check,
  add constraint pairwise_invitation_payload_size_check
    check (char_length(invitation_payload::text) <= 16384);

create or replace function public.create_pairwise_invitation_with_payload_v1(
  p_owner_id uuid,
  p_invitation_payload jsonb default '{}'::jsonb
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_invitation_id text;
  v_ciphertext text;
begin
  if p_owner_id is null then
    raise exception 'owner_required' using errcode = '22023';
  end if;

  if p_invitation_payload is null
     or jsonb_typeof(p_invitation_payload) <> 'object'
     or char_length(p_invitation_payload::text) > 16384
     or not (p_invitation_payload ?& array['invitation_id','ciphertext'])
     or (select count(*) from jsonb_object_keys(p_invitation_payload)) <> 2 then
    raise exception 'invalid_invitation_payload' using errcode = '22023';
  end if;

  v_invitation_id := p_invitation_payload->>'invitation_id';
  v_ciphertext := p_invitation_payload->>'ciphertext';

  if v_invitation_id is null
     or v_invitation_id !~ '^[A-Za-z0-9_-]{43}$'
     or v_ciphertext is null
     or v_ciphertext !~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{100,8192}$' then
    raise exception 'invalid_invitation_payload' using errcode = '22023';
  end if;

  insert into private.pairwise_invitation_bindings(token_hash, owner_id, invitation_payload)
  values (
    extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256'),
    p_owner_id,
    jsonb_build_object('ciphertext', v_ciphertext)
  );

  return v_invitation_id;
end;
$function$;

revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid,jsonb)
  from public, anon, authenticated;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid,jsonb)
  to service_role;

drop function if exists public.redeem_pairwise_invitation_for_service_v2(text,uuid);

create function public.redeem_pairwise_invitation_for_service_v2(
  p_invitation_id text,
  p_redeemer_id uuid,
  p_expected_payload_ciphertext text
)
returns table(
  owner_id uuid,
  contact_surrogate text,
  redeemer_surrogate_for_owner text,
  invitation_payload jsonb,
  pair_created boolean,
  local_is_canonical_a boolean
)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_owner uuid;
  v_hash bytea;
  v_payload jsonb;
  v_pair private.pairwise_contacts%rowtype;
  v_surrogate_a text;
  v_surrogate_b text;
  v_actual_redeemer_surrogate text;
  v_pair_created boolean := false;
begin
  if p_redeemer_id is null
     or p_invitation_id is null
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$'
     or p_expected_payload_ciphertext is null
     or p_expected_payload_ciphertext !~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]{100,8192}$' then
    raise exception 'invalid_invitation' using errcode = '22023';
  end if;

  v_hash := extensions.digest(convert_to(p_invitation_id, 'UTF8'), 'sha256');

  select b.owner_id, b.invitation_payload
    into v_owner, v_payload
  from private.pairwise_invitation_bindings b
  where b.token_hash = v_hash
  for update;

  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;
  if v_owner = p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode = '22023';
  end if;

  if jsonb_typeof(v_payload) <> 'object'
     or (select count(*) from jsonb_object_keys(v_payload)) <> 1
     or v_payload->>'ciphertext' is distinct from p_expected_payload_ciphertext then
    raise exception 'pairwise_invitation_payload_changed' using errcode = 'P0001';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(
      least(v_owner, p_redeemer_id)::text || ':' || greatest(v_owner, p_redeemer_id)::text,
      0
    )
  );

  select * into v_pair
  from private.pairwise_contacts p
  where p.user_a = least(v_owner, p_redeemer_id)
    and p.user_b = greatest(v_owner, p_redeemer_id)
  for update;

  if not found then
    v_surrogate_a := encode(extensions.gen_random_bytes(8), 'hex');
    v_surrogate_b := encode(extensions.gen_random_bytes(8), 'hex');
    insert into private.pairwise_contacts(
      user_a, user_b, user_a_surrogate_for_b, user_b_surrogate_for_a
    ) values (
      least(v_owner, p_redeemer_id),
      greatest(v_owner, p_redeemer_id),
      v_surrogate_a,
      v_surrogate_b
    )
    returning * into v_pair;
    v_pair_created := true;
  end if;

  v_actual_redeemer_surrogate := case
    when v_owner = v_pair.user_a then v_pair.user_b_surrogate_for_a
    else v_pair.user_a_surrogate_for_b
  end;

  delete from private.pairwise_invitation_bindings b
  where b.token_hash = v_hash;
  if not found then
    raise exception 'invitation_invalid_or_already_used' using errcode = 'P0001';
  end if;

  return query select
    v_owner,
    case when p_redeemer_id = v_pair.user_a
      then v_pair.user_b_surrogate_for_a
      else v_pair.user_a_surrogate_for_b
    end,
    v_actual_redeemer_surrogate,
    v_payload,
    v_pair_created,
    (p_redeemer_id = v_pair.user_a);
end;
$function$;

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text,uuid,text)
  from public, anon, authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text,uuid,text)
  to service_role;

commit;
