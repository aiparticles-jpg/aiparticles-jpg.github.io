-- Use character classes for dots so the ciphertext regex is unambiguous under PostgreSQL regex escaping.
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
     or char_length(p_invitation_payload::text) > 128 then
    raise exception 'invalid_invitation_payload' using errcode='22023';
  end if;
  if p_invitation_payload ? 'push_subscription_ciphertext' and
     (jsonb_typeof(p_invitation_payload->'push_subscription_ciphertext') <> 'string'
      or (p_invitation_payload->>'push_subscription_ciphertext') !~ '^v1[.][A-Za-z0-9_-]{16}[.][A-Za-z0-9_-]+$') then
    raise exception 'invalid_push_subscription_ciphertext' using errcode='22023';
  end if;
  v_id:=translate(rtrim(encode(extensions.gen_random_bytes(32),'base64'),'='),'+/','-_');
  v_hash:=extensions.digest(convert_to(v_id,'UTF8'),'sha256');
  insert into private.pairwise_invitation_bindings(token_hash,owner_id,invitation_payload)
  values(v_hash,p_owner_id,p_invitation_payload);
  return v_id;
end;
$function$;
