-- =====================================================================
-- eRideID · 018: Theft Protection plans a shop sells to bike owners.
-- The shop installs a tamper-evident sticker + hidden backup sticker,
-- documents the bike, and promises same-day stolen reporting and
-- recovery help for the plan term (default 24 months, default $29.95).
-- Stolen reporting itself stays free for every bike; the plan is the
-- shop's paid service. NOT insurance; nothing here promises recovery.
-- Needs 014. Safe to run more than once.
-- =====================================================================

alter table public.shops add column if not exists protection_price numeric(8,2) not null default 29.95
  check (protection_price >= 0 and protection_price <= 10000);
alter table public.shops add column if not exists protection_months integer not null default 24
  check (protection_months between 1 and 120);

create table if not exists public.bike_protection_plans (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  bike_id uuid not null references public.bikes(id) on delete cascade,
  starts_on date not null default current_date,
  ends_on date not null,
  price numeric(8,2) not null check (price >= 0 and price <= 10000),
  months integer not null check (months between 1 and 120),
  certificate_no text not null unique,
  hidden_sticker boolean not null default true,
  marks text check (marks is null or length(marks) <= 1000),
  sold_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by uuid references auth.users(id) on delete set null,
  check (ends_on > starts_on)
);
create index if not exists protection_shop_end on public.bike_protection_plans(shop_id, ends_on);
create index if not exists protection_bike on public.bike_protection_plans(bike_id, ends_on desc);
create index if not exists protection_sold_by on public.bike_protection_plans(sold_by);
create index if not exists protection_cancelled_by on public.bike_protection_plans(cancelled_by);
alter table public.bike_protection_plans enable row level security;
revoke all on public.bike_protection_plans from anon, authenticated;
grant select on public.bike_protection_plans to authenticated;
drop policy if exists protection_member_select on public.bike_protection_plans;
create policy protection_member_select on public.bike_protection_plans for select to authenticated
  using (public.is_shop_member(shop_id));

-- Owner sets the shop's default price and term.
create or replace function public.set_protection_defaults(p_shop uuid, p_price numeric, p_months integer)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_owner(p_shop);
  if p_price is null or p_price < 0 or p_price > 10000 then raise exception 'Enter a price between $0 and $10,000.'; end if;
  if p_months is null or p_months < 1 or p_months > 120 then raise exception 'Enter a term between 1 and 120 months.'; end if;
  update public.shops set protection_price = round(p_price, 2), protection_months = p_months where id = p_shop;
end; $$;

-- Sell (or renew) a plan. A renewal starts the day after the current plan ends.
-- p_start is the shop's local date (the server runs on UTC); it may differ from the server's date by one day at most.
drop function if exists public.sell_protection(uuid, numeric, integer, boolean, text);
create or replace function public.sell_protection(p_bike uuid, p_price numeric default null, p_months integer default null,
                                                 p_hidden boolean default true, p_marks text default null, p_start date default null)
returns uuid language plpgsql security definer set search_path = public
as $$
declare b record; s record; cur record; st date; mo integer; pr numeric; pid uuid; cert text;
begin
  select * into b from public.bikes where id = p_bike;
  if not found then raise exception 'Bike not found.'; end if;
  perform public.require_member(b.shop_id);
  if not public.shop_is_writable(b.shop_id) then
    raise exception 'READ_ONLY_SHOP: This shop is read-only because its free trial has ended or its subscription is not active. Go to Settings → Billing to subscribe.' using errcode = 'P0001';
  end if;
  if b.archived_at is not null then raise exception 'This bike is archived. Restore it first.'; end if;
  select * into s from public.shops where id = b.shop_id;
  mo := coalesce(p_months, s.protection_months);
  pr := round(coalesce(p_price, s.protection_price), 2);
  if mo < 1 or mo > 120 then raise exception 'Enter a term between 1 and 120 months.'; end if;
  if pr < 0 or pr > 10000 then raise exception 'Enter a price between $0 and $10,000.'; end if;
  select * into cur from public.bike_protection_plans
   where bike_id = b.id and cancelled_at is null and ends_on >= current_date - 1 order by ends_on desc limit 1;
  if p_start is not null and abs(p_start - current_date) > 1 then raise exception 'Check the date on this device.'; end if;
  st := case when cur.id is not null then cur.ends_on + 1 else coalesce(p_start, current_date) end;
  if cur.id is not null and cur.ends_on > current_date + 60 then
    raise exception 'This bike is already protected until %. Renew within 60 days of that date.', to_char(cur.ends_on, 'FMMonth FMDD, YYYY');
  end if;
  cert := 'TP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
  insert into public.bike_protection_plans(shop_id, bike_id, starts_on, ends_on, price, months, certificate_no, hidden_sticker, marks, sold_by)
  values (b.shop_id, b.id, st, (st + make_interval(months => mo))::date, pr, mo, cert, coalesce(p_hidden, true),
          nullif(left(trim(coalesce(p_marks, '')), 1000), ''), auth.uid())
  returning id into pid;
  return pid;
end; $$;

create or replace function public.cancel_protection(p_plan uuid)
returns void language plpgsql security definer set search_path = public
as $$
declare p record;
begin
  select * into p from public.bike_protection_plans where id = p_plan;
  if not found then raise exception 'Plan not found.'; end if;
  perform public.require_owner(p.shop_id);
  if p.cancelled_at is not null then raise exception 'This plan is already cancelled.'; end if;
  update public.bike_protection_plans set cancelled_at = now(), cancelled_by = auth.uid() where id = p_plan;
end; $$;

-- Public sticker page: add "protected until" (no price, no owner details).
create or replace function public.public_bike(p_code text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare b record; s record; r record; pl record; code text;
begin
  code := upper(trim(coalesce(p_code, '')));
  if code !~ '^EBP-[0-9A-F]{10}$' then return jsonb_build_object('status', 'unknown'); end if;
  select * into b from public.bikes where passport_code = code limit 1;
  if not found then return jsonb_build_object('status', 'unknown'); end if;
  select * into s from public.shops where id = b.shop_id;
  if s.is_demo then return jsonb_build_object('status', 'unknown'); end if;
  select * into r from public.bike_theft_reports where bike_id = b.id and recovered_at is null limit 1;
  select * into pl from public.bike_protection_plans
   where bike_id = b.id and cancelled_at is null and starts_on <= current_date + 1 and ends_on >= current_date - 1
   order by ends_on desc limit 1;
  return jsonb_build_object(
    'status', case when r.id is not null then 'stolen' else 'registered' end,
    'code', b.passport_code,
    'vehicle', coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name),
    'vehicle_type', b.vehicle_type, 'color', b.color, 'year', b.model_year,
    'shop', s.name, 'shop_phone', s.contact_phone,
    'reported_at', r.reported_at, 'police_report_filed', r.police_report is not null,
    'protected_until', pl.ends_on);
end; $$;

do $$
declare f text;
begin
  foreach f in array array['set_protection_defaults(uuid,numeric,integer)', 'sell_protection(uuid,numeric,integer,boolean,text,date)', 'cancel_protection(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  execute 'revoke all on function public.public_bike(text) from public';
  execute 'grant execute on function public.public_bike(text) to anon, authenticated';
end $$;
