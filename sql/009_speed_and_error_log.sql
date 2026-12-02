-- =====================================================================
-- eRideID · 009: speed fixes + error log
-- 1. Indexes for every foreign key the database advisor flagged, and for
--    "what changed since…" refreshes (shop_id, updated_at).
-- 2. Two security rules rewritten so auth.uid() is read once per query,
--    not once per row (same meaning, faster).
-- 3. client_errors: the app reports crashes and failed saves here so the
--    software owner sees them on the Admin page. Signed-in users can only
--    add rows for themselves; only platform admins can read them.
-- Safe to run more than once.
-- =====================================================================

-- 1. indexes --------------------------------------------------------------
create index if not exists approval_events_actor on public.approval_events(actor_id);
create index if not exists approval_events_version on public.approval_events(estimate_version_id);
create index if not exists approval_events_ticket_fk on public.approval_events(ticket_id);
create index if not exists bikes_customer on public.bikes(customer_id);
create index if not exists billing_events_shop on public.billing_events(shop_id);
create index if not exists change_orders_created_by on public.change_orders(created_by);
create index if not exists estimate_items_version on public.estimate_items(estimate_version_id);
create index if not exists estimate_items_inventory on public.estimate_items(inventory_item_id);
create index if not exists estimate_versions_change_order on public.estimate_versions(change_order_id);
create index if not exists estimate_versions_copied_from on public.estimate_versions(copied_from);
create index if not exists estimate_versions_created_by on public.estimate_versions(created_by);
create index if not exists inventory_movements_actor on public.inventory_movements(actor_id);
create index if not exists inventory_movements_item on public.inventory_movements(inventory_item_id);
create index if not exists inventory_movements_ticket on public.inventory_movements(ticket_id);
create index if not exists repair_tickets_bike on public.repair_tickets(bike_id);
create index if not exists repair_tickets_created_by on public.repair_tickets(created_by);
create index if not exists repair_tickets_customer on public.repair_tickets(customer_id);
create index if not exists shop_members_user on public.shop_members(user_id);
create index if not exists activity_log_actor on public.ticket_activity_log(actor_id);
create index if not exists activity_log_shop on public.ticket_activity_log(shop_id, created_at desc);
create index if not exists ticket_inspections_updated_by on public.ticket_inspections(updated_by);
create index if not exists part_usage_added_by on public.ticket_part_usage(added_by);
create index if not exists part_usage_consumed_by on public.ticket_part_usage(consumed_by);
create index if not exists part_usage_item on public.ticket_part_usage(inventory_item_id);
create index if not exists part_usage_ticket on public.ticket_part_usage(ticket_id);
-- "what changed since my last refresh"
create index if not exists customers_shop_updated on public.customers(shop_id, updated_at);
create index if not exists bikes_shop_updated on public.bikes(shop_id, updated_at);
create index if not exists tickets_shop_updated on public.repair_tickets(shop_id, updated_at);
create index if not exists inventory_shop_updated on public.inventory_items(shop_id, updated_at);

-- 2. faster security rules (same meaning) ---------------------------------
drop policy if exists memberships_member_select on public.shop_members;
create policy memberships_member_select on public.shop_members for select to authenticated
  using (user_id = (select auth.uid()) or public.is_shop_member(shop_id));

drop policy if exists activity_member_note on public.ticket_activity_log;
create policy activity_member_note on public.ticket_activity_log for insert to authenticated
  with check (public.is_shop_member(shop_id) and action = 'note' and actor_id = (select auth.uid()));

-- 3. error log -------------------------------------------------------------
create table if not exists public.client_errors (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id uuid default auth.uid() references auth.users(id) on delete set null,
  shop_id uuid references public.shops(id) on delete set null,
  kind text not null check (kind in ('crash', 'save', 'startup')),
  message text not null check (length(message) between 1 and 500),
  page text check (page is null or length(page) <= 200),
  app_version text check (app_version is null or length(app_version) <= 40),
  user_agent text check (user_agent is null or length(user_agent) <= 300)
);
create index if not exists client_errors_created on public.client_errors(created_at desc);
alter table public.client_errors enable row level security;
revoke all on public.client_errors from anon, authenticated;
grant insert (shop_id, kind, message, page, app_version, user_agent) on public.client_errors to authenticated;
drop policy if exists client_errors_insert_own on public.client_errors;
create policy client_errors_insert_own on public.client_errors for insert to authenticated
  with check (user_id = (select auth.uid()) and (shop_id is null or public.is_shop_member(shop_id)));

-- Stop a broken page from flooding the table: at most 30 reports per user per hour.
create or replace function public.client_errors_limit()
returns trigger language plpgsql security definer set search_path = public
as $$ begin
  if (select count(*) from public.client_errors where user_id = auth.uid() and created_at > now() - interval '1 hour') >= 30 then
    return null; -- quietly skip
  end if;
  return new;
end; $$;
revoke all on function public.client_errors_limit() from public, anon, authenticated;
drop trigger if exists client_errors_limit on public.client_errors;
create trigger client_errors_limit before insert on public.client_errors for each row execute function public.client_errors_limit();

-- Admin page: latest errors with shop name and user email.
create or replace function public.admin_errors(p_limit integer default 100)
returns table(id bigint, created_at timestamptz, kind text, message text, page text, app_version text,
              user_agent text, shop_name text, user_email text)
language plpgsql stable security definer set search_path = public
as $$ begin
  perform public.require_platform_admin();
  return query
  select e.id, e.created_at, e.kind, e.message, e.page, e.app_version, e.user_agent, s.name, u.email::text
    from public.client_errors e
    left join public.shops s on s.id = e.shop_id
    left join auth.users u on u.id = e.user_id
   order by e.created_at desc
   limit least(greatest(coalesce(p_limit, 100), 1), 500);
end; $$;
revoke all on function public.admin_errors(integer) from public, anon;
grant execute on function public.admin_errors(integer) to authenticated;

-- Old reports clear themselves: anything older than 90 days is removed when new ones arrive.
create or replace function public.client_errors_prune()
returns trigger language plpgsql security definer set search_path = public
as $$ begin
  delete from public.client_errors where created_at < now() - interval '90 days';
  return null;
end; $$;
revoke all on function public.client_errors_prune() from public, anon, authenticated;
drop trigger if exists client_errors_prune on public.client_errors;
create trigger client_errors_prune after insert on public.client_errors for each statement execute function public.client_errors_prune();
