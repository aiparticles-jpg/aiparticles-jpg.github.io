drop function if exists public.consume_pairwise_push_bootstrap_v1(uuid,bigint);
drop function if exists public.submit_pairwise_message_with_push_bootstrap_v1(uuid,text,bigint,jsonb,text);
alter table private.pairwise_inbox_messages drop constraint if exists pairwise_inbox_push_bootstrap_ciphertext_check;
alter table private.pairwise_inbox_messages drop column if exists push_bootstrap_ciphertext;
drop function if exists public.fetch_pairwise_inbox_v1(bigint,integer);
create function public.fetch_pairwise_inbox_v1(p_after_recipient_seq bigint default 0,p_limit integer default 500)
returns table(message_id bigint,recipient_seq bigint,sender_surrogate text,sender_seq bigint,payload jsonb,created_at timestamptz)
language plpgsql security definer set search_path=''
as $function$
declare v_viewer_id uuid:=auth.uid(); v_limit integer:=greatest(1,least(coalesce(p_limit,500),500));
begin
 if v_viewer_id is null then raise exception 'authentication_required' using errcode='28000'; end if;
 if coalesce(auth.jwt()->>'is_anonymous','false')<>'true' then raise exception 'anonymous_user_required' using errcode='42501'; end if;
 if p_after_recipient_seq is null or p_after_recipient_seq<0 then raise exception 'invalid_recipient_cursor' using errcode='22023'; end if;
 return query
 select m.message_id,m.recipient_seq,
  case when l.user_a=v_viewer_id then l.user_b_surrogate_for_a else l.user_a_surrogate_for_b end,
  m.sender_seq,m.payload,m.created_at
 from private.pairwise_inbox_messages m
 join private.pairwise_contacts l on l.user_a=least(m.sender_id,m.recipient_id) and l.user_b=greatest(m.sender_id,m.recipient_id)
 where m.recipient_id=v_viewer_id and m.recipient_seq>p_after_recipient_seq
 order by m.recipient_seq asc limit v_limit;
end;
$function$;
revoke all on function public.fetch_pairwise_inbox_v1(bigint,integer) from public,anon,authenticated;
grant execute on function public.fetch_pairwise_inbox_v1(bigint,integer) to authenticated;