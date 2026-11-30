-- =====================================================================
-- eRideID · paid plans, trials and the owner's Admin page
-- Run after 005. Safe to run more than once.
--
--   * New shops get a 14-day free trial.
--   * After the trial (or if a subscription is canceled or the owner
--     suspends a shop) the shop is READ-ONLY: staff can still see and
--     export everything, but nothing can be added or changed. This is
--     enforced by the database on every shop table, not just the screens.
--   * Stripe (via the stripe-webhook Edge Function, which runs with the
--     service key) switches a shop to active / past_due / canceled.
--   * Platform admins (the software owner) get an Admin page.
-- =====================================================================

-- ---------- shop plan fields ----------
alter table public.shops add column if not exists plan_status text not null default 'trial';
alter table public.shops drop constraint if exists shops_plan_status_check;
alter table public.shops add constraint shops_plan_status_check
  check (plan_status in ('trial', 'active', 'past_due', 'canceled', 'suspended', 'comped'));
alter table public.shops add column if not exists trial_ends_at timestamptz not null default (now() + interval '14 days');
alter table public.shops add column if not exists plan_interval text check (plan_interval is null or plan_interval in ('month', 'year'));
alter table public.shops add column if not exists current_period_end timestamptz;
alter table public.shops add column if not exists stripe_customer_id text;
alter table public.shops add column if not exists stripe_subscription_id text;
alter table public.shops add column if not exists plan_updated_at timestamptz not null default now();
create index if not exists shops_stripe_sub on public.shops(stripe_subscription_id);
create index if not exists shops_stripe_cust on public.shops(stripe_customer_id);

-- ---------- platform admins (the software owner) ----------
create table if not exists public.platform_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);
alter table public.platform_admins enable row level security;
revoke all on public.platform_admins from anon, authenticated;

insert into public.platform_admins(user_id)
select id from auth.users where lower(email) = 'bikesplusjb@gmail.com'
on conflict do nothing;

-- The owner's own real shop(s) stay free.
update public.shops s set plan_status = 'comped', plan_updated_at = now()
 where not s.is_demo and s.plan_status = 'trial'
   and exists (select 1 from public.shop_members m join public.platform_admins a on a.user_id = m.user_id
               where m.shop_id = s.id and m.role = 'owner');

