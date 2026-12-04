-- =====================================================================
-- eRideID · 035: family alerts.
-- 1. Crash ID: when someone on a bike's sticker page taps "Call <contact>" or
--    shares their location, the bike's owner (for a kid's bike, the parent who
--    registered it) gets an email right away, with a map link if shared.
-- 2. Ride check-in: a private link per bike, opened on the rider's phone.
--    Leaving / Arrived / I'm OK → the owner gets an email with a map link.
-- Needs 024, 030. Safe to run more than once.
-- =====================================================================

create table if not exists public.rider_alerts (
  id uuid primary key default gen_random_uuid(),
  bike_id uuid not null references public.bikes(id) on delete cascade,
  created_at timestamptz not null default now(),
  action text not null check (action in ('call', 'location', 'leave', 'arrive', 'ok')),
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  accuracy_m integer,
  emailed_at timestamptz,
  email_status text
);
create index if not exists rider_alerts_bike on public.rider_alerts(bike_id, created_at desc);
alter table public.rider_alerts drop constraint if exists rider_alerts_action_check;
alter table public.rider_alerts add constraint rider_alerts_action_check check (action in ('call', 'location', 'leave', 'arrive', 'ok'));
alter table public.rider_alerts enable row level security;
alter table public.bikes add column if not exists checkin_token text unique;
revoke all on public.rider_alerts from anon, authenticated;
grant select on public.rider_alerts to authenticated;
drop policy if exists rider_alerts_member_select on public.rider_alerts;
create policy rider_alerts_member_select on public.rider_alerts for select to authenticated
  using (exists (select 1 from public.bikes b where b.id = bike_id and public.is_shop_member(b.shop_id)));

-- Public: record a Crash ID use from the sticker page. Returns the scan id for the alert call.
create or replace function public.public_crash_scan(p_code text, p_action text, p_lat double precision default null, p_lng double precision default null, p_accuracy integer default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare b record; s record; n integer; sid uuid; code text;
begin
  code := upper(trim(coalesce(p_code, '')));
  if code !~ '^EBP-[0-9A-F]{10}$' or p_action not in ('call', 'location') then return jsonb_build_object('ok', false); end if;
  select * into b from public.bikes where passport_code = code limit 1;
  if not found or not b.crash_public or b.archived_at is not null then return jsonb_build_object('ok', false); end if;
  select * into s from public.shops where id = b.shop_id;
  if s.is_demo then return jsonb_build_object('ok', false); end if;
  if exists (select 1 from public.bike_theft_reports where bike_id = b.id and recovered_at is null) then return jsonb_build_object('ok', false); end if;
  select count(*) into n from public.rider_alerts where bike_id = b.id and created_at > now() - interval '1 hour';
  if n >= 12 then return jsonb_build_object('ok', false, 'busy', true); end if;
  if p_action = 'location' and (p_lat is null or p_lng is null) then return jsonb_build_object('ok', false); end if;
  insert into public.rider_alerts(bike_id, action, lat, lng, accuracy_m)
  values (b.id, p_action, case when p_action = 'location' then p_lat end, case when p_action = 'location' then p_lng end,
          case when p_action = 'location' then least(greatest(coalesce(p_accuracy, 0), 0), 100000) end)
  returning id into sid;
  return jsonb_build_object('ok', true, 'scan', sid);
end; $$;

-- Service only: what to email for one scan. Once per scan, within 10 minutes; a repeat "call"
-- tap within 10 minutes of an emailed one is skipped (locations always go out).
create or replace function public.rider_alert(p_scan uuid)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare c record; b record; s record; cu record;
begin
  select * into c from public.rider_alerts where id = p_scan for update;
  if not found or c.emailed_at is not null or c.email_status is not null or c.created_at < now() - interval '10 minutes' then return null; end if;
  select * into b from public.bikes where id = c.bike_id;
  select * into cu from public.customers where id = b.customer_id;
  select * into s from public.shops where id = b.shop_id;
  if cu.email is null or cu.email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    update public.rider_alerts set email_status = 'no_email' where id = c.id; return null;
  end if;
  if c.action = 'call' and exists (select 1 from public.rider_alerts x where x.bike_id = c.bike_id and x.id <> c.id and x.action = 'call'
       and x.emailed_at > now() - interval '10 minutes') then
    update public.rider_alerts set email_status = 'skipped_repeat' where id = c.id; return null;
  end if;
  update public.rider_alerts set emailed_at = now(), email_status = 'sending' where id = c.id;
  -- (check-ins always go out; only repeat "call" taps are throttled above)
  return jsonb_build_object('to', cu.email, 'owner', cu.name, 'action', c.action, 'at', c.created_at,
    'lat', c.lat, 'lng', c.lng, 'accuracy', c.accuracy_m,
    'bike', coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name), 'color', b.color,
    'contact', b.crash_contact_name, 'contact_phone', b.crash_contact_phone,
    'code', b.passport_code, 'shop', s.name, 'shop_phone', s.contact_phone, 'reply_email', public.shop_alert_email(s.id));
