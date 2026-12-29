-- Transactional verification of push permission resolution/storage/read isolation.
-- Requires two registered anonymous users with OneSignal device registrations.
begin;
do $test$
declare
  v_viewer uuid;
  v_peer uuid;
  v_surrogate text;
  v_peer_view text;
  v_material record;
  v_count_viewer integer;
  v_count_peer integer;
  v_dummy_one text := 'v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
  v_dummy_two text := 'v1.BBBBBBBBBBBBBBBB.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
begin
  select d1.user_id, d2.user_id into v_viewer, v_peer
  from private.device_registrations d1
  join private.device_registrations d2 on d1.user_id <> d2.user_id
  join auth.users u1 on u1.id = d1.user_id and u1.is_anonymous is true
  join auth.users u2 on u2.id = d2.user_id and u2.is_anonymous is true
  order by d1.registered_at, d2.registered_at limit 1;

  if v_viewer is null or v_peer is null then
    raise exception 'test_requires_two_registered_anonymous_users';
  end if;

  insert into public.links(user_a,user_b)
  values (least(v_viewer,v_peer),greatest(v_viewer,v_peer))
  on conflict do nothing;

  v_surrogate := private.derive_pairwise_surrogate_v1(v_viewer,v_peer);
  v_peer_view := private.derive_pairwise_surrogate_v1(v_peer,v_viewer);
  select * into v_material
  from public.get_push_permission_pair_material_v1(v_viewer,v_surrogate);

  if v_material.viewer_id <> v_viewer or v_material.peer_id <> v_peer
     or v_material.sender_surrogate_for_peer <> v_peer_view
     or v_material.viewer_subscription_id is null
     or v_material.peer_subscription_id is null then
    raise exception 'service_pair_material_resolution_failed';
  end if;

  perform public.store_pair_push_permissions_v1(v_viewer,v_surrogate,v_dummy_one,v_dummy_two);

  perform set_config('request.jwt.claim.sub',v_viewer::text,true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub',v_viewer::text,'role','authenticated','is_anonymous',true)::text,true);
  select count(*) into v_count_viewer from public.get_my_push_permissions_v1();
  if v_count_viewer <> 1 then raise exception 'viewer_permission_read_failed'; end if;

  perform set_config('request.jwt.claim.sub',v_peer::text,true);
  perform set_config('request.jwt.claims',
    jsonb_build_object('sub',v_peer::text,'role','authenticated','is_anonymous',true)::text,true);
  select count(*) into v_count_peer from public.get_my_push_permissions_v1();
  if v_count_peer <> 1 then raise exception 'peer_permission_read_failed'; end if;

  if has_function_privilege('authenticated','public.get_push_permission_key_for_service_v1()','EXECUTE')
     or has_function_privilege('authenticated','public.get_push_permission_pair_material_v1(uuid,text)','EXECUTE')
     or has_function_privilege('authenticated','public.store_pair_push_permissions_v1(uuid,text,text,text)','EXECUTE')
     or has_table_privilege('authenticated','private.push_permissions','SELECT') then
    raise exception 'client_has_service_only_permission_access';
  end if;
end;
$test$;
rollback;
