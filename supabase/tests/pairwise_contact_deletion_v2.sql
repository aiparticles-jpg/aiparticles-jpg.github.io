-- Transactional integration test for permanent pair deletion and silent post-delete sends.
-- Uses two existing anonymous Auth users and rolls back every test write.
begin;
do $test$
declare
  v_a uuid;
  v_b uuid;
  v_a_surrogate text := encode(extensions.gen_random_bytes(8), 'hex');
  v_b_surrogate text := encode(extensions.gen_random_bytes(8), 'hex');
  v_key_fingerprint text := repeat('a', 64);
  v_ack record;
  v_after_delete record;
  v_a_inbox_counter_before bigint;
  v_a_inbox_counter_after bigint;
begin
  begin
    select a.id, b.id into v_a, v_b
    from auth.users a join auth.users b on a.id < b.id
    where a.is_anonymous is true and b.is_anonymous is true
      and not exists (select 1 from private.pairwise_contacts p where p.user_a=a.id and p.user_b=b.id)
    limit 1;
    if v_a is null or v_b is null then raise exception 'test_requires_two_unpaired_anonymous_users'; end if;

    insert into private.pairwise_contacts(user_a,user_b,user_a_surrogate_for_b,user_b_surrogate_for_a)
    values(v_a,v_b,v_b_surrogate,v_a_surrogate);
    insert into public.diagnostic_sessions(user_id,captured_at,app_version,metadata,app_log,service_worker_log)
    values (v_a,clock_timestamp(),'test','{}'::jsonb,'pairwise contact '||v_a_surrogate,''),
           (v_b,clock_timestamp(),'test','{}'::jsonb,'pairwise contact '||v_b_surrogate,''),
           (v_b,clock_timestamp(),'test','{}'::jsonb,'key_sha256='||v_key_fingerprint,''),
           (v_a,clock_timestamp(),'test',jsonb_build_object('contact_ref',left(v_a_surrogate,8)),'',''),
           (v_b,clock_timestamp(),'test','{}'::jsonb,'','contact='||left(v_b_surrogate,8));

    perform set_config('request.jwt.claim.sub',v_a::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',v_a::text,'role','authenticated','is_anonymous',true)::text,true);
    select * into v_ack from public.submit_pairwise_message_v1(v_a_surrogate,0,jsonb_build_object('v',2,'data','encrypted-test-envelope'));
    if v_ack.message_id is null or v_ack.inbox_seq is null or v_ack.created_at is null then raise exception 'live_pair_submit_ack_missing'; end if;
    if not exists(select 1 from private.pairwise_inbox_messages where sender_id=v_a and recipient_id=v_b and sender_seq=0) then
      raise exception 'live_pair_message_not_persisted';
    end if;
    if not exists(select 1 from realtime.messages
      where topic='inbox:'||v_b::text and payload #>> '{record,sender_surrogate}'=v_b_surrogate) then
      raise exception 'live_pair_realtime_event_not_persisted';
    end if;

    if public.delete_pairwise_contact_v1(v_a_surrogate,v_key_fingerprint) is not true then raise exception 'pair_delete_not_confirmed'; end if;
    if exists(select 1 from private.pairwise_contacts where user_a=v_a and user_b=v_b) then raise exception 'pair_identity_row_survived_delete'; end if;
    if exists(select 1 from private.pairwise_inbox_messages where (sender_id=v_a and recipient_id=v_b) or (sender_id=v_b and recipient_id=v_a)) then
      raise exception 'pair_messages_survived_delete';
    end if;
    if exists(select 1 from private.pairwise_sender_counters where (sender_id=v_a and recipient_id=v_b) or (sender_id=v_b and recipient_id=v_a)) then
      raise exception 'pair_sender_counters_survived_delete';
    end if;
    if exists(select 1 from realtime.messages
      where topic in ('inbox:'||v_a::text,'inbox:'||v_b::text)
        and (pg_catalog.strpos(payload::text,v_a_surrogate)>0 or pg_catalog.strpos(payload::text,v_b_surrogate)>0)) then
      raise exception 'pair_realtime_trace_survived_delete';
    end if;
    if exists(select 1 from public.diagnostic_sessions where user_id in (v_a,v_b)
      and (pg_catalog.strpos(coalesce(metadata::text,''),left(v_a_surrogate,8))>0
        or pg_catalog.strpos(coalesce(metadata::text,''),left(v_b_surrogate,8))>0
        or pg_catalog.strpos(coalesce(app_log,''),left(v_a_surrogate,8))>0
        or pg_catalog.strpos(coalesce(app_log,''),left(v_b_surrogate,8))>0
        or pg_catalog.strpos(coalesce(service_worker_log,''),left(v_a_surrogate,8))>0
        or pg_catalog.strpos(coalesce(service_worker_log,''),left(v_b_surrogate,8))>0
        or pg_catalog.strpos(coalesce(app_log,''),v_key_fingerprint)>0)) then
      raise exception 'pair_diagnostic_trace_survived_delete';
    end if;

    select last_inbox_seq into v_a_inbox_counter_before
    from private.pairwise_inbox_counters where recipient_id=v_a;

    perform set_config('request.jwt.claim.sub',v_b::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',v_b::text,'role','authenticated','is_anonymous',true)::text,true);
    -- The old sender's per-contact sequence can be far beyond a new-pair origin.
    select * into v_after_delete from public.submit_pairwise_message_v1(v_b_surrogate,123456789,jsonb_build_object('v',2,'data','another-encrypted-envelope'));
    if v_after_delete.message_id is null or v_after_delete.inbox_seq is null or v_after_delete.created_at is null then
      raise exception 'deleted_pair_did_not_return_normal_ack';
    end if;
    if exists(select 1 from private.pairwise_inbox_messages where (sender_id=v_a and recipient_id=v_b) or (sender_id=v_b and recipient_id=v_a)) then
      raise exception 'deleted_pair_silently_persisted_message';
    end if;
    if exists(select 1 from private.pairwise_sender_counters where (sender_id=v_a and recipient_id=v_b) or (sender_id=v_b and recipient_id=v_a)) then
      raise exception 'deleted_pair_silently_created_sender_counter';
    end if;
    if exists(select 1 from realtime.messages
      where topic in ('inbox:'||v_a::text,'inbox:'||v_b::text)
        and (pg_catalog.strpos(payload::text,v_a_surrogate)>0 or pg_catalog.strpos(payload::text,v_b_surrogate)>0)) then
      raise exception 'deleted_pair_silently_created_realtime_event';
    end if;
    select last_inbox_seq into v_a_inbox_counter_after
    from private.pairwise_inbox_counters where recipient_id=v_a;
    if v_a_inbox_counter_after is distinct from v_a_inbox_counter_before then
      raise exception 'deleted_pair_silently_advanced_global_inbox_counter';
    end if;

    perform set_config('request.jwt.claim.sub',v_a::text,true);
    perform set_config('request.jwt.claims',jsonb_build_object('sub',v_a::text,'role','authenticated','is_anonymous',true)::text,true);
    insert into public.diagnostic_sessions(user_id,captured_at,app_version,metadata,app_log,service_worker_log)
    values(v_a,clock_timestamp(),'test','{}'::jsonb,'short-contact-ref='||left(v_a_surrogate,8),'');
    if public.delete_pairwise_contact_v1(v_a_surrogate) is not true then raise exception 'repeat_delete_not_idempotent'; end if;
    if exists(select 1 from public.diagnostic_sessions where user_id=v_a
      and pg_catalog.strpos(coalesce(app_log,''),left(v_a_surrogate,8))>0) then
      raise exception 'missing_pair_prefix_diagnostic_trace_survived_delete';
    end if;

    raise exception 'pairwise_contact_delete_test_rollback';
  exception when sqlstate 'P0001' then
    if sqlerrm <> 'pairwise_contact_delete_test_rollback' then raise; end if;
  end;
end;
$test$;
rollback;
