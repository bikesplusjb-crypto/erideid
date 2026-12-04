-- =====================================================================
-- eRideID · 024: Crash ID. With the owner's OK, the shop adds an
-- emergency contact (and an optional short rider note) to the bike.
-- If the rider is hurt, whoever scans the sticker (or the helmet
-- sticker) sees "Call the rider's emergency contact".
-- Shown only when the owner opted in, and never while the bike is
-- reported stolen (a thief must not get the owner's family's number).
-- Needs 018. Safe to run more than once.
-- =====================================================================

alter table public.bikes add column if not exists crash_contact_name text check (crash_contact_name is null or length(crash_contact_name) <= 80);
alter table public.bikes add column if not exists crash_contact_relation text check (crash_contact_relation is null or length(crash_contact_relation) <= 40);
alter table public.bikes add column if not exists crash_contact_phone text check (crash_contact_phone is null or (length(crash_contact_phone) <= 40 and length(regexp_replace(crash_contact_phone, '[^0-9]', '', 'g')) between 7 and 15));
alter table public.bikes add column if not exists crash_note text check (crash_note is null or length(crash_note) <= 200);
alter table public.bikes add column if not exists crash_public boolean not null default false;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'bikes_crash_public_needs_contact') then
    alter table public.bikes add constraint bikes_crash_public_needs_contact check (not crash_public or (crash_contact_name is not null and crash_contact_phone is not null));
  end if;
end $$;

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
    'protected_until', pl.ends_on,
    'crash', case when b.crash_public and r.id is null and b.archived_at is null then
      jsonb_build_object('name', b.crash_contact_name, 'relation', b.crash_contact_relation, 'phone', b.crash_contact_phone, 'note', b.crash_note) end);
end; $$;

revoke all on function public.public_bike(text) from public;
grant execute on function public.public_bike(text) to anon, authenticated;
