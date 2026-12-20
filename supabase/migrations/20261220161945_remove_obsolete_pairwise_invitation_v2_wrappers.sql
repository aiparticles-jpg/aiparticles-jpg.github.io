-- Retire the old browser-facing invitation RPC wrappers.
-- Active clients use the trusted Edge Functions and service-role RPCs only.
drop function if exists public.redeem_pairwise_invitation_v2(text);
drop function if exists public.create_pairwise_invitation_v2();
