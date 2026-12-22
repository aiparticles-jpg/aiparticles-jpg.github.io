-- Manual SQL regression test for the server-only pairwise identity primitives.
-- Safe to run in the Supabase SQL editor: no persistent rows are written.
begin;

do $test$
declare
  a uuid := '11111111-1111-4111-8111-111111111111';
  b uuid := '22222222-2222-4222-8222-222222222222';
  c uuid := '33333333-3333-4333-8333-333333333333';
  d uuid := '44444444-4444-4444-8444-444444444444';
  a_sees_c text;
  a_sees_c_again text;
  b_sees_c text;
  a_sees_d text;
  context_ab text;
  context_ba text;
  context_ac text;
begin
  a_sees_c := private.derive_pairwise_surrogate_v1(a, c);
  a_sees_c_again := private.derive_pairwise_surrogate_v1(a, c);
  b_sees_c := private.derive_pairwise_surrogate_v1(b, c);
  a_sees_d := private.derive_pairwise_surrogate_v1(a, d);
  context_ab := private.derive_conversation_context_v1(a, b);
  context_ba := private.derive_conversation_context_v1(b, a);
  context_ac := private.derive_conversation_context_v1(a, c);

  if a_sees_c <> a_sees_c_again then
    raise exception 'same viewer/contact surrogate is not stable';
  end if;
  if a_sees_c = b_sees_c then
    raise exception 'same subject is correlatable across viewers';
  end if;
  if a_sees_c = a_sees_d then
    raise exception 'different contacts have the same surrogate';
  end if;
  if context_ab <> context_ba then
    raise exception 'pair context is not symmetric';
  end if;
  if context_ab = context_ac then
    raise exception 'different pairs share a conversation context';
  end if;
  if a_sees_c !~ '^[0-9a-f]{64}$' or context_ab !~ '^[0-9a-f]{64}$' then
    raise exception 'derived identifier is not a 256-bit hex value';
  end if;
end;
$test$;

rollback;
