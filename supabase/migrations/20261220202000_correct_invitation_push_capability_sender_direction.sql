-- Correct creator -> redeemer push permission direction.
-- The redeemer is the allowed sender; the creator's Subscription ID is the recipient.
drop function if exists public.redeem_pairwise_invitation_for_service_v1(text,uuid);
create function public.redeem_pairwise_invitation_for_service_v1(p_invitation_id text,p_redeemer_id uuid)
returns table(owner_id uuid,redeemer_id uuid,contact_surrogate text,redeemer_surrogate_for_owner text,conversation_context text,invitation_key_hash text,owner_subscription_ciphertext text)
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
    private.derive_pairwise_surrogate_v1(v_owner,p_redeemer_id),
    private.derive_conversation_context_v1(v_owner,p_redeemer_id),
    encode(v_hash,'hex'),v_cipher;
end;
$f$;
revoke all on function public.redeem_pairwise_invitation_for_service_v1(text,uuid) from public,anon,authenticated;
grant execute on function public.redeem_pairwise_invitation_for_service_v1(text,uuid) to service_role;
