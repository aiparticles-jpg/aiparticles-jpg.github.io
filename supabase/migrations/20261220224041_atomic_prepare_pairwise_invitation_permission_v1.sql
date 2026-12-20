drop function public.get_pairwise_invitation_payload_for_service_v1(text,uuid);
create function public.get_pairwise_invitation_payload_for_service_v1(
  p_invitation_id text,
  p_redeemer_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_payload jsonb;
  v_redeemer_surrogate text;
  v_surrogate_a text;
  v_surrogate_b text;
begin
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode='22023';
  end if;
  select b.owner_id,b.invitation_payload into v_owner,v_payload
    from private.pairwise_invitation_bindings b
    where b.token_hash=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  if v_owner is null then
    raise exception 'invitation_invalid_or_already_used' using errcode='P0001';
  end if;
  if v_owner=p_redeemer_id then
    raise exception 'cannot_redeem_own_invitation' using errcode='22023';
  end if;
  select case when v_owner=p.user_a then p.user_b_surrogate_for_a else p.user_a_surrogate_for_b end
    into v_redeemer_surrogate
    from private.pairwise_contacts p
    where p.user_a=least(v_owner,p_redeemer_id) and p.user_b=greatest(v_owner,p_redeemer_id);
  if v_redeemer_surrogate is null then
    v_surrogate_a:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:a:'||p_invitation_id,'UTF8'),'sha256'),'hex');
    v_surrogate_b:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:b:'||p_invitation_id,'UTF8'),'sha256'),'hex');
    v_redeemer_surrogate:=case when v_owner<p_redeemer_id then v_surrogate_b else v_surrogate_a end;
  end if;
  return jsonb_build_object('invitation_payload',v_payload,'redeemer_surrogate_for_owner',v_redeemer_surrogate);
end;
$function$;
revoke all on function public.get_pairwise_invitation_payload_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.get_pairwise_invitation_payload_for_service_v1(text,uuid) to service_role;

drop function public.redeem_pairwise_invitation_for_service_v2(text,uuid);
create function public.redeem_pairwise_invitation_for_service_v2(
  p_invitation_id text,
  p_redeemer_id uuid,
  p_expected_redeemer_surrogate_for_owner text default null
)
returns table(owner_id uuid,contact_surrogate text,redeemer_surrogate_for_owner text,invitation_payload jsonb)
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner uuid;
  v_hash bytea;
  v_payload jsonb;
  v_pair private.pairwise_contacts%rowtype;
  v_surrogate_a text;
  v_surrogate_b text;
  v_actual_redeemer_surrogate text;
begin
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode='22023';
  end if;
  if p_expected_redeemer_surrogate_for_owner is not null
     and p_expected_redeemer_surrogate_for_owner !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_expected_pairwise_surrogate' using errcode='22023';
  end if;
  v_hash:=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  select b.owner_id,b.invitation_payload into v_owner,v_payload
    from private.pairwise_invitation_bindings b where b.token_hash=v_hash for update;
  if v_owner is null then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
  if v_owner=p_redeemer_id then raise exception 'cannot_redeem_own_invitation' using errcode='22023'; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    least(v_owner,p_redeemer_id)::text||':'||greatest(v_owner,p_redeemer_id)::text,0
  ));
  select * into v_pair from private.pairwise_contacts p
    where p.user_a=least(v_owner,p_redeemer_id) and p.user_b=greatest(v_owner,p_redeemer_id) for update;
  if not found then
    v_surrogate_a:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:a:'||p_invitation_id,'UTF8'),'sha256'),'hex');
    v_surrogate_b:=encode(extensions.digest(convert_to('voicelink:pairwise-contact:v1:b:'||p_invitation_id,'UTF8'),'sha256'),'hex');
    insert into private.pairwise_contacts(user_a,user_b,user_a_surrogate_for_b,user_b_surrogate_for_a)
    values(least(v_owner,p_redeemer_id),greatest(v_owner,p_redeemer_id),v_surrogate_a,v_surrogate_b)
    returning * into v_pair;
  end if;
  v_actual_redeemer_surrogate:=case when v_owner=v_pair.user_a then v_pair.user_b_surrogate_for_a else v_pair.user_a_surrogate_for_b end;
  if p_expected_redeemer_surrogate_for_owner is not null
     and p_expected_redeemer_surrogate_for_owner<>v_actual_redeemer_surrogate then
    raise exception 'pairwise_contact_surrogate_changed' using errcode='40001';
  end if;
  delete from private.pairwise_invitation_bindings b where b.token_hash=v_hash;
  if not found then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
  return query select v_owner,
    case when p_redeemer_id=v_pair.user_a then v_pair.user_b_surrogate_for_a else v_pair.user_a_surrogate_for_b end,
    v_actual_redeemer_surrogate,v_payload;
end;
$function$;
revoke all on function public.redeem_pairwise_invitation_for_service_v2(text,uuid,text) from public,anon,authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v2(text,uuid,text) to service_role;