-- ---------- Stripe event log (idempotency + audit; service key only) ----------
create table if not exists public.billing_events (
  id uuid primary key default gen_random_uuid(),
  stripe_event_id text unique not null,
  type text not null,
  shop_id uuid references public.shops(id) on delete set null,
  summary jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
alter table public.billing_events enable row level security;
revoke all on public.billing_events from anon, authenticated;

-- ---------- helpers ----------
create or replace function public.is_platform_admin()
returns boolean language sql stable security definer set search_path = public
as $$ select auth.uid() is not null and exists (select 1 from public.platform_admins where user_id = auth.uid()) $$;

create or replace function public.require_platform_admin()
returns void language plpgsql stable security definer set search_path = public
as $$ begin
  if not public.is_platform_admin() then raise exception 'Admins only.' using errcode = '42501'; end if;
end; $$;

-- Can this shop add or change records right now?
create or replace function public.shop_is_writable(p_shop uuid)
returns boolean language sql stable security definer set search_path = public
as $$
  select coalesce((
    select case
      when s.is_demo then s.created_at > now() - interval '14 days'
      when s.plan_status in ('active', 'comped', 'past_due') then true
      when s.plan_status = 'trial' then s.trial_ends_at > now()
      else false end
    from public.shops s where s.id = p_shop), false)
$$;

-- Plain-language billing state for the app's banners.
create or replace function public.shop_billing(p_shop uuid)
returns table(plan_status text, writable boolean, trial_ends_at timestamptz, plan_interval text,
              current_period_end timestamptz, is_demo boolean, demo_ends_at timestamptz, has_subscription boolean)
language plpgsql stable security definer set search_path = public
as $$ begin
  perform public.require_member(p_shop);
  return query select s.plan_status, public.shop_is_writable(s.id), s.trial_ends_at, s.plan_interval,
    s.current_period_end, s.is_demo, case when s.is_demo then s.created_at + interval '14 days' end,
    s.stripe_subscription_id is not null
    from public.shops s where s.id = p_shop;
end; $$;

-- One gate on every shop table: reads always work, writes need a writable shop.
create or replace function public.enforce_shop_writable()
returns trigger language plpgsql set search_path = public
as $$
declare sid uuid;
begin
  sid := case when tg_op = 'DELETE' then old.shop_id else new.shop_id end;
  if not public.shop_is_writable(sid) then
    raise exception 'READ_ONLY_SHOP: This shop is read-only because its free trial has ended or its subscription is not active. Go to Settings → Billing to subscribe.'
      using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end; $$;

do $$
declare t text;
begin
  foreach t in array array['customers', 'bikes', 'repair_tickets', 'ticket_activity_log', 'ticket_inspections', 'change_orders',
                           'estimate_versions', 'estimate_items', 'approval_events', 'inventory_items', 'inventory_movements',
                           'ticket_part_usage'] loop
    execute format('drop trigger if exists a_shop_writable on public.%I', t);
    execute format('create trigger a_shop_writable before insert or update or delete on public.%I for each row execute function public.enforce_shop_writable()', t);
  end loop;
end $$;

-- ---------- shop creation: one real shop per account, starts on a trial ----------
create or replace function public.create_shop_workspace(shop_name text)
returns uuid language plpgsql security definer set search_path = public
as $$
declare new_shop uuid;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if length(trim(shop_name)) < 1 or length(trim(shop_name)) > 120 then raise exception 'Shop name must be 1 to 120 characters'; end if;
  if not public.is_platform_admin() and exists (
      select 1 from public.shop_members m join public.shops s on s.id = m.shop_id
       where m.user_id = auth.uid() and m.role = 'owner' and not s.is_demo) then
    raise exception 'You already own a shop on this account. Each shop needs its own subscription; contact us to add another location.';
  end if;
  insert into public.shops(name, plan_status, trial_ends_at)
  values (trim(shop_name), case when public.is_platform_admin() then 'comped' else 'trial' end, now() + interval '14 days')
  returning id into new_shop;
  insert into public.shop_members(shop_id, user_id, role) values (new_shop, auth.uid(), 'owner');
  return new_shop;
end; $$;

-- Practice shops: at most 3 per account; each is editable for 14 days.
create or replace function public.demo_shop_limit()
returns trigger language plpgsql security definer set search_path = public
as $$ begin
  if new.is_demo and auth.uid() is not null and not public.is_platform_admin() and (
     select count(*) from public.shop_members m join public.shops s on s.id = m.shop_id
      where m.user_id = auth.uid() and m.role = 'owner' and s.is_demo) >= 3 then
    raise exception 'You already have 3 demo shops. Use one of those, or start your free trial.';
  end if;
  return new;
end; $$;
drop trigger if exists shops_demo_limit on public.shops;
create trigger shops_demo_limit before insert on public.shops for each row execute function public.demo_shop_limit();

-- ---------- Admin page functions (software owner only) ----------
create or replace function public.admin_overview()
returns table(shop_id uuid, name text, is_demo boolean, plan_status text, writable boolean, trial_ends_at timestamptz,
              plan_interval text, current_period_end timestamptz, has_subscription boolean, owner_email text,
              staff integer, customers integer, bikes integer, tickets integer, open_tickets integer,
              last_activity timestamptz, created_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$ begin
  perform public.require_platform_admin();
  return query
  select s.id, s.name, s.is_demo, s.plan_status, public.shop_is_writable(s.id), s.trial_ends_at, s.plan_interval,
         s.current_period_end, s.stripe_subscription_id is not null,
         (select u.email::text from public.shop_members m join auth.users u on u.id = m.user_id
           where m.shop_id = s.id and m.role = 'owner' order by m.created_at limit 1),
         (select count(*)::int from public.shop_members m where m.shop_id = s.id),
         (select count(*)::int from public.customers c where c.shop_id = s.id),
         (select count(*)::int from public.bikes b where b.shop_id = s.id),
         (select count(*)::int from public.repair_tickets t where t.shop_id = s.id),
         (select count(*)::int from public.repair_tickets t where t.shop_id = s.id and t.status not in ('completed', 'cancelled')),
         (select max(a.created_at) from public.ticket_activity_log a where a.shop_id = s.id),
         s.created_at
    from public.shops s
   order by s.is_demo, s.created_at desc;
end; $$;

create or replace function public.admin_set_shop(p_shop uuid, p_status text, p_extend_trial_days integer default null)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_platform_admin();
  if p_status is not null and p_status not in ('trial', 'active', 'past_due', 'canceled', 'suspended', 'comped') then
    raise exception 'Unknown status.';
  end if;
  if p_extend_trial_days is not null and (p_extend_trial_days < 1 or p_extend_trial_days > 365) then
    raise exception 'Extend by 1 to 365 days.';
  end if;
  update public.shops set
    plan_status = coalesce(p_status, case when p_extend_trial_days is not null then 'trial' else plan_status end),
    trial_ends_at = case when p_extend_trial_days is not null
                         then greatest(trial_ends_at, now()) + make_interval(days => p_extend_trial_days) else trial_ends_at end,
    plan_updated_at = now()
  where id = p_shop;
  if not found then raise exception 'Shop not found.'; end if;
end; $$;

create or replace function public.admin_access_requests()
returns setof public.access_requests
language plpgsql stable security definer set search_path = public
as $$ begin
  perform public.require_platform_admin();
  return query select * from public.access_requests order by created_at desc limit 500;
end; $$;

create or replace function public.admin_set_request_status(p_id uuid, p_status text)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_platform_admin();
  if p_status not in ('new', 'contacted', 'onboarded', 'declined') then raise exception 'Unknown status.'; end if;
  update public.access_requests set status = p_status where id = p_id;
end; $$;

-- ---------- permissions ----------
do $$
declare f text;
begin
  foreach f in array array['is_platform_admin()', 'shop_billing(uuid)', 'admin_overview()', 'admin_set_shop(uuid,text,integer)',
                           'admin_access_requests()', 'admin_set_request_status(uuid,text)', 'shop_is_writable(uuid)',
                           'create_shop_workspace(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['require_platform_admin()', 'enforce_shop_writable()', 'demo_shop_limit()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;

-- Plan fields are changed only by Stripe (service key) and the admin functions.
-- (shops already has no insert/update grant for app users; this keeps it that way.)
revoke insert, update, delete on public.shops from anon, authenticated;