end; $$;

-- Staff: the bike's private ride check-in link token (made on first use; p_new makes a fresh one and kills the old link).
create or replace function public.bike_checkin_token(p_bike uuid, p_new boolean default false)
returns text language plpgsql security definer set search_path = public
as $$
declare b record; t text;
begin
  select * into b from public.bikes where id = p_bike;
  if not found then raise exception 'Bike not found.'; end if;
  perform public.require_member(b.shop_id);
  if b.checkin_token is not null and not p_new then return b.checkin_token; end if;
  if not public.shop_is_writable(b.shop_id) then
    raise exception 'READ_ONLY_SHOP: This shop is read-only because its free trial has ended or its subscription is not active. Go to Settings → Billing to subscribe.' using errcode = 'P0001';
  end if;
  t := replace(gen_random_uuid()::text, '-', '') || left(replace(gen_random_uuid()::text, '-', ''), 8);
  update public.bikes set checkin_token = t where id = b.id;
  return t;
end; $$;

-- Public (rider's phone): what the check-in page shows.
create or replace function public.public_checkin_info(p_token text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare b record; s record; cu record;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{40}$' then return jsonb_build_object('ok', false); end if;
  select * into b from public.bikes where checkin_token = p_token and archived_at is null;
  if not found then return jsonb_build_object('ok', false); end if;
  select * into s from public.shops where id = b.shop_id;
  select * into cu from public.customers where id = b.customer_id;
  return jsonb_build_object('ok', true, 'bike', coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name), 'shop', s.name,
    'has_email', cu.email is not null, 'code', b.passport_code);
end; $$;

-- Public (rider's phone): send a check-in.
create or replace function public.public_checkin(p_token text, p_action text, p_lat double precision default null, p_lng double precision default null, p_accuracy integer default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare b record; n integer; sid uuid;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{40}$' or p_action not in ('leave', 'arrive', 'ok') then return jsonb_build_object('ok', false); end if;
  select * into b from public.bikes where checkin_token = p_token and archived_at is null;
  if not found then return jsonb_build_object('ok', false); end if;
  select count(*) into n from public.rider_alerts where bike_id = b.id and created_at > now() - interval '1 hour';
  if n >= 20 then return jsonb_build_object('ok', false, 'busy', true); end if;
  insert into public.rider_alerts(bike_id, action, lat, lng, accuracy_m)
  values (b.id, p_action, p_lat, p_lng, case when p_lat is not null then least(greatest(coalesce(p_accuracy, 0), 0), 100000) end)
  returning id into sid;
  return jsonb_build_object('ok', true, 'scan', sid);
end; $$;

create or replace function public.mark_rider_alert(p_scan uuid, p_status text)
returns void language sql security definer set search_path = public
as $$ update public.rider_alerts set email_status = left(p_status, 200) where id = p_scan $$;

do $$
begin
  execute 'revoke all on function public.public_crash_scan(text,text,double precision,double precision,integer) from public';
  execute 'grant execute on function public.public_crash_scan(text,text,double precision,double precision,integer) to anon, authenticated';
  execute 'revoke all on function public.bike_checkin_token(uuid,boolean) from public, anon';
  execute 'grant execute on function public.bike_checkin_token(uuid,boolean) to authenticated';
  execute 'revoke all on function public.public_checkin_info(text) from public';
  execute 'grant execute on function public.public_checkin_info(text) to anon, authenticated';
  execute 'revoke all on function public.public_checkin(text,text,double precision,double precision,integer) from public';
  execute 'grant execute on function public.public_checkin(text,text,double precision,double precision,integer) to anon, authenticated';
  execute 'revoke all on function public.rider_alert(uuid) from public, anon, authenticated';
  execute 'grant execute on function public.rider_alert(uuid) to service_role';
  execute 'revoke all on function public.mark_rider_alert(uuid,text) from public, anon, authenticated';
  execute 'grant execute on function public.mark_rider_alert(uuid,text) to service_role';
end $$;
