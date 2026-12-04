-- =====================================================================
-- eRideID · 020: mail-order Theft Protection kits.
-- A plan can be sold as a kit the owner installs themselves (shipped or
-- picked up). The shop didn't check the bike, so the certificate and
-- wallet card say "Bike details provided by owner".
-- Needs 018. Safe to run more than once.
-- =====================================================================

alter table public.bike_protection_plans add column if not exists owner_installed boolean not null default false;

drop function if exists public.sell_protection(uuid, numeric, integer, boolean, text, date);
create or replace function public.sell_protection(p_bike uuid, p_price numeric default null, p_months integer default null,
                                                 p_hidden boolean default true, p_marks text default null, p_start date default null,
                                                 p_owner_install boolean default false)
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
  insert into public.bike_protection_plans(shop_id, bike_id, starts_on, ends_on, price, months, certificate_no, hidden_sticker, marks, sold_by, owner_installed)
  values (b.shop_id, b.id, st, (st + make_interval(months => mo))::date, pr, mo, cert, coalesce(p_hidden, true),
          nullif(left(trim(coalesce(p_marks, '')), 1000), ''), auth.uid(), coalesce(p_owner_install, false))
  returning id into pid;
  return pid;
end; $$;

revoke all on function public.sell_protection(uuid,numeric,integer,boolean,text,date,boolean) from public, anon;
grant execute on function public.sell_protection(uuid,numeric,integer,boolean,text,date,boolean) to authenticated;
