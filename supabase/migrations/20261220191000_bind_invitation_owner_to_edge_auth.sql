-- Replace the initial one-argument service RPC with explicit authenticated caller identity.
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
