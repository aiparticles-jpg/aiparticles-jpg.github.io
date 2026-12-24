begin;

-- The contact-linked signal is now an ordinary encrypted pairwise Inbox message.
drop trigger if exists pairwise_invitation_contact_linked_broadcast
  on private.pairwise_invitation_bindings;
drop function if exists private.broadcast_pairwise_contact_linked_v1();

-- The invitation hash lookup was reintroduced by the random-surrogate migration.
-- Local issued invitation secrets and the Inbox sender surrogate now resolve contacts.
drop function if exists public.get_pairwise_contacts_v2();
alter table private.pairwise_contacts
  drop constraint if exists pairwise_contacts_invitation_key_hash_format;
alter table private.pairwise_contacts
  drop column if exists invitation_key_hash;

-- Return only the metadata the redeemer needs to initialize a newly-created pair.
-- Existing pairs must keep their original local shared secret.
-- Remove the obsolete overload that accepted the raw invitation secret.
drop function if exists public.redeem_pairwise_invitation_for_service_v2(text, uuid, text);
drop function if exists public.redeem_pairwise_invitation_for_service_v2(text, uuid);
create function public.redeem_pairwise_invitation_for_service_v2(
  p_invitation_hash text,
  p_redeemer_id uuid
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
  if p_redeemer_id is null or p_invitation_hash is null or length(p_invitation_hash) <> 64
     or p_invitation_hash !~ ('^[0-9a-f]{64}' || chr(36)) then
    raise exception 'invalid_invitation_hash' using errcode = '22023';
  end if;

  v_hash := decode(p_invitation_hash, 'hex');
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

revoke all on function public.redeem_pairwise_invitation_for_service_v2(text, uuid)
  from public, anon, authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text, uuid)
  to service_role;

commit;
