-- =====================================================================
-- EbikeBuy Passport · Build 28 shop app
-- Run in the Supabase SQL Editor AFTER 001_schema_rls.sql.
-- Safe to run on a fresh project (after 001) or on one that already has
-- Build 27 test data: existing statuses, tickets and notes are converted.
-- Running it a second time is harmless.
--
-- Security model
--   * Every shop-owned table has Row Level Security. Access = membership
--     in shop_members. Nothing here is public; no anon access anywhere.
--   * Records that must not be edited after the fact (estimate versions,
--     approvals, stock movements, activity) are read-only to users and are
--     written only by the functions below, which check membership first.
--   * Nothing is hard-deleted: tickets, ledgers and approvals have no
--     delete permission; customers, bikes and stock items are archived.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 0. Helpers
-- ---------------------------------------------------------------------
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = public
as $$ begin new.updated_at = now(); return new; end; $$;

-- Raise unless the signed-in user belongs to the shop.
create or replace function public.require_member(p_shop uuid)
returns void language plpgsql stable security definer set search_path = public
as $$
begin
  if auth.uid() is null then raise exception 'Please sign in again.' using errcode = '42501'; end if;
  if p_shop is null or not exists (select 1 from public.shop_members m where m.shop_id = p_shop and m.user_id = auth.uid()) then
    raise exception 'Not found, or you do not have access to this shop.' using errcode = '42501';
  end if;
end; $$;

create or replace function public.require_owner(p_shop uuid)
returns void language plpgsql stable security definer set search_path = public
as $$
begin
  perform public.require_member(p_shop);
  if not exists (select 1 from public.shop_members m where m.shop_id = p_shop and m.user_id = auth.uid() and m.role = 'owner') then
    raise exception 'Only the shop owner can do that.' using errcode = '42501';
  end if;
end; $$;

create or replace function public.new_passport_code()
returns text language sql volatile set search_path = public
-- gen_random_uuid() is built into Postgres; on Supabase pgcrypto lives in another schema.
as $$ select 'EBP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 10)) $$;

-- ---------------------------------------------------------------------
-- 1. Shops: settings, per-shop ticket numbers, join codes, demo flag
-- ---------------------------------------------------------------------
alter table public.shops add column if not exists default_tax_rate numeric(6,4) not null default 0
  check (default_tax_rate >= 0 and default_tax_rate < 0.5);
alter table public.shops add column if not exists join_code text;
alter table public.shops add column if not exists is_demo boolean not null default false;
create unique index if not exists shops_join_code_key on public.shops(join_code) where join_code is not null;

-- ---------------------------------------------------------------------
-- 2. Customers & bikes
-- ---------------------------------------------------------------------
alter table public.customers add column if not exists archived_at timestamptz;

alter table public.bikes add column if not exists brand text;
alter table public.bikes add column if not exists model text;
alter table public.bikes add column if not exists bike_type text;
alter table public.bikes add column if not exists odometer numeric(10,1) check (odometer is null or odometer >= 0);
alter table public.bikes add column if not exists odometer_unit text not null default 'mi' check (odometer_unit in ('mi','km'));
alter table public.bikes add column if not exists passport_code text default public.new_passport_code();
alter table public.bikes add column if not exists notes text;
alter table public.bikes add column if not exists archived_at timestamptz;
update public.bikes set passport_code = public.new_passport_code() where passport_code is null;
alter table public.bikes alter column passport_code set not null;
create unique index if not exists bikes_passport_code_key on public.bikes(passport_code);
create index if not exists bikes_shop_serial on public.bikes(shop_id, serial_number);

-- ---------------------------------------------------------------------
-- 3. Repair tickets: new workflow, safety flag, per-shop numbering
-- ---------------------------------------------------------------------
alter table public.repair_tickets add column if not exists intake_condition text;
alter table public.repair_tickets add column if not exists safety_flag boolean not null default false;
alter table public.repair_tickets add column if not exists completed_at timestamptz;
alter table public.repair_tickets add column if not exists archived_at timestamptz;

do $$
declare first_run boolean := not exists (
  select 1 from information_schema.columns
  where table_schema = 'public' and table_name = 'shops' and column_name = 'next_ticket_no');
begin
  if first_run then
    alter table public.shops add column next_ticket_no integer not null default 1;

    -- Status: Build 27 labels -> Build 28 workflow keys
    alter table public.repair_tickets drop constraint if exists repair_tickets_status_check;
    alter table public.repair_tickets alter column status drop default;
    update public.repair_tickets set status = case status
      when 'Checked In' then 'checked_in'
      when 'Awaiting Approval' then 'estimate_pending'
      when 'Approved' then 'approved'
      when 'Waiting for Parts' then 'waiting_parts'
      when 'In Repair' then 'in_progress'
      when 'Ready for Pickup' then 'ready_pickup'
      when 'Completed' then 'completed'
      when 'Cancelled' then 'cancelled'
      else 'checked_in' end;

    -- Priority: 'Safety Concern' becomes the safety flag
    alter table public.repair_tickets drop constraint if exists repair_tickets_priority_check;
    update public.repair_tickets set safety_flag = true where priority = 'Safety Concern';
    update public.repair_tickets set priority = case when priority = 'Rush' then 'rush' else 'normal' end;

    -- Ticket numbers: were global, now 1, 2, 3 ... per shop
    alter table public.repair_tickets alter column ticket_number drop identity if exists;
    update public.repair_tickets t set ticket_number = r.rn
      from (select id, row_number() over (partition by shop_id order by created_at, id) rn from public.repair_tickets) r
      where r.id = t.id;
    update public.shops s set next_ticket_no = coalesce((select max(ticket_number) from public.repair_tickets t where t.shop_id = s.id), 0) + 1;
  end if;
end $$;

alter table public.repair_tickets alter column status set default 'checked_in';
alter table public.repair_tickets alter column priority set default 'normal';
alter table public.repair_tickets drop constraint if exists repair_tickets_status_check2;
alter table public.repair_tickets add constraint repair_tickets_status_check2 check (status in
  ('checked_in','inspection','estimate_pending','approved','waiting_parts','in_progress','ready_pickup','completed','cancelled'));
alter table public.repair_tickets drop constraint if exists repair_tickets_priority_check2;
alter table public.repair_tickets add constraint repair_tickets_priority_check2 check (priority in ('normal','rush'));
alter table public.repair_tickets alter column ticket_number set not null;
create unique index if not exists repair_tickets_shop_number_key on public.repair_tickets(shop_id, ticket_number);
create index if not exists tickets_shop_customer on public.repair_tickets(shop_id, customer_id);
create index if not exists tickets_shop_bike on public.repair_tickets(shop_id, bike_id);

