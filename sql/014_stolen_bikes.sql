-- =====================================================================
-- eRideID · 014: stolen-bike protection
--
-- * A shop reports a bike stolen (for its customer) and marks it recovered.
--   Reports live in their own table so they work even if the shop's plan has
--   lapsed: a theft report is a safety matter, not a billing one.
-- * Anyone who scans the sticker sees a public page (public_bike): registered,
--   or REPORTED STOLEN. Never the owner's name, phone, email or address.
-- * Finders send an anonymous tip (public_bike_tip) that only the shop sees.
-- * Every eRideID shop is a checkpoint: network_stolen_check() looks up a
--   passport code or frame serial number across all shops' open reports.
-- * Demo shops are left out of everything public and network-wide, so a demo
--   can't be used to plant false reports.
-- Needs 012 (shops.contact_phone). Safe to run more than once.
-- =====================================================================

alter table public.bikes add column if not exists color text check (color is null or length(color) <= 60);

-- frame serials compared without spaces, dashes or case: "WTU 123-45x" = "WTU12345X"
create or replace function public.norm_serial(p text) returns text
language sql immutable set search_path = public as $$ select nullif(upper(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g')), '') $$;

create table if not exists public.bike_theft_reports (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  bike_id uuid not null references public.bikes(id) on delete cascade,
  reported_at timestamptz not null default now(),
  police_report text check (police_report is null or length(police_report) <= 80),
  note text check (note is null or length(note) <= 1000),
  reported_by uuid references auth.users(id) on delete set null,
  recovered_at timestamptz,
  recovered_note text check (recovered_note is null or length(recovered_note) <= 1000),
  recovered_by uuid references auth.users(id) on delete set null
);
create unique index if not exists theft_one_open_per_bike on public.bike_theft_reports(bike_id) where recovered_at is null;
create index if not exists theft_shop on public.bike_theft_reports(shop_id, reported_at desc);
create index if not exists theft_reported_by on public.bike_theft_reports(reported_by);
create index if not exists theft_recovered_by on public.bike_theft_reports(recovered_by);
create index if not exists bikes_norm_serial on public.bikes(public.norm_serial(serial_number));
create index if not exists bikes_passport on public.bikes(passport_code);
alter table public.bike_theft_reports enable row level security;
revoke all on public.bike_theft_reports from anon, authenticated;
grant select on public.bike_theft_reports to authenticated;
drop policy if exists theft_member_select on public.bike_theft_reports;
create policy theft_member_select on public.bike_theft_reports for select to authenticated using (public.is_shop_member(shop_id));

create table if not exists public.bike_tips (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  bike_id uuid not null references public.bikes(id) on delete cascade,
  kind text not null check (kind in ('found', 'seen', 'other')),
  message text not null check (length(message) between 2 and 1000),
  contact text check (contact is null or length(contact) <= 120),
  lat numeric(9,6) check (lat is null or lat between -90 and 90),
  lng numeric(9,6) check (lng is null or lng between -180 and 180),
  while_stolen boolean not null default false,
  created_at timestamptz not null default now(),
  read_at timestamptz
);
create index if not exists tips_shop on public.bike_tips(shop_id, created_at desc);
create index if not exists tips_bike on public.bike_tips(bike_id, created_at desc);
alter table public.bike_tips enable row level security;
revoke all on public.bike_tips from anon, authenticated;
grant select on public.bike_tips to authenticated;
drop policy if exists tips_member_select on public.bike_tips;
create policy tips_member_select on public.bike_tips for select to authenticated using (public.is_shop_member(shop_id));

-- shop: report / recover ----------------------------------------------------
create or replace function public.report_stolen(p_bike uuid, p_police text default null, p_note text default null)
returns uuid language plpgsql security definer set search_path = public
as $$
declare b record; rid uuid;
begin
  select * into b from public.bikes where id = p_bike;
  if not found then raise exception 'Bike not found.'; end if;
  perform public.require_member(b.shop_id);
  if exists (select 1 from public.bike_theft_reports where bike_id = p_bike and recovered_at is null) then
    raise exception 'This bike is already reported stolen.';
  end if;
  insert into public.bike_theft_reports(shop_id, bike_id, police_report, note, reported_by)
  values (b.shop_id, b.id, nullif(left(trim(coalesce(p_police, '')), 80), ''), nullif(left(trim(coalesce(p_note, '')), 1000), ''), auth.uid())
  returning id into rid;
  return rid;
end; $$;

create or replace function public.mark_recovered(p_bike uuid, p_note text default null)
returns void language plpgsql security definer set search_path = public
as $$
declare b record;
begin
  select * into b from public.bikes where id = p_bike;
  if not found then raise exception 'Bike not found.'; end if;
  perform public.require_member(b.shop_id);
  update public.bike_theft_reports set recovered_at = now(), recovered_note = nullif(left(trim(coalesce(p_note, '')), 1000), ''), recovered_by = auth.uid()
   where bike_id = p_bike and recovered_at is null;
  if not found then raise exception 'This bike isn''t reported stolen.'; end if;
end; $$;

create or replace function public.mark_tips_read(p_shop uuid)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_member(p_shop);
  update public.bike_tips set read_at = now() where shop_id = p_shop and read_at is null;
end; $$;

-- public: what a scan shows ---------------------------------------------------
create or replace function public.public_bike(p_code text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare b record; s record; r record; code text;
begin
  code := upper(trim(coalesce(p_code, '')));
  if code !~ '^EBP-[0-9A-F]{10}$' then return jsonb_build_object('status', 'unknown'); end if;
  select * into b from public.bikes where passport_code = code limit 1;
  if not found then return jsonb_build_object('status', 'unknown'); end if;
  select * into s from public.shops where id = b.shop_id;
  if s.is_demo then return jsonb_build_object('status', 'unknown'); end if;
  select * into r from public.bike_theft_reports where bike_id = b.id and recovered_at is null limit 1;
  return jsonb_build_object(
    'status', case when r.id is not null then 'stolen' else 'registered' end,
    'code', b.passport_code,
    'vehicle', coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name),
    'vehicle_type', b.vehicle_type, 'color', b.color, 'year', b.model_year,
    'shop', s.name, 'shop_phone', s.contact_phone,
    'reported_at', r.reported_at, 'police_report_filed', r.police_report is not null);
end; $$;

create or replace function public.public_bike_tip(p_code text, p_kind text, p_message text, p_contact text default null, p_lat numeric default null, p_lng numeric default null)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare b record; s record; stolen boolean; n integer; code text;
begin
  code := upper(trim(coalesce(p_code, '')));
  if code !~ '^EBP-[0-9A-F]{10}$' then raise exception 'This sticker code isn''t valid.'; end if;
  if p_kind not in ('found', 'seen', 'other') then raise exception 'Choose what happened.'; end if;
  if p_message is null or length(trim(p_message)) < 2 then raise exception 'Please write a short message.'; end if;
  if length(p_message) > 1000 then raise exception 'Please keep the message under 1000 characters.'; end if;
  if (p_lat is null) <> (p_lng is null) or (p_lat is not null and (p_lat not between -90 and 90 or p_lng not between -180 and 180)) then
    raise exception 'That location isn''t valid.';
  end if;
  select * into b from public.bikes where passport_code = code limit 1;
  if not found then raise exception 'This sticker isn''t registered.'; end if;
  select * into s from public.shops where id = b.shop_id;
  if s.is_demo then raise exception 'This sticker isn''t registered.'; end if;
  select count(*) into n from public.bike_tips where bike_id = b.id and created_at > now() - interval '1 hour';
  if n >= 10 then raise exception 'This bike has had a lot of messages in the last hour. Please try again later or contact the shop directly.'; end if;
  stolen := exists (select 1 from public.bike_theft_reports where bike_id = b.id and recovered_at is null);
  insert into public.bike_tips(shop_id, bike_id, kind, message, contact, lat, lng, while_stolen)
  values (b.shop_id, b.id, p_kind, trim(p_message), nullif(left(trim(coalesce(p_contact, '')), 120), ''),
          round(p_lat, 6), round(p_lng, 6), stolen);
  return jsonb_build_object('ok', true, 'shop', s.name, 'shop_phone', s.contact_phone, 'stolen', stolen);
end; $$;

-- network: any eRideID shop can check a bike against everyone's open theft reports
create or replace function public.network_stolen_check(p_code text default null, p_serial text default null)
returns table(match text, reported_at timestamptz, vehicle text, color text, serial_number text, police_report text,
              reporting_shop text, reporting_shop_phone text, own_shop boolean)
language plpgsql stable security definer set search_path = public
as $$
declare code text := upper(trim(coalesce(p_code, ''))); ser text := public.norm_serial(p_serial);
begin
  if auth.uid() is null or not exists (select 1 from public.shop_members m join public.shops s on s.id = m.shop_id where m.user_id = auth.uid() and not s.is_demo) then
    raise exception 'Only eRideID shops can check the stolen-bike list.' using errcode = '42501';
  end if;
  if code !~ '^EBP-[0-9A-F]{10}$' then code := null; end if;
  if ser is not null and length(ser) < 5 then ser := null; end if;
  if code is null and ser is null then return; end if;
  return query
  select case when b.passport_code = code then 'sticker' else 'serial' end,
         r.reported_at, coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name), b.color, b.serial_number, r.police_report,
         s.name, s.contact_phone, public.is_shop_member(s.id)
    from public.bike_theft_reports r
    join public.bikes b on b.id = r.bike_id
    join public.shops s on s.id = r.shop_id
   where r.recovered_at is null and not s.is_demo
     and ((code is not null and b.passport_code = code) or (ser is not null and public.norm_serial(b.serial_number) = ser))
   order by r.reported_at desc
   limit 10;
end; $$;

-- permissions ---------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['report_stolen(uuid,text,text)', 'mark_recovered(uuid,text)', 'mark_tips_read(uuid)', 'network_stolen_check(text,text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['public_bike(text)', 'public_bike_tip(text,text,text,text,numeric,numeric)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
end $$;
