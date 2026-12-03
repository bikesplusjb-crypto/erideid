-- =====================================================================
-- eRideID · 016: public "is this e-bike stolen?" check by serial number.
-- Anyone (no account) can type a frame serial. It answers ONLY for bikes
-- that are currently reported stolen; a registered-but-not-stolen serial
-- returns nothing, so the check can't be used to find where a bike is
-- registered. Never returns owner details or the police report number.
-- Needs 014. Safe to run more than once.
-- =====================================================================
create table if not exists public.public_check_log (
  id bigserial primary key,
  created_at timestamptz not null default now()
);
create index if not exists public_check_log_time on public.public_check_log(created_at);
alter table public.public_check_log enable row level security;
revoke all on public.public_check_log from anon, authenticated;

create or replace function public.public_stolen_serial(p_serial text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare ser text := public.norm_serial(p_serial); n integer; hits jsonb;
begin
  if ser is null or length(ser) < 5 or length(ser) > 40 then
    return jsonb_build_object('status', 'invalid');
  end if;
  -- simple brake on scripted guessing: 600 public checks per minute site-wide
  select count(*) into n from public.public_check_log where created_at > now() - interval '1 minute';
  if n >= 600 then return jsonb_build_object('status', 'busy'); end if;
  insert into public.public_check_log default values;
  delete from public.public_check_log where created_at < now() - interval '1 hour';
  select coalesce(jsonb_agg(jsonb_build_object(
           'vehicle', coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name),
           'vehicle_type', b.vehicle_type, 'color', b.color, 'year', b.model_year,
           'reported_at', r.reported_at, 'police_report_filed', r.police_report is not null,
           'shop', s.name, 'shop_phone', s.contact_phone) order by r.reported_at desc), '[]'::jsonb)
    into hits
    from public.bike_theft_reports r
    join public.bikes b on b.id = r.bike_id
    join public.shops s on s.id = r.shop_id
   where r.recovered_at is null and not s.is_demo and public.norm_serial(b.serial_number) = ser;
  return jsonb_build_object('status', case when jsonb_array_length(hits) > 0 then 'stolen' else 'clear' end, 'matches', hits);
end; $$;
revoke all on function public.public_stolen_serial(text) from public;
grant execute on function public.public_stolen_serial(text) to anon, authenticated;
