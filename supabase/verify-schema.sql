-- VoiceLink clean-install verification
-- Run after schema.sql in the same fresh Supabase project.

do $verify$
declare
  v_missing text[];
  v_result text;
  v_definition text;
begin
  select array_agg(x.object_name order by x.object_name)
    into v_missing
  from (values
    ('public.diagnostic_sessions'),
    ('private.pairwise_contacts'),
    ('private.pairwise_inbox_counters'),
    ('private.pairwise_inbox_messages'),
    ('private.pairwise_invitation_bindings'),
    ('private.pairwise_sender_counters')
  ) as x(object_name)
  where to_regclass(x.object_name) is null;

  if v_missing is not null then
    raise exception 'missing VoiceLink tables: %', array_to_string(v_missing, ', ');
  end if;

  select array_agg(x.signature order by x.signature)
    into v_missing
  from (values
    ('private.broadcast_pairwise_inbox_message_v1()'),
    ('private.resolve_pairwise_contact_v1(uuid,text)'),
    ('public.create_pairwise_invitation_with_payload_v1(uuid,text,jsonb)'),
    ('public.delete_pairwise_contact_v1(text)'),
    ('public.fetch_pairwise_inbox_v1(bigint,integer)'),
    ('public.get_pairwise_invitation_payload_for_service_v1(text,uuid)'),
    ('public.inspect_pairwise_invitation_for_service_v1(text,uuid)'),
    ('public.redeem_pairwise_invitation_for_service_v2(text,uuid)'),
    ('public.resolve_pairwise_push_permission_target_v1(uuid,text)'),
    ('public.submit_pairwise_message_v1(text,bigint,jsonb)')
  ) as x(signature)
  where to_regprocedure(x.signature) is null;

  if v_missing is not null then
    raise exception 'missing VoiceLink functions: %', array_to_string(v_missing, ', ');
  end if;

  v_definition := pg_get_functiondef(
    'public.submit_pairwise_message_v1(text,bigint,jsonb)'::regprocedure
  );
  if position('[A-Za-z0-9_-]{1,8102}' in v_definition) > 0
     or position("'[A-Za-z0-9_-]+[.][A-Za-z0-9_-]{86}
  if v_result <> 'TABLE(recipient_id uuid, sender_surrogate_for_recipient text)' then
    raise exception 'unexpected push target resolver result: %', v_result;
  end if;

  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','private')
      and p.proname in ('list_pairwise_contacts','get_pairwise_contacts_v2')
  ) then
    raise exception 'server-side contact-list function must not exist';
  end if;

  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','private')
      and p.proname in (
        'resolve_pairwise_push_sender_surrogate_v1',
        'get_pairwise_sender_heads_v1',
        'get_push_permission_key_for_service_v1'
      )
  ) then
    raise exception 'retired VoiceLink SQL function still exists';
  end if;

  if exists (
    select 1 from (values
      ('public.diagnostic_sessions'),
      ('private.pairwise_contacts'),
      ('private.pairwise_inbox_counters'),
      ('private.pairwise_inbox_messages'),
      ('private.pairwise_invitation_bindings'),
      ('private.pairwise_sender_counters')
    ) as x(object_name)
    join pg_class c on c.oid = to_regclass(x.object_name)
    where not c.relrowsecurity
  ) then
    raise exception 'RLS is not enabled on every VoiceLink table';
  end if;

  if not has_table_privilege('authenticated','public.diagnostic_sessions','SELECT')
     or not has_table_privilege('authenticated','public.diagnostic_sessions','INSERT') then
    raise exception 'diagnostic_sessions grants are incomplete';
  end if;

  if has_schema_privilege('authenticated','private','USAGE')
     or has_schema_privilege('anon','private','USAGE')
     or has_schema_privilege('service_role','private','USAGE') then
    raise exception 'private schema is exposed to an API role';
  end if;

  if has_function_privilege('anon','private.resolve_pairwise_contact_v1(uuid,text)','EXECUTE')
     or has_function_privilege('authenticated','private.resolve_pairwise_contact_v1(uuid,text)','EXECUTE')
     or has_function_privilege('service_role','private.resolve_pairwise_contact_v1(uuid,text)','EXECUTE')
     or exists (
       select 1
       from pg_proc p, lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       where p.oid = 'private.resolve_pairwise_contact_v1(uuid,text)'::regprocedure
         and a.grantee = 0
         and a.privilege_type = 'EXECUTE'
     ) then
    raise exception 'internal pairwise resolver has an unexpected EXECUTE grant';
  end if;

  if not has_function_privilege('authenticated','public.submit_pairwise_message_v1(text,bigint,jsonb)','EXECUTE')
     or not has_function_privilege('authenticated','public.fetch_pairwise_inbox_v1(bigint,integer)','EXECUTE')
     or not has_function_privilege('authenticated','public.delete_pairwise_contact_v1(text)','EXECUTE')
     or not has_function_privilege('service_role','public.resolve_pairwise_push_permission_target_v1(uuid,text)','EXECUTE') then
    raise exception 'VoiceLink RPC execution grants are incomplete';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgname = 'pairwise_inbox_messages_broadcast_insert'
      and not tgisinternal
      and tgrelid = 'private.pairwise_inbox_messages'::regclass
      and pg_get_triggerdef(oid) ilike '%after insert on private.pairwise_inbox_messages%'
  ) then
    raise exception 'Realtime Inbox Broadcast INSERT trigger is missing';
  end if;
