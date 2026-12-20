-- Pairwise push capabilities are held only in each browser's local IndexedDB.
-- Supabase remains the trusted issuer of a capability, but is not its durable store.
drop function if exists public.get_my_push_permissions_v1();
drop function if exists public.store_pair_push_permissions_v1(uuid, text, text, text);
drop table if exists private.push_permissions;
