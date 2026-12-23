-- Bind the creator public key to the invitation secret while keeping it in DB storage.
-- The URL carries only invitation_id; the DB stores the AEAD ciphertext.
alter table private.pairwise_invitation_bindings
  drop constraint pairwise_invitation_payload_size_check,
  add constraint pairwise_invitation_payload_size_check
    check (char_length(invitation_payload::text) <= 1024),
  add constraint pairwise_invitation_public_key_ciphertext_check
    check (
      not (invitation_payload ? 'creator_public_key_ciphertext')
      or (
        jsonb_typeof(invitation_payload->'creator_public_key_ciphertext') = 'string'
        and (invitation_payload->>'creator_public_key_ciphertext') ~ '^[A-Za-z0-9_-]{300,800}$'
      )
    );

drop function if exists public.create_pairwise_invitation_with_payload_v1(uuid,jsonb);
create function public.create_pairwise_invitation_with_payload_v2(
  p_owner_id uuid,
  p_invitation_id text,
  p_invitation_payload jsonb
)
returns boolean
language plpgsql security definer set search_path=''
as $function$
declare v_hash bytea;
begin
  if p_owner_id is null then
    raise exception 'owner_required' using errcode='22023';
  end if;
  if p_invitation_id is null or length(p_invitation_id) <> 43
     or p_invitation_id !~ '^[A-Za-z0-9_-]{43}$' then
    raise exception 'invalid_invitation_id' using errcode='22023';
  end if;
  if p_invitation_payload is null
     or jsonb_typeof(p_invitation_payload) <> 'object'
     or char_length(p_invitation_payload::text) > 1024
     or not (p_invitation_payload ? 'creator_public_key_ciphertext')
     or jsonb_typeof(p_invitation_payload->'creator_public_key_ciphertext') <> 'string'
     or (p_invitation_payload->>'creator_public_key_ciphertext') !~ '^[A-Za-z0-9_-]{300,800}$' then
    raise exception 'invalid_invitation_payload' using errcode='22023';
  end if;
  if p_invitation_payload ? 'push_subscription_ciphertext' and
     (jsonb_typeof(p_invitation_payload->'push_subscription_ciphertext') <> 'string'
      or (p_invitation_payload->>'push_subscription_ciphertext') !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$') then
    raise exception 'invalid_push_subscription_ciphertext' using errcode='22023';
  end if;
  v_hash:=extensions.digest(convert_to(p_invitation_id,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
  values(v_hash,p_owner_id,p_invitation_payload);
  return true;
end;
$function$;
revoke all on function public.create_pairwise_invitation_with_payload_v2(uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.create_pairwise_invitation_with_payload_v2(uuid,text,jsonb) to service_role;
