-- Correct the inverse direction: the push recipient is the bootstrap sender,
-- while the allowed push sender is the user who received this Inbox message.
drop function if exists public.consume_pairwise_push_bootstrap_v1(uuid,bigint);
create function public.consume_pairwise_push_bootstrap_v1(p_recipient_id uuid,p_message_id bigint)
returns table(sender_id uuid,sender_surrogate text,sender_surrogate_for_recipient text,push_bootstrap_ciphertext text)
language plpgsql security definer set search_path=''
as $f$
declare v_sender uuid; v_surrogate text; v_cipher text;
begin
  if p_recipient_id is null or p_message_id is null then
    raise exception 'invalid_push_bootstrap_claim' using errcode='22023';
  end if;
  select m.sender_id,m.sender_surrogate,m.push_bootstrap_ciphertext
    into v_sender,v_surrogate,v_cipher
    from private.pairwise_inbox_messages m
    where m.message_id=p_message_id and m.recipient_id=p_recipient_id
    for update;
  if not found or v_cipher is null then return; end if;
  update private.pairwise_inbox_messages set push_bootstrap_ciphertext=null
    where message_id=p_message_id and recipient_id=p_recipient_id and push_bootstrap_ciphertext is not null;
  if not found then return; end if;
  return query select v_sender,v_surrogate,
    private.derive_pairwise_surrogate_v1(v_sender,p_recipient_id),v_cipher;
end;
$f$;
revoke all on function public.consume_pairwise_push_bootstrap_v1(uuid,bigint) from public,anon,authenticated;
grant execute on function public.consume_pairwise_push_bootstrap_v1(uuid,bigint) to service_role;
