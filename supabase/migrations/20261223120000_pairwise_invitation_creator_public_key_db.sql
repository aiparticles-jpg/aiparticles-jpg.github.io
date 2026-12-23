-- Store the creator's public RSA key in the database-backed invitation payload.
-- The public key is not secret; the URL carries only the one-time invitation id.
alter table private.pairwise_invitation_bindings
  drop constraint pairwise_invitation_payload_size_check,
  add constraint pairwise_invitation_payload_size_check
    check (char_length(invitation_payload::text) <= 1024),
  add constraint pairwise_invitation_creator_public_key_check
    check (
      not (invitation_payload ? 'creator_public_key')
      or (
        jsonb_typeof(invitation_payload->'creator_public_key') = 'string'
        and (invitation_payload->>'creator_public_key') ~ '^[A-Za-z0-9_-]{300,800}$'
      )
    );

create or replace function public.create_pairwise_invitation_with_payload_v1(
  p_owner_id uuid,
  p_invitation_payload jsonb default '{}'::jsonb
)
returns text
language plpgsql security definer set search_path=''
as $function$
declare v_id text; v_hash bytea;
begin
  if p_owner_id is null then
    raise exception 'owner_required' using errcode='22023';
  end if;
  if p_invitation_payload is null
     or jsonb_typeof(p_invitation_payload) <> 'object'
     or char_length(p_invitation_payload::text) > 1024 then
    raise exception 'invalid_invitation_payload' using errcode='22023';
  end if;
  if not (p_invitation_payload ? 'creator_public_key')
     or jsonb_typeof(p_invitation_payload->'creator_public_key') <> 'string'
     or (p_invitation_payload->>'creator_public_key') !~ '^[A-Za-z0-9_-]{300,800}$' then
    raise exception 'invalid_creator_public_key' using errcode='22023';
  end if;
  if p_invitation_payload ? 'push_subscription_ciphertext' and
     (jsonb_typeof(p_invitation_payload->'push_subscription_ciphertext') <> 'string'
      or (p_invitation_payload->>'push_subscription_ciphertext') !~ '^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]+$') then
    raise exception 'invalid_push_subscription_ciphertext' using errcode='22023';
  end if;
  v_id:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_hash:=extensions.digest(convert_to(v_id,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
  values(v_hash,p_owner_id,p_invitation_payload);
  return v_id;
end;
$function$;
revoke all on function public.create_pairwise_invitation_with_payload_v1(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.create_pairwise_invitation_with_payload_v1(uuid,jsonb) to service_role;
