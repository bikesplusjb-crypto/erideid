-- =====================================================================
-- EbikeBuy Passport · tighten function permissions (after Supabase's
-- security advisor). Run after 002. Safe to run more than once.
-- =====================================================================

-- Supabase creates rls_auto_enable() when "Enable RLS on new tables
-- automatically" is ticked. It runs as an event trigger and never needs
-- to be called through the API, so signed-out and signed-in users lose access.
do $$ begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    execute 'revoke all on function public.rls_auto_enable() from public, anon, authenticated';
  end if;
end $$;

-- Internal checks used only inside other database functions (which run
-- with the owner's rights), so the app never calls them directly.
revoke all on function public.require_member(uuid) from public, anon, authenticated;
revoke all on function public.require_owner(uuid) from public, anon, authenticated;
