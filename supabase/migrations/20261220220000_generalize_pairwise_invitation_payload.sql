-- Generalize the one-time invitation metadata into a bounded JSON envelope.
alter table private.pairwise_invitation_bindings
  add column invitation_payload jsonb;

update private.pairwise_invitation_bindings
set invitation_payload = jsonb_build_object(
  'push_subscription_ciphertext',
  owner_subscription_ciphertext
)
where owner_subscription_ciphertext is not null;

alter table private.pairwise_invitation_bindings
  drop column owner_subscription_ciphertext,
  alter column invitation_payload set default '{}'::jsonb,
  alter column invitation_payload set not null,
  add constraint pairwise_invitation_payload_object_check
    check (jsonb_typeof(invitation_payload) = 'object'),
  add constraint pairwise_invitation_payload_size_check
    check (char_length(invitation_payload::text) <= 128);

drop function if exists public.create_pairwise_invitation_with_push_v1(uuid,text);
drop function if exists public.create_pairwise_invitation_with_push_v1(text);

drop function if exists public.create_pairwise_invitation_with_payload_v1(uuid,jsonb);
create function public.create_pairwise_invitation_with_payload_v1(
  p_owner_id uuid,
  p_invitation_hash text,
  p_invitation_payload jsonb default '{}'::jsonb
)
returns text
language plpgsql security definer set search_path=''
as $function$
begin
  if p_owner_id is null then
    raise exception 'owner_required' using errcode='22023';
  end if;
  if p_invitation_hash is null or p_invitation_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_invitation_hash' using errcode='22023';
  end if;
  if p_invitation_payload is null
     or jsonb_typeof(p_invitation_payload) <> 'object'
     or char_length(p_invitation_payload::text) > 128 then
    raise exception 'invalid_invitation_payload' using errcode='22023';
  end if;
  if p_invitation_payload ? 'push_subscription_ciphertext' and
     (jsonb_typeof(p_invitation_payload->'push_subscription_ciphertext') <> 'string'
      or (p_invitation_payload->>'push_subscription_ciphertext') !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$') then
    raise exception 'invalid_push_subscription_ciphertext' using errcode='22023';
  end if;
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
  values(decode(p_invitation_hash,'hex'),p_owner_id,p_invitation_payload);
  return p_invitation_hash;
end;
$function$;
revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid,text,jsonb) to service_role;

drop function if exists public.redeem_pairwise_invitation_for_service_v1(text,uuid);
create function public.redeem_pairwise_invitation_for_service_v2(p_invitation_id text,p_redeemer_id uuid)
returns table(
  owner_id uuid,
  contact_surrogate text,
  redeemer_surrogate_for_owner text,
  invitation_payload jsonb
)
language plpgsql security definer set search_path=''
as $function$
declare
  v_owner uuid;
  v_hash bytea;
  v_payload jsonb;
  v_pair private.pairwise_contacts%rowtype;
  v_surrogate_a text;
  v_surrogate_b text;
begin
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode='22023';
  end if;
  v_hash:=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  select b.owner_id,b.invitation_payload into v_owner,v_payload
    from private.pairwise_invitation_bindings b
    where b.token_hash=v_hash for update;
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode='P0001';
  end if;
  if v_owner=p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode='22023';
  end if;
  if exists(
    select 1 from private.pairwise_contacts l
    where l.user_a=least(v_owner,p_redeemer_id)
      and l.user_b=greatest(v_owner,p_redeemer_id)
  ) then
    raise exception 'pairwise_contact_already_exists' using errcode='23505';
  end if;
  delete from private.pairwise_invitation_bindings b where b.token_hash=v_hash;
  if not found then
    raise exception 'invitation_invalid_or_already_used' using errcode='P0001';
  end if;
  v_surrogate_a:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:a:'||p_invitation_id,'UTF8'),'sha256'),'hex');
  v_surrogate_b:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:b:'||p_invitation_id,'UTF8'),'sha256'),'hex');
  insert into private.pairwise_contacts(user_a,user_b,user_a_surrogate_for_b,user_b_surrogate_for_a)
  values(least(v_owner,p_redeemer_id),greatest(v_owner,p_redeemer_id),v_surrogate_a,v_surrogate_b)
  returning * into v_pair;
  return query select
    v_owner,
    case when p_redeemer_id=v_pair.user_a then v_pair.user_b_surrogate_for_a else v_pair.user_a_surrogate_for_b end,
    case when v_owner=v_pair.user_a then v_pair.user_b_surrogate_for_a else v_pair.user_a_surrogate_for_b end,
    v_payload;
end;
$function$;
revoke all on function public.redeem_pairwise_invitation_for_service_v2(text,uuid) from public,anon,authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text,uuid) to service_role;
