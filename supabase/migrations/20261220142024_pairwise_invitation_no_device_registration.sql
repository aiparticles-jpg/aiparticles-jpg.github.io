-- Pairwise invitation creation is independent of OneSignal device registration.
create or replace function public.create_pairwise_invitation_v2()
returns text
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_owner_id uuid := auth.uid();
  v_invitation_id text;
  v_token_hash bytea;
begin
  if v_owner_id is null then
    raise exception 'authentication_required' using errcode = '28000';
  end if;
  if coalesce(auth.jwt()->>'is_anonymous', 'false') <> 'true' then
    raise exception 'anonymous_user_required' using errcode = '42501';
  end if;

  v_invitation_id := translate(
    rtrim(encode(extensions.gen_random_bytes(32), 'base64'), '='),
    '+/', '-_'
  );
  v_token_hash := extensions.digest(convert_to(v_invitation_id, 'UTF8'), 'sha256');

  insert into private.pairwise_invitation_bindings (token_hash, owner_id)
  values (v_token_hash, v_owner_id);

  return v_invitation_id;
end;
$function$;