-- Allowed status moves. The app reads the same list (shop/logic.js) and a
-- test checks the two stay identical.
create table if not exists public.ticket_status_transitions (
  from_status text not null,
  to_status text not null,
  primary key (from_status, to_status)
);
insert into public.ticket_status_transitions(from_status, to_status) values
  ('checked_in','inspection'), ('checked_in','cancelled'),
  ('inspection','estimate_pending'), ('inspection','cancelled'),
  ('estimate_pending','approved'), ('estimate_pending','inspection'), ('estimate_pending','cancelled'),
  ('approved','waiting_parts'), ('approved','in_progress'), ('approved','cancelled'),
  ('waiting_parts','in_progress'), ('waiting_parts','cancelled'),
  ('in_progress','waiting_parts'), ('in_progress','ready_pickup'), ('in_progress','cancelled'),
  ('ready_pickup','completed'), ('ready_pickup','in_progress'),
  ('cancelled','checked_in')
on conflict do nothing;
alter table public.ticket_status_transitions enable row level security;
drop policy if exists transitions_read on public.ticket_status_transitions;
create policy transitions_read on public.ticket_status_transitions for select to authenticated using (true);
revoke insert, update, delete, truncate on public.ticket_status_transitions from anon, authenticated;

-- ---------------------------------------------------------------------
-- 4. Activity log (Build 27's ticket_activity, renamed; append-only)
-- ---------------------------------------------------------------------
do $$ begin
  if to_regclass('public.ticket_activity') is not null and to_regclass('public.ticket_activity_log') is null then
    alter table public.ticket_activity rename to ticket_activity_log;
  end if;
end $$;
drop policy if exists activity_member_all on public.ticket_activity_log;
drop policy if exists activity_member_select on public.ticket_activity_log;
drop policy if exists activity_member_note on public.ticket_activity_log;
create policy activity_member_select on public.ticket_activity_log for select to authenticated
  using (public.is_shop_member(shop_id));
-- Users may add free-text notes in their own name; everything else is written by the system.
create policy activity_member_note on public.ticket_activity_log for insert to authenticated
  with check (public.is_shop_member(shop_id) and action = 'note' and actor_id = auth.uid());
revoke update, delete, truncate on public.ticket_activity_log from anon, authenticated;

create or replace function public.log_activity(p_shop uuid, p_ticket uuid, p_action text, p_detail jsonb default '{}'::jsonb)
returns void language sql security definer set search_path = public
as $$ insert into public.ticket_activity_log(shop_id, ticket_id, actor_id, action, detail)
      values (p_shop, p_ticket, auth.uid(), p_action, coalesce(p_detail, '{}'::jsonb)) $$;
revoke all on function public.log_activity(uuid, uuid, text, jsonb) from public, anon, authenticated;

-- Notes added straight to the table must belong to a ticket in the same shop.
create or replace function public.activity_check_ticket()
returns trigger language plpgsql set search_path = public
as $$ begin
  if not exists (select 1 from public.repair_tickets t where t.id = new.ticket_id and t.shop_id = new.shop_id) then
    raise exception 'Ticket not found in this shop.';
  end if;
  return new;
end; $$;
drop trigger if exists activity_check_ticket on public.ticket_activity_log;
create trigger activity_check_ticket before insert on public.ticket_activity_log
  for each row execute function public.activity_check_ticket();

-- ---------------------------------------------------------------------
-- 5. New tables
-- ---------------------------------------------------------------------
create table if not exists public.ticket_inspections (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  ticket_id uuid not null unique references public.repair_tickets(id) on delete restrict,
  findings text not null default '',
  updated_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.change_orders (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  ticket_id uuid not null references public.repair_tickets(id) on delete restrict,
  co_number integer not null,
  reason text not null check (length(trim(reason)) between 1 and 500),
  status text not null default 'draft' check (status in ('draft','pending','approved','declined','change_requested')),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  unique (ticket_id, co_number)
);

create table if not exists public.estimate_versions (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  ticket_id uuid not null references public.repair_tickets(id) on delete restrict,
  change_order_id uuid references public.change_orders(id) on delete restrict,
  kind text not null check (kind in ('initial','change_order')),
  version_no integer not null,
  status text not null default 'draft'
    check (status in ('draft','pending','approved','declined','change_requested','superseded')),
  tax_rate numeric(6,4) not null default 0 check (tax_rate >= 0 and tax_rate < 0.5),
  subtotal numeric(12,2),
  tax numeric(12,2),
  total numeric(12,2),
  notes text,
  copied_from uuid references public.estimate_versions(id),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  submitted_at timestamptz,
  decided_at timestamptz,
  unique (ticket_id, version_no),
  check ((kind = 'change_order') = (change_order_id is not null))
);

create table if not exists public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  sku text,
  name text not null check (length(trim(name)) between 1 and 200),
  supplier text,
  cost numeric(12,2) not null default 0 check (cost >= 0),
  sale_price numeric(12,2) not null default 0 check (sale_price >= 0),
  qty_on_hand numeric(12,2) not null default 0,
  low_stock_threshold numeric(12,2) not null default 0 check (low_stock_threshold >= 0),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists inventory_items_shop_sku_key on public.inventory_items(shop_id, lower(sku))
  where sku is not null and sku <> '';

create table if not exists public.estimate_items (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  estimate_version_id uuid not null references public.estimate_versions(id) on delete restrict,
  kind text not null check (kind in ('part','labor','other')),
  description text not null check (length(trim(description)) between 1 and 300),
  inventory_item_id uuid references public.inventory_items(id) on delete restrict,
  qty numeric(10,2) not null check (qty > 0 and qty <= 100000),
  unit_price numeric(12,2) not null check (unit_price >= 0 and unit_price <= 1000000),
  taxable boolean not null default true,
  sort integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.approval_events (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  ticket_id uuid not null references public.repair_tickets(id) on delete restrict,
  estimate_version_id uuid not null references public.estimate_versions(id) on delete restrict,
  decision text not null check (decision in ('approved','declined','change_requested')),
  -- Build 28 only records an in-shop pilot simulation. No customer signature, no message sent.
  method text not null default 'pilot_simulation' check (method = 'pilot_simulation'),
  note text,
  total_at_decision numeric(12,2),
  actor_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);

create table if not exists public.ticket_part_usage (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  ticket_id uuid not null references public.repair_tickets(id) on delete restrict,
  inventory_item_id uuid not null references public.inventory_items(id) on delete restrict,
  estimate_item_id uuid unique references public.estimate_items(id) on delete restrict,
  qty numeric(12,2) not null check (qty > 0),
  added_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  consumed_at timestamptz,
  consumed_by uuid references auth.users(id),
  consumed_movement_id uuid
);

create table if not exists public.inventory_movements (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  inventory_item_id uuid not null references public.inventory_items(id) on delete restrict,
  delta numeric(12,2) not null check (delta <> 0),
  reason text not null check (reason in ('initial','receive','adjust','consume')),
  ticket_id uuid references public.repair_tickets(id) on delete restrict,
  part_usage_id uuid references public.ticket_part_usage(id) on delete restrict,
  qty_after numeric(12,2),
  note text,
  actor_id uuid references auth.users(id),
  created_at timestamptz not null default now()
);
-- The hard stop against double deduction: one consume movement per part line, ever.
create unique index if not exists inventory_movements_one_consume_per_usage
  on public.inventory_movements(part_usage_id) where reason = 'consume';

create index if not exists inspections_shop on public.ticket_inspections(shop_id);
create index if not exists change_orders_ticket on public.change_orders(shop_id, ticket_id);
create index if not exists estimate_versions_ticket on public.estimate_versions(shop_id, ticket_id, version_no);
create index if not exists estimate_items_version on public.estimate_items(shop_id, estimate_version_id);
create index if not exists approval_events_ticket on public.approval_events(shop_id, ticket_id, created_at);
create index if not exists part_usage_ticket on public.ticket_part_usage(shop_id, ticket_id);
create index if not exists movements_item on public.inventory_movements(shop_id, inventory_item_id, created_at desc);
create index if not exists inventory_items_shop on public.inventory_items(shop_id, name);

-- Build 27 kept inspection notes on the ticket; move them across once.
insert into public.ticket_inspections(shop_id, ticket_id, findings)
select shop_id, id, inspection_notes from public.repair_tickets
where coalesce(trim(inspection_notes), '') <> ''
on conflict (ticket_id) do nothing;

-- ---------------------------------------------------------------------
-- 6. RLS and grants for every shop table
-- ---------------------------------------------------------------------
alter table public.ticket_inspections enable row level security;
alter table public.change_orders enable row level security;
alter table public.estimate_versions enable row level security;
alter table public.estimate_items enable row level security;
alter table public.approval_events enable row level security;
alter table public.inventory_items enable row level security;
alter table public.inventory_movements enable row level security;
alter table public.ticket_part_usage enable row level security;

do $$
declare t text;
begin
  -- read-only to members; written only through the functions below
  foreach t in array array['ticket_inspections','change_orders','estimate_versions','approval_events','inventory_movements','ticket_part_usage'] loop
    execute format('drop policy if exists %I on public.%I', t || '_member_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_shop_member(shop_id))', t || '_member_select', t);
    execute format('revoke insert, update, delete, truncate on public.%I from anon, authenticated', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
  -- members may add/edit directly; triggers guard the rules; no deletes
  foreach t in array array['inventory_items'] loop
    execute format('drop policy if exists %I on public.%I', t || '_member_rw', t);
    execute format('create policy %I on public.%I for all to authenticated using (public.is_shop_member(shop_id)) with check (public.is_shop_member(shop_id))', t || '_member_rw', t);
    execute format('revoke delete, truncate on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
  -- estimate lines: delete allowed, but only while the version is still a draft (trigger)
  drop policy if exists estimate_items_member_rw on public.estimate_items;
  create policy estimate_items_member_rw on public.estimate_items for all to authenticated
    using (public.is_shop_member(shop_id)) with check (public.is_shop_member(shop_id));
  revoke truncate on public.estimate_items from anon, authenticated;
  grant select, insert, update, delete on public.estimate_items to authenticated;
end $$;

-- Build 27 tables: archive instead of delete
revoke delete, truncate on public.customers, public.bikes, public.repair_tickets from anon, authenticated;
revoke all on public.shops, public.shop_members from anon;
revoke insert, update, delete, truncate on public.shops, public.shop_members from authenticated;
revoke all on public.customers, public.bikes, public.repair_tickets, public.ticket_activity_log from anon;
revoke all on public.ticket_inspections, public.change_orders, public.estimate_versions, public.estimate_items,
  public.approval_events, public.inventory_items, public.inventory_movements, public.ticket_part_usage from anon;
grant select, insert on public.ticket_activity_log to authenticated;

-- ---------------------------------------------------------------------
-- 7. Integrity triggers
-- ---------------------------------------------------------------------
-- Generic "parent row must be in the same shop" check.
create or replace function public.enforce_same_shop()
returns trigger language plpgsql set search_path = public
as $$
declare col text := tg_argv[0]; parent text := tg_argv[1]; pid uuid; pshop uuid;
begin
  pid := (to_jsonb(new) ->> col)::uuid;
  if pid is null then return new; end if;
  execute format('select shop_id from public.%I where id = $1', parent) into pshop using pid;
  if pshop is null or pshop <> new.shop_id then
    raise exception '% does not belong to this shop.', col;
  end if;
  return new;
end; $$;

drop trigger if exists inspections_same_shop on public.ticket_inspections;
create trigger inspections_same_shop before insert or update on public.ticket_inspections
  for each row execute function public.enforce_same_shop('ticket_id','repair_tickets');
drop trigger if exists change_orders_same_shop on public.change_orders;
create trigger change_orders_same_shop before insert or update on public.change_orders
  for each row execute function public.enforce_same_shop('ticket_id','repair_tickets');
drop trigger if exists versions_same_shop on public.estimate_versions;
create trigger versions_same_shop before insert or update on public.estimate_versions
  for each row execute function public.enforce_same_shop('ticket_id','repair_tickets');
drop trigger if exists approvals_same_shop on public.approval_events;
create trigger approvals_same_shop before insert on public.approval_events
  for each row execute function public.enforce_same_shop('estimate_version_id','estimate_versions');
drop trigger if exists usage_same_shop_ticket on public.ticket_part_usage;
create trigger usage_same_shop_ticket before insert or update on public.ticket_part_usage
  for each row execute function public.enforce_same_shop('ticket_id','repair_tickets');
drop trigger if exists usage_same_shop_item on public.ticket_part_usage;
create trigger usage_same_shop_item before insert or update on public.ticket_part_usage
  for each row execute function public.enforce_same_shop('inventory_item_id','inventory_items');
drop trigger if exists movements_same_shop on public.inventory_movements;
create trigger movements_same_shop before insert on public.inventory_movements
  for each row execute function public.enforce_same_shop('inventory_item_id','inventory_items');
drop trigger if exists inventory_touch on public.inventory_items;
create trigger inventory_touch before update on public.inventory_items for each row execute function public.touch_updated_at();
drop trigger if exists inspections_touch on public.ticket_inspections;
create trigger inspections_touch before update on public.ticket_inspections for each row execute function public.touch_updated_at();

-- Tickets: number from the shop's counter, always start checked in.
create or replace function public.ticket_before_insert()
returns trigger language plpgsql security definer set search_path = public
as $$
declare n integer;
begin
  perform public.require_member(new.shop_id);
  update public.shops set next_ticket_no = next_ticket_no + 1 where id = new.shop_id
    returning next_ticket_no - 1 into n;
  new.ticket_number := n;
  new.status := 'checked_in';
  new.created_by := auth.uid();
  new.completed_at := null;
  new.archived_at := null;
  return new;
end; $$;
drop trigger if exists tickets_number on public.repair_tickets;
create trigger tickets_number before insert on public.repair_tickets
  for each row execute function public.ticket_before_insert();

-- Tickets: only allowed status moves; number and shop never change.
create or replace function public.ticket_before_update()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if new.ticket_number is distinct from old.ticket_number then raise exception 'Ticket numbers cannot be changed.'; end if;
  if new.shop_id is distinct from old.shop_id then raise exception 'A ticket cannot move to another shop.'; end if;
  if new.created_by is distinct from old.created_by then new.created_by := old.created_by; end if;
  if new.status is distinct from old.status then
    if not exists (select 1 from public.ticket_status_transitions where from_status = old.status and to_status = new.status) then
      raise exception 'A ticket cannot go from % to %.', old.status, new.status;
    end if;
    if new.status = 'approved' and not exists (
      select 1 from public.estimate_versions v where v.ticket_id = new.id and v.kind = 'initial' and v.status = 'approved') then
      raise exception 'Record the estimate approval first; that moves the ticket to Approved.';
    end if;
    new.completed_at := case when new.status = 'completed' then now() else null end;
  end if;
  return new;
end; $$;
drop trigger if exists tickets_rules on public.repair_tickets;
create trigger tickets_rules before update on public.repair_tickets
  for each row execute function public.ticket_before_update();

create or replace function public.ticket_audit()
returns trigger language plpgsql security definer set search_path = public
as $$
declare changed text[] := '{}';
begin
  if tg_op = 'INSERT' then
    perform public.log_activity(new.shop_id, new.id, 'ticket_created',
      jsonb_build_object('ticket_number', new.ticket_number, 'safety_flag', new.safety_flag, 'priority', new.priority));
    return new;
  end if;
  if new.status is distinct from old.status then
    perform public.log_activity(new.shop_id, new.id, 'status_changed',
      jsonb_build_object('from', old.status, 'to', new.status, 'note', nullif(current_setting('ebp.status_note', true), '')));
  end if;
  if new.complaint is distinct from old.complaint then changed := changed || 'complaint'; end if;
  if new.intake_condition is distinct from old.intake_condition then changed := changed || 'intake_condition'; end if;
  if new.safety_flag is distinct from old.safety_flag then changed := changed || 'safety_flag'; end if;
  if new.priority is distinct from old.priority then changed := changed || 'priority'; end if;
  if new.bike_id is distinct from old.bike_id or new.customer_id is distinct from old.customer_id then changed := changed || 'bike/customer'; end if;
  if new.archived_at is distinct from old.archived_at then changed := changed || 'archived'; end if;
  if array_length(changed, 1) > 0 then
    perform public.log_activity(new.shop_id, new.id, 'ticket_edited',
      jsonb_build_object('fields', changed, 'safety_flag', new.safety_flag));
  end if;
  return new;
end; $$;
drop trigger if exists tickets_audit on public.repair_tickets;
create trigger tickets_audit after insert or update on public.repair_tickets
  for each row execute function public.ticket_audit();

-- Estimate lines can only change while their version is a draft.
create or replace function public.estimate_item_guard()
returns trigger language plpgsql set search_path = public
as $$
declare v record; r public.estimate_items;
begin
  r := case when tg_op = 'DELETE' then old else new end;
  if tg_op = 'UPDATE' and new.estimate_version_id <> old.estimate_version_id then
    raise exception 'A line cannot move to a different estimate.';
  end if;
  select status, shop_id into v from public.estimate_versions where id = r.estimate_version_id;
  if v.shop_id is null or v.shop_id <> r.shop_id then raise exception 'Estimate not found in this shop.'; end if;
  if v.status <> 'draft' then
    raise exception 'This estimate version is locked (%). Start a new version to make changes.', v.status;
  end if;
  if tg_op <> 'DELETE' and new.inventory_item_id is not null and not exists (
    select 1 from public.inventory_items i where i.id = new.inventory_item_id and i.shop_id = new.shop_id) then
    raise exception 'Stock item not found in this shop.';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end; $$;
drop trigger if exists estimate_items_guard on public.estimate_items;
create trigger estimate_items_guard before insert or update or delete on public.estimate_items
  for each row execute function public.estimate_item_guard();

-- Stock: quantity changes only through the movement ledger.
create or replace function public.inventory_qty_guard()
returns trigger language plpgsql set search_path = public
as $$ begin
  if new.qty_on_hand is distinct from old.qty_on_hand and coalesce(current_setting('ebp.qty_ok', true), '') <> '1' then
    raise exception 'Stock counts change through Receive or Adjust, so every change is in the stock history.';
  end if;
  return new;
end; $$;
drop trigger if exists inventory_qty_guard on public.inventory_items;
create trigger inventory_qty_guard before update on public.inventory_items
  for each row execute function public.inventory_qty_guard();

-- A new item created with a starting count gets an 'initial' ledger line.
create or replace function public.inventory_initial_movement()
returns trigger language plpgsql security definer set search_path = public
as $$ begin
  if new.qty_on_hand <> 0 then
    insert into public.inventory_movements(shop_id, inventory_item_id, delta, reason, qty_after, note, actor_id)
    values (new.shop_id, new.id, new.qty_on_hand, 'initial', new.qty_on_hand, 'Starting count', auth.uid());
  end if;
  return new;
end; $$;
drop trigger if exists inventory_initial on public.inventory_items;
create trigger inventory_initial after insert on public.inventory_items
  for each row execute function public.inventory_initial_movement();

-- Each movement updates the item's count and records the balance after it.
create or replace function public.movement_apply()
returns trigger language plpgsql security definer set search_path = public
as $$
declare q numeric;
begin
  new.actor_id := coalesce(new.actor_id, auth.uid());
  if new.reason = 'initial' then return new; end if;
  perform set_config('ebp.qty_ok', '1', true);
  update public.inventory_items set qty_on_hand = qty_on_hand + new.delta
    where id = new.inventory_item_id returning qty_on_hand into q;
  perform set_config('ebp.qty_ok', '', true);
  new.qty_after := q;
  return new;
end; $$;
drop trigger if exists movements_apply on public.inventory_movements;
create trigger movements_apply before insert on public.inventory_movements
  for each row execute function public.movement_apply();

-- ---------------------------------------------------------------------
-- 8. Functions the app calls (each checks membership first)
-- ---------------------------------------------------------------------

-- Status change with optional note. Rules live in the ticket trigger.
create or replace function public.set_ticket_status(p_ticket uuid, p_status text, p_note text default null)
returns void language plpgsql security definer set search_path = public
as $$
declare s uuid;
begin
  select shop_id into s from public.repair_tickets where id = p_ticket;
  perform public.require_member(s);
  perform set_config('ebp.status_note', coalesce(left(p_note, 500), ''), true);
  update public.repair_tickets set status = p_status where id = p_ticket;
  perform set_config('ebp.status_note', '', true);
end; $$;

create or replace function public.save_inspection(p_ticket uuid, p_findings text)
returns void language plpgsql security definer set search_path = public
as $$
declare s uuid; old_text text;
begin
  select shop_id into s from public.repair_tickets where id = p_ticket;
  perform public.require_member(s);
  select findings into old_text from public.ticket_inspections where ticket_id = p_ticket;
  if old_text is not distinct from coalesce(p_findings, '') then return; end if;
  insert into public.ticket_inspections(shop_id, ticket_id, findings, updated_by)
  values (s, p_ticket, coalesce(left(p_findings, 10000), ''), auth.uid())
  on conflict (ticket_id) do update set findings = excluded.findings, updated_by = excluded.updated_by;
  perform public.log_activity(s, p_ticket, 'inspection_saved',
    jsonb_build_object('previous', old_text, 'length', length(coalesce(p_findings, ''))));
end; $$;

-- New draft estimate version. Copies the lines of p_copy_from (or of the
-- latest version in the same scope). A pending version in the same scope
-- becomes 'superseded' so it can no longer be approved by mistake.
create or replace function public.create_estimate_version(p_ticket uuid, p_change_order uuid default null, p_copy_from uuid default null)
returns uuid language plpgsql security definer set search_path = public
as $$
declare s uuid; k text; nv integer; src uuid; new_id uuid; rate numeric; co record;
begin
  select shop_id into s from public.repair_tickets where id = p_ticket;
  perform public.require_member(s);
  k := case when p_change_order is null then 'initial' else 'change_order' end;
  if k = 'change_order' then
    select * into co from public.change_orders where id = p_change_order and ticket_id = p_ticket;
    if co.id is null then raise exception 'Change order not found on this ticket.'; end if;
    if co.status = 'approved' then raise exception 'This change order is already approved. Add a new change order for more work.'; end if;
  else
    if exists (select 1 from public.estimate_versions where ticket_id = p_ticket and kind = 'initial' and status = 'approved') then
      raise exception 'The estimate is already approved. Extra work goes on a change order so the approval is never overwritten.';
    end if;
  end if;
  if exists (select 1 from public.estimate_versions where ticket_id = p_ticket and kind = k
             and change_order_id is not distinct from p_change_order and status = 'draft') then
    raise exception 'There is already a draft version. Finish or send that one first.';
  end if;

  src := p_copy_from;
  if src is null then
    select id into src from public.estimate_versions
     where ticket_id = p_ticket and kind = k and change_order_id is not distinct from p_change_order
     order by version_no desc limit 1;
  elsif not exists (select 1 from public.estimate_versions where id = src and ticket_id = p_ticket) then
    raise exception 'Version to copy not found on this ticket.';
  end if;

  update public.estimate_versions set status = 'superseded'
   where ticket_id = p_ticket and kind = k and change_order_id is not distinct from p_change_order and status = 'pending';

  select coalesce(max(version_no), 0) + 1 into nv from public.estimate_versions where ticket_id = p_ticket;
  select coalesce((select tax_rate from public.estimate_versions where id = src), default_tax_rate) into rate
    from public.shops where id = s;

  insert into public.estimate_versions(shop_id, ticket_id, change_order_id, kind, version_no, tax_rate, copied_from, created_by)
  values (s, p_ticket, p_change_order, k, nv, rate, src, auth.uid()) returning id into new_id;

  if src is not null then
    insert into public.estimate_items(shop_id, estimate_version_id, kind, description, inventory_item_id, qty, unit_price, taxable, sort)
    select shop_id, new_id, kind, description, inventory_item_id, qty, unit_price, taxable, sort
      from public.estimate_items where estimate_version_id = src;
  end if;
  if k = 'change_order' then update public.change_orders set status = 'draft' where id = p_change_order; end if;

  perform public.log_activity(s, p_ticket, 'estimate_version_created',
    jsonb_build_object('version_no', nv, 'kind', k, 'copied_from', src, 'change_order_id', p_change_order));
  return new_id;
end; $$;

create or replace function public.set_estimate_tax_rate(p_version uuid, p_rate numeric)
returns void language plpgsql security definer set search_path = public
as $$
declare v record;
begin
  select * into v from public.estimate_versions where id = p_version;
  perform public.require_member(v.shop_id);
  if v.status <> 'draft' then raise exception 'This estimate version is locked.'; end if;
  if p_rate is null or p_rate < 0 or p_rate >= 0.5 then raise exception 'Tax rate must be between 0%% and 50%%.'; end if;
  update public.estimate_versions set tax_rate = round(p_rate, 4) where id = p_version;
end; $$;

-- Totals, same rounding as shop/logic.js: each line rounded to the cent,
-- tax on the taxable subtotal rounded to the cent.
create or replace function public.estimate_totals(p_version uuid)
returns table(subtotal numeric, taxable numeric, tax numeric, total numeric)
language sql stable set search_path = public
as $$
  with l as (
    select round(i.qty * i.unit_price, 2) amt, i.taxable from public.estimate_items i where i.estimate_version_id = p_version
  ), s as (
    select coalesce(sum(amt), 0) sub, coalesce(sum(amt) filter (where taxable), 0) tx from l
  )
  select s.sub, s.tx, round(s.tx * v.tax_rate, 2), s.sub + round(s.tx * v.tax_rate, 2)
    from s, public.estimate_versions v where v.id = p_version
$$;

-- Lock a draft and mark it waiting for a decision.
create or replace function public.submit_estimate(p_version uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare v record; t record; tot record;
begin
  select * into v from public.estimate_versions where id = p_version for update;
  perform public.require_member(v.shop_id);
  if v.status <> 'draft' then raise exception 'Only a draft can be sent for approval.'; end if;
  if not exists (select 1 from public.estimate_items where estimate_version_id = p_version) then
    raise exception 'Add at least one line before sending.';
  end if;
  select * into tot from public.estimate_totals(p_version);
  update public.estimate_versions set status = 'pending', submitted_at = now(),
         subtotal = tot.subtotal, tax = tot.tax, total = tot.total
   where id = p_version;
  if v.kind = 'change_order' then
    update public.change_orders set status = 'pending' where id = v.change_order_id;
  else
    select * into t from public.repair_tickets where id = v.ticket_id;
    if t.status in ('checked_in', 'inspection') then
      if t.status = 'checked_in' then update public.repair_tickets set status = 'inspection' where id = t.id; end if;
      update public.repair_tickets set status = 'estimate_pending' where id = t.id;
    end if;
  end if;
  perform public.log_activity(v.shop_id, v.ticket_id, 'estimate_submitted',
    jsonb_build_object('version_no', v.version_no, 'kind', v.kind, 'total', tot.total));
end; $$;

-- PILOT SIMULATION: staff records what the customer decided. Applies to
-- exactly one version. An initial approval never covers change orders,
-- and a change-order approval never touches the initial estimate.
create or replace function public.record_approval(p_version uuid, p_decision text, p_note text default null)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v record; t record; ev uuid;
begin
  select * into v from public.estimate_versions where id = p_version for update;
  perform public.require_member(v.shop_id);
  if p_decision not in ('approved', 'declined', 'change_requested') then raise exception 'Unknown decision.'; end if;
  if v.status <> 'pending' then
    raise exception 'Only a version waiting for a decision can be approved or declined (this one is %).', v.status;
  end if;

  insert into public.approval_events(shop_id, ticket_id, estimate_version_id, decision, note, total_at_decision, actor_id)
  values (v.shop_id, v.ticket_id, v.id, p_decision, left(p_note, 1000), v.total, auth.uid()) returning id into ev;
  update public.estimate_versions set status = p_decision, decided_at = now() where id = v.id;

  if v.kind = 'change_order' then
    update public.change_orders set status = p_decision where id = v.change_order_id;
  elsif p_decision = 'approved' then
    select * into t from public.repair_tickets where id = v.ticket_id;
    if t.status = 'estimate_pending' then
      update public.repair_tickets set status = 'approved' where id = t.id;
    end if;
  end if;

  if p_decision = 'approved' then
    -- Stock-linked part lines become planned part usage (not deducted yet).
    insert into public.ticket_part_usage(shop_id, ticket_id, inventory_item_id, estimate_item_id, qty, added_by)
    select i.shop_id, v.ticket_id, i.inventory_item_id, i.id, i.qty, auth.uid()
      from public.estimate_items i
     where i.estimate_version_id = v.id and i.inventory_item_id is not null
    on conflict (estimate_item_id) do nothing;
  end if;

  perform public.log_activity(v.shop_id, v.ticket_id, 'approval_recorded',
    jsonb_build_object('decision', p_decision, 'version_no', v.version_no, 'kind', v.kind,
                       'total', v.total, 'method', 'pilot_simulation', 'note', left(p_note, 1000)));
  return ev;
end; $$;

create or replace function public.create_change_order(p_ticket uuid, p_reason text)
returns uuid language plpgsql security definer set search_path = public
as $$
declare s uuid; co uuid; n integer; st text;
begin
  select shop_id, status into s, st from public.repair_tickets where id = p_ticket;
  perform public.require_member(s);
  if st in ('completed', 'cancelled') then raise exception 'This ticket is closed.'; end if;
  if not exists (select 1 from public.estimate_versions where ticket_id = p_ticket and kind = 'initial' and status = 'approved') then
    raise exception 'Change orders are for extra work after the first estimate is approved. Edit the estimate instead.';
  end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Say what the extra work is for.'; end if;
  select coalesce(max(co_number), 0) + 1 into n from public.change_orders where ticket_id = p_ticket;
  insert into public.change_orders(shop_id, ticket_id, co_number, reason, created_by)
  values (s, p_ticket, n, trim(p_reason), auth.uid()) returning id into co;
  perform public.log_activity(s, p_ticket, 'change_order_created', jsonb_build_object('co_number', n, 'reason', trim(p_reason)));
  perform public.create_estimate_version(p_ticket, co, null);
  return co;
end; $$;

-- Parts used on a ticket (planned until deducted).
create or replace function public.add_part_usage(p_ticket uuid, p_item uuid, p_qty numeric)
returns uuid language plpgsql security definer set search_path = public
as $$
declare s uuid; u uuid;
begin
  select shop_id into s from public.repair_tickets where id = p_ticket;
  perform public.require_member(s);
  if p_qty is null or p_qty <= 0 then raise exception 'Quantity must be more than zero.'; end if;
  insert into public.ticket_part_usage(shop_id, ticket_id, inventory_item_id, qty, added_by)
  values (s, p_ticket, p_item, p_qty, auth.uid()) returning id into u;
  perform public.log_activity(s, p_ticket, 'part_added', jsonb_build_object('item', p_item, 'qty', p_qty));
  return u;
end; $$;

create or replace function public.remove_part_usage(p_usage uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare u record;
begin
  select * into u from public.ticket_part_usage where id = p_usage for update;
  perform public.require_member(u.shop_id);
  if u.consumed_at is not null then
    raise exception 'Already taken out of stock. Use Adjust on the stock item to put it back.';
  end if;
  if u.estimate_item_id is not null then
    raise exception 'This part came from an approved estimate and stays on the record.';
  end if;
  delete from public.ticket_part_usage where id = p_usage;
  perform public.log_activity(u.shop_id, u.ticket_id, 'part_removed', jsonb_build_object('item', u.inventory_item_id, 'qty', u.qty));
end; $$;

-- Take one planned part out of stock. Second call fails, never double counts.
create or replace function public.consume_part_usage(p_usage uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare u record; have numeric; nm text; mv uuid;
begin
  select * into u from public.ticket_part_usage where id = p_usage for update;
  perform public.require_member(u.shop_id);
  if u.consumed_at is not null then raise exception 'Already taken out of stock.'; end if;
  select qty_on_hand, name into have, nm from public.inventory_items where id = u.inventory_item_id for update;
  if have < u.qty then
    raise exception 'Not enough % in stock: % on hand, % needed. Receive or adjust stock first.', nm, have, u.qty;
  end if;
  insert into public.inventory_movements(shop_id, inventory_item_id, delta, reason, ticket_id, part_usage_id, note, actor_id)
  values (u.shop_id, u.inventory_item_id, -u.qty, 'consume', u.ticket_id, u.id, 'Used on ticket', auth.uid())
  returning id into mv;
  update public.ticket_part_usage set consumed_at = now(), consumed_by = auth.uid(), consumed_movement_id = mv where id = u.id;
  perform public.log_activity(u.shop_id, u.ticket_id, 'part_consumed', jsonb_build_object('item', u.inventory_item_id, 'qty', u.qty, 'name', nm));
end; $$;

create or replace function public.consume_ticket_parts(p_ticket uuid)
returns integer language plpgsql security definer set search_path = public
as $$
declare s uuid; r record; n integer := 0;
begin
  select shop_id into s from public.repair_tickets where id = p_ticket;
  perform public.require_member(s);
  for r in select id from public.ticket_part_usage where ticket_id = p_ticket and consumed_at is null order by created_at loop
    perform public.consume_part_usage(r.id);
    n := n + 1;
  end loop;
  return n;
end; $$;

-- Receive or count-correct stock.
create or replace function public.adjust_inventory(p_item uuid, p_delta numeric, p_reason text, p_note text default null)
returns numeric language plpgsql security definer set search_path = public
as $$
declare s uuid; q numeric; have numeric;
begin
  select shop_id, qty_on_hand into s, have from public.inventory_items where id = p_item for update;
  perform public.require_member(s);
  if p_reason not in ('receive', 'adjust') then raise exception 'Reason must be receive or adjust.'; end if;
  if p_delta is null or p_delta = 0 then raise exception 'Enter a quantity.'; end if;
  if p_reason = 'receive' and p_delta < 0 then raise exception 'Received quantity must be positive.'; end if;
  if have + p_delta < 0 then raise exception 'That would leave % on hand. Stock cannot go below zero.', have + p_delta; end if;
  insert into public.inventory_movements(shop_id, inventory_item_id, delta, reason, note, actor_id)
  values (s, p_item, p_delta, p_reason, left(p_note, 500), auth.uid())
  returning qty_after into q;
  return q;
end; $$;

-- ---------------------------------------------------------------------
-- 9. Shop settings and membership
-- ---------------------------------------------------------------------
create or replace function public.update_shop_settings(p_shop uuid, p_name text, p_tax_rate numeric)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_member(p_shop);
  if not exists (select 1 from public.shop_members where shop_id = p_shop and user_id = auth.uid() and role in ('owner', 'manager')) then
    raise exception 'Only the owner or a manager can change shop settings.' using errcode = '42501';
  end if;
  if coalesce(length(trim(p_name)), 0) not between 1 and 120 then raise exception 'Shop name must be 1 to 120 characters.'; end if;
  if p_tax_rate is null or p_tax_rate < 0 or p_tax_rate >= 0.5 then raise exception 'Tax rate must be between 0%% and 50%%.'; end if;
  update public.shops set name = trim(p_name), default_tax_rate = round(p_tax_rate, 4) where id = p_shop;
end; $$;

create or replace function public.list_shop_members(p_shop uuid)
returns table(user_id uuid, email text, role text, joined_at timestamptz)
language plpgsql stable security definer set search_path = public
as $$ begin
  perform public.require_member(p_shop);
  return query select m.user_id, u.email::text, m.role, m.created_at
    from public.shop_members m left join auth.users u on u.id = m.user_id
   where m.shop_id = p_shop order by m.created_at;
end; $$;

-- Join codes: owner shares a code with staff; they enter it after signing up.
create or replace function public.regenerate_join_code(p_shop uuid)
returns text language plpgsql security definer set search_path = public
as $$
declare c text;
begin
  perform public.require_owner(p_shop);
  c := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12));
  update public.shops set join_code = c where id = p_shop;
  return c;
end; $$;

create or replace function public.disable_join_code(p_shop uuid)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_owner(p_shop);
  update public.shops set join_code = null where id = p_shop;
end; $$;

create or replace function public.get_join_code(p_shop uuid)
returns text language plpgsql stable security definer set search_path = public
as $$ begin
  perform public.require_owner(p_shop);
  return (select join_code from public.shops where id = p_shop);
end; $$;

create or replace function public.join_shop_with_code(p_code text)
returns uuid language plpgsql security definer set search_path = public
as $$
declare s uuid;
begin
  if auth.uid() is null then raise exception 'Please sign in again.' using errcode = '42501'; end if;
  if coalesce(length(trim(p_code)), 0) <> 12 then raise exception 'That code is not valid.'; end if;
  select id into s from public.shops where join_code = upper(trim(p_code));
  if s is null then raise exception 'That code is not valid.'; end if;
  insert into public.shop_members(shop_id, user_id, role) values (s, auth.uid(), 'front_desk')
  on conflict (shop_id, user_id) do nothing;
  return s;
end; $$;

create or replace function public.set_member_role(p_shop uuid, p_user uuid, p_role text)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_owner(p_shop);
  if p_role not in ('owner', 'manager', 'mechanic', 'front_desk') then raise exception 'Unknown role.'; end if;
  if p_role <> 'owner' and exists (select 1 from public.shop_members where shop_id = p_shop and user_id = p_user and role = 'owner')
     and (select count(*) from public.shop_members where shop_id = p_shop and role = 'owner') = 1 then
    raise exception 'A shop needs at least one owner.';
  end if;
  update public.shop_members set role = p_role where shop_id = p_shop and user_id = p_user;
end; $$;

create or replace function public.remove_member(p_shop uuid, p_user uuid)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_owner(p_shop);
  if exists (select 1 from public.shop_members where shop_id = p_shop and user_id = p_user and role = 'owner')
     and (select count(*) from public.shop_members where shop_id = p_shop and role = 'owner') = 1 then
    raise exception 'A shop needs at least one owner.';
  end if;
  delete from public.shop_members where shop_id = p_shop and user_id = p_user;
end; $$;

-- ---------------------------------------------------------------------
-- 10. Demo mode: practice data goes ONLY into a separate shop marked demo
-- ---------------------------------------------------------------------
create or replace function public.create_demo_shop()
returns uuid language plpgsql security definer set search_path = public
as $$
declare s uuid; c1 uuid; c2 uuid; c3 uuid; b1 uuid; b2 uuid; b3 uuid; i1 uuid; i2 uuid; i3 uuid;
        t1 uuid; t2 uuid; t3 uuid; v uuid;
begin
  if auth.uid() is null then raise exception 'Please sign in again.' using errcode = '42501'; end if;
  insert into public.shops(name, is_demo, default_tax_rate) values ('DEMO — Practice Shop', true, 0.065) returning id into s;
  insert into public.shop_members(shop_id, user_id, role) values (s, auth.uid(), 'owner');

  insert into public.customers(shop_id, name, phone, email) values (s, 'Test Customer One', '555-010-0001', 'one@example.com') returning id into c1;
  insert into public.customers(shop_id, name, phone, email) values (s, 'Test Customer Two', '555-010-0002', null) returning id into c2;
  insert into public.customers(shop_id, name, phone, email) values (s, 'Test Customer Three', '555-010-0003', 'three@example.com') returning id into c3;

  insert into public.bikes(shop_id, customer_id, name, brand, model, model_year, bike_type, serial_number, odometer)
    values (s, c1, 'Demo Cruiser 750', 'Demo', 'Cruiser 750', '2024', 'Cruiser', 'DEMO-SN-0001', 1240) returning id into b1;
  insert into public.bikes(shop_id, customer_id, name, brand, model, model_year, bike_type, serial_number, odometer)
    values (s, c2, 'Demo Fat Tire 1000', 'Demo', 'Fat Tire 1000', '2025', 'Fat tire', 'DEMO-SN-0002', 310) returning id into b2;
  insert into public.bikes(shop_id, customer_id, name, brand, model, model_year, bike_type, serial_number, odometer, odometer_unit)
    values (s, c3, 'Demo Trike 500', 'Demo', 'Trike 500', '2023', 'Trike', 'DEMO-SN-0003', 2100, 'km') returning id into b3;

  insert into public.inventory_items(shop_id, sku, name, supplier, cost, sale_price, qty_on_hand, low_stock_threshold)
    values (s, 'DEMO-TUBE-20X4', 'Inner tube 20 x 4.0', 'Demo Supply', 6.50, 14.99, 12, 4) returning id into i1;
  insert into public.inventory_items(shop_id, sku, name, supplier, cost, sale_price, qty_on_hand, low_stock_threshold)
    values (s, 'DEMO-PADS-RES', 'Disc brake pads (resin)', 'Demo Supply', 9.00, 24.99, 3, 4) returning id into i2;
  insert into public.inventory_items(shop_id, sku, name, supplier, cost, sale_price, qty_on_hand, low_stock_threshold)
    values (s, 'DEMO-CHAIN-8', '8-speed chain', 'Demo Supply', 14.00, 34.99, 5, 2) returning id into i3;

  insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint, intake_condition)
    values (s, c1, b1, 'Flat rear tire', 'Scuffed paint on top tube') returning id into t1;
  insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint, intake_condition, safety_flag)
    values (s, c2, b2, 'Brakes squeal and feel weak', 'Good overall', true) returning id into t2;
  insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint, priority)
    values (s, c3, b3, 'Chain skipping under load', 'rush') returning id into t3;

  perform public.set_ticket_status(t2, 'inspection', 'Demo data');
  perform public.save_inspection(t2, 'Front and rear pads worn to 1 mm. Rotors OK.');
  v := public.create_estimate_version(t2, null, null);
  insert into public.estimate_items(shop_id, estimate_version_id, kind, description, inventory_item_id, qty, unit_price, taxable, sort)
    values (s, v, 'part', 'Disc brake pads (resin)', i2, 2, 24.99, true, 1),
           (s, v, 'labor', 'Replace pads and bed in', null, 1, 45.00, false, 2);
  perform public.submit_estimate(v);
  return s;
end; $$;

-- ---------------------------------------------------------------------
-- 11. Function permissions: signed-in users only, never anon
-- ---------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'require_member(uuid)', 'require_owner(uuid)', 'set_ticket_status(uuid,text,text)', 'save_inspection(uuid,text)',
    'create_estimate_version(uuid,uuid,uuid)', 'set_estimate_tax_rate(uuid,numeric)', 'estimate_totals(uuid)',
    'submit_estimate(uuid)', 'record_approval(uuid,text,text)', 'create_change_order(uuid,text)',
    'add_part_usage(uuid,uuid,numeric)', 'remove_part_usage(uuid)', 'consume_part_usage(uuid)', 'consume_ticket_parts(uuid)',
    'adjust_inventory(uuid,numeric,text,text)', 'update_shop_settings(uuid,text,numeric)', 'list_shop_members(uuid)',
    'regenerate_join_code(uuid)', 'disable_join_code(uuid)', 'get_join_code(uuid)', 'join_shop_with_code(text)',
    'set_member_role(uuid,uuid,text)', 'remove_member(uuid,uuid)', 'create_demo_shop()',
    'create_shop_workspace(text)', 'is_shop_member(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  -- internal only: never callable from the app
  foreach f in array array['log_activity(uuid,uuid,text,jsonb)', 'new_passport_code()', 'enforce_same_shop()',
    'ticket_before_insert()', 'ticket_before_update()', 'ticket_audit()', 'estimate_item_guard()', 'inventory_qty_guard()',
    'inventory_initial_movement()', 'movement_apply()', 'activity_check_ticket()', 'touch_updated_at()',
    'validate_bike_customer_shop()', 'validate_ticket_relationships()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
end $$;
-- the passport-code default runs as the inserting user
grant execute on function public.new_passport_code() to authenticated;
