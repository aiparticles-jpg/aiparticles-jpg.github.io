-- One-time pairwise push bootstrap. Invitation creation remains independent of push availability.
create or replace function public.get_push_permission_key_for_service_v1()
returns text language plpgsql security definer set search_path=''
as $f$
declare v_secret text;
begin
  select decrypted_secret into v_secret from vault.decrypted_secrets
  where name='voicelink-push-permission-aes256gcm-v1' limit 1;
  if v_secret is null or v_secret !~ '^[0-9a-f]{64}$' then
    raise exception 'push_permission_key_unavailable' using errcode='55000';
  end if;
  return v_secret;
end;
$f$;
revoke all on function public.get_push_permission_key_for_service_v1() from public,anon,authenticated;
grant execute on function public.get_push_permission_key_for_service_v1() to service_role;

create or replace function public.create_pairwise_invitation_with_push_v1(p_owner_id uuid,p_owner_subscription_ciphertext text default null)
returns text language plpgsql security definer set search_path=''
as $f$
declare v_id text; v_hash bytea;
begin
  if p_owner_id is null then raise exception 'owner_required' using errcode='22023'; end if;
  if p_owner_subscription_ciphertext is not null and
     (length(p_owner_subscription_ciphertext)>4096 or p_owner_subscription_ciphertext !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{22,4096}$') then
    raise exception 'invalid_subscription_ciphertext' using errcode='22023';
  end if;
  v_id:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_hash:=extensions.digest(convert_to(v_id,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,owner_subscription_ciphertext)
  values(v_hash,p_owner_id,p_owner_subscription_ciphertext);
  return v_id;
end;
$f$;
revoke all on function public.create_pairwise_invitation_with_push_v1(uuid,text) from public,anon,authenticated;
grant execute on function public.create_pairwise_invitation_with_push_v1(uuid,text) to service_role;
drop function if exists public.create_pairwise_invitation_with_push_v1(text);

create or replace function public.redeem_pairwise_invitation_for_service_v1(p_invitation_id text,p_redeemer_id uuid)
returns table(owner_id uuid,redeemer_id uuid,contact_surrogate text,conversation_context text,invitation_key_hash text,owner_subscription_ciphertext text)
language plpgsql security definer set search_path=''
as $f$
declare v_owner uuid; v_hash bytea; v_cipher text;
begin
  if p_redeemer_id is null or p_invitation_id is null or length(p_invitation_id)<>43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation' using errcode='22023';
  end if;
  v_hash:=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  select b.owner_id,b.owner_subscription_ciphertext into v_owner,v_cipher
    from private.pairwise_invitation_bindings b
    where b.token_hash=v_hash and b.redeemer_id is null for update;
  if v_owner is null then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
  if v_owner=p_redeemer_id then raise exception 'cannot_redeem_own_invitation' using errcode='22023'; end if;
  update private.pairwise_invitation_bindings
    set redeemer_id=p_redeemer_id,redeemed_at=clock_timestamp(),owner_subscription_ciphertext=null
    where token_hash=v_hash and redeemer_id is null;
  if not found then raise exception 'invitation_invalid_or_already_used' using errcode='P0001'; end if;
  insert into private.pairwise_contacts(user_a,user_b)
    values(least(v_owner,p_redeemer_id),greatest(v_owner,p_redeemer_id))
    on conflict(user_a,user_b) do nothing;
  return query select v_owner,p_redeemer_id,
    private.derive_pairwise_surrogate_v1(p_redeemer_id,v_owner),
    private.derive_conversation_context_v1(v_owner,p_redeemer_id),
    encode(v_hash,'hex'),v_cipher;
end;
$f$;
revoke all on function public.redeem_pairwise_invitation_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v1(text,uuid) to service_role;

-- All browser invitation lifecycle calls now pass through the authenticated Edge Functions.
revoke all on function public.create_pairwise_invitation_v2() from public,anon,authenticated;
revoke all on function public.redeem_pairwise_invitation_v2(text) from public,anon,authenticated;
grant execute on function public.create_pairwise_invitation_v2() to service_role;
grant execute on function public.redeem_pairwise_invitation_v2(text) to service_role;