end;
$verify$;

select 'VoiceLink schema verification passed' as result;
" in v_definition) = 0 then
    raise exception 'submit_pairwise_message_v1 push-permission regex is invalid';
  end if;

  v_result := pg_get_function_result(
    'public.resolve_pairwise_push_permission_target_v1(uuid,text)'::regprocedure
  );
  if v_result <> 'TABLE(recipient_id uuid, sender_surrogate_for_recipient text)' then
    raise exception 'unexpected push target resolver result: %', v_result;
  end if;

  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','private')
      and p.proname in ('list_pairwise_contacts','get_pairwise_contacts_v2')
  ) then
    raise exception 'server-side contact-list function must not exist';
  end if;

  if exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','private')
      and p.proname in (
        'resolve_pairwise_push_sender_surrogate_v1',
        'get_pairwise_sender_heads_v1',
        'get_push_permission_key_for_service_v1'
      )
  ) then
    raise exception 'retired VoiceLink SQL function still exists';
  end if;

  if exists (
    select 1 from (values
      ('public.diagnostic_sessions'),
      ('private.pairwise_contacts'),
      ('private.pairwise_inbox_counters'),
      ('private.pairwise_inbox_messages'),
      ('private.pairwise_invitation_bindings'),
      ('private.pairwise_sender_counters')
    ) as x(object_name)
    join pg_class c on c.oid = to_regclass(x.object_name)
    where not c.relrowsecurity
  ) then
    raise exception 'RLS is not enabled on every VoiceLink table';
  end if;

  if not has_table_privilege('authenticated','public.diagnostic_sessions','SELECT')
     or not has_table_privilege('authenticated','public.diagnostic_sessions','INSERT') then
    raise exception 'diagnostic_sessions grants are incomplete';
  end if;

  if has_schema_privilege('authenticated','private','USAGE')
     or has_schema_privilege('anon','private','USAGE')
     or has_schema_privilege('service_role','private','USAGE') then
    raise exception 'private schema is exposed to an API role';
  end if;

  if has_function_privilege('anon','private.resolve_pairwise_contact_v1(uuid,text)','EXECUTE')
     or has_function_privilege('authenticated','private.resolve_pairwise_contact_v1(uuid,text)','EXECUTE')
     or has_function_privilege('service_role','private.resolve_pairwise_contact_v1(uuid,text)','EXECUTE')
     or exists (
       select 1
       from pg_proc p, lateral aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
       where p.oid = 'private.resolve_pairwise_contact_v1(uuid,text)'::regprocedure
         and a.grantee = 0
         and a.privilege_type = 'EXECUTE'
     ) then
    raise exception 'internal pairwise resolver has an unexpected EXECUTE grant';
  end if;

  if not has_function_privilege('authenticated','public.submit_pairwise_message_v1(text,bigint,jsonb)','EXECUTE')
     or not has_function_privilege('authenticated','public.fetch_pairwise_inbox_v1(bigint,integer)','EXECUTE')
     or not has_function_privilege('authenticated','public.delete_pairwise_contact_v1(text)','EXECUTE')
     or not has_function_privilege('service_role','public.resolve_pairwise_push_permission_target_v1(uuid,text)','EXECUTE') then
    raise exception 'VoiceLink RPC execution grants are incomplete';
  end if;

  if not exists (
    select 1 from pg_trigger
    where tgname = 'pairwise_inbox_messages_broadcast_insert'
      and not tgisinternal
      and tgrelid = 'private.pairwise_inbox_messages'::regclass
      and pg_get_triggerdef(oid) ilike '%after insert on private.pairwise_inbox_messages%'
  ) then
    raise exception 'Realtime Inbox Broadcast INSERT trigger is missing';
  end if;
end;
$verify$;

select 'VoiceLink schema verification passed' as result;
