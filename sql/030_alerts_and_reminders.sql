-- =====================================================================
-- eRideID · 030: emails that happen on their own.
--   1. New kit order → email to the shop (reply-to address, or the owner's
--      sign-in email).
--   2. Theft Protection renewal reminder → email to the customer about
--      30 days before the plan ends (once per plan), if the shop has
--      reminders on and the customer has an email address.
-- The "alerts" Edge Function sends them through Resend. These functions are
-- only callable with the service key (the Edge Function), never by the app
-- or visitors. Needs 018, 022, 028.
-- =====================================================================

alter table public.kit_orders add column if not exists notified_at timestamptz;
alter table public.shops add column if not exists renewal_emails boolean not null default true;

create table if not exists public.protection_reminders (
  plan_id uuid primary key references public.bike_protection_plans(id) on delete cascade,
  shop_id uuid not null references public.shops(id) on delete cascade,
  sent_at timestamptz not null default now(),
  status text not null check (status in ('sent', 'failed', 'skipped')),
  error text check (error is null or length(error) <= 300)
);
create index if not exists protection_reminders_shop on public.protection_reminders(shop_id, sent_at desc);
alter table public.protection_reminders enable row level security;
revoke all on public.protection_reminders from anon, authenticated;
grant select on public.protection_reminders to authenticated;
drop policy if exists protection_reminders_member_select on public.protection_reminders;
create policy protection_reminders_member_select on public.protection_reminders for select to authenticated using (public.is_shop_member(shop_id));

-- Secret the daily scheduler sends to the Edge Function. Kept in a schema the API can't reach.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
create table if not exists private.cron_tokens (name text primary key, token text not null);
insert into private.cron_tokens(name, token) values ('alerts', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (name) do nothing;

create or replace function public.check_cron_token(p_token text)
returns boolean language sql stable security definer set search_path = public, private
as $$ select exists (select 1 from private.cron_tokens where name = 'alerts' and token = coalesce(p_token, '')) $$;

create or replace function public.shop_alert_email(p_shop uuid)
returns text language sql stable security definer set search_path = public
as $$
  select coalesce(s.reply_email,
    (select u.email from public.shop_members m join auth.users u on u.id = m.user_id where m.shop_id = s.id and m.role = 'owner' order by m.created_at limit 1))
  from public.shops s where s.id = p_shop
$$;

-- New kit order: details for the shop's email, once, and only within 15 minutes of the order.
create or replace function public.kit_order_alert(p_order uuid)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare o record; s record; em text;
begin
  update public.kit_orders set notified_at = now()
   where id = p_order and notified_at is null and created_at > now() - interval '15 minutes'
   returning * into o;
  if not found then return null; end if;
  select * into s from public.shops where id = o.shop_id;
  em := public.shop_alert_email(o.shop_id);
  if em is null then return null; end if;
  return jsonb_build_object('to', em, 'shop', s.name, 'buyer', o.buyer_name, 'buyer_email', o.buyer_email, 'buyer_phone', o.buyer_phone,
    'rider', o.rider_name, 'gift', o.is_gift, 'waiting_rider', o.status = 'waiting_rider',
    'bike', nullif(trim(concat_ws(' ', o.brand, o.model)), ''), 'color', o.color, 'serial', o.serial_number, 'crash', o.crash_contact_name is not null);
end; $$;

-- Plans ending in the next 30 days that haven't been renewed and haven't had a reminder.
create or replace function public.due_renewal_reminders()
returns table(plan_id uuid, shop_id uuid, to_email text, customer text, bike text, ends_on date, shop text, shop_phone text, reply_email text, renew_url text)
language sql stable security definer set search_path = public
as $$
  select p.id, p.shop_id, c.email, c.name, coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name), p.ends_on,
         s.name, s.contact_phone, s.reply_email,
         case when s.kit_enabled and s.kit_slug is not null then 'https://erideid.com/kit/?s=' || s.kit_slug end
    from public.bike_protection_plans p
    join public.bikes b on b.id = p.bike_id
    join public.customers c on c.id = b.customer_id
    join public.shops s on s.id = p.shop_id
   where p.cancelled_at is null
     and p.ends_on between current_date and current_date + 30
     and s.renewal_emails and not s.is_demo and public.shop_is_writable(s.id)
     and b.archived_at is null and c.archived_at is null
     and c.email is not null and c.email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$'
     and not exists (select 1 from public.protection_reminders r where r.plan_id = p.id)
     and not exists (select 1 from public.bike_protection_plans n where n.bike_id = p.bike_id and n.cancelled_at is null and n.starts_on > p.starts_on)
   order by p.ends_on
   limit 200
$$;

create or replace function public.mark_renewal_reminder(p_plan uuid, p_status text, p_error text default null)
returns void language sql security definer set search_path = public
as $$
  insert into public.protection_reminders(plan_id, shop_id, status, error)
  select id, shop_id, p_status, left(p_error, 300) from public.bike_protection_plans where id = p_plan
  on conflict (plan_id) do nothing
$$;

-- Owner switch for renewal emails.
create or replace function public.set_renewal_emails(p_shop uuid, p_on boolean)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_owner(p_shop);
  update public.shops set renewal_emails = coalesce(p_on, true) where id = p_shop;
end; $$;

-- public_kit_register: also return the order id so the page can ask for the shop's email alert.
create or replace function public.public_kit_register(p_slug text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare s record; f jsonb; gift boolean; n integer; o record; bn text; be text; bp text;
begin
  select * into s from public.shops where kit_slug = lower(trim(coalesce(p_slug, ''))) limit 1;
  if not found or s.is_demo or not s.kit_enabled or not public.shop_is_writable(s.id) then
    raise exception 'This shop isn''t taking kit registrations online right now. Please call the shop.';
  end if;
  select count(*) into n from public.kit_orders where shop_id = s.id and created_at > now() - interval '1 hour';
  if n >= 30 then raise exception 'Lots of registrations right now. Please try again in a few minutes, or call the shop.'; end if;
  gift := coalesce((p->>'is_gift')::boolean, false);
  bn := public.kit_clean(p->>'buyer_name', 120); be := lower(public.kit_clean(p->>'buyer_email', 200)); bp := public.kit_clean(p->>'buyer_phone', 40);
  if bn is null then raise exception 'Add your name (the name on the order).'; end if;
  if be is null and bp is null then raise exception 'Add your email or phone so the shop can match your order.'; end if;
  if be is not null and be !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Check your email address.'; end if;
  if bp is not null and length(regexp_replace(bp, '[^0-9]', '', 'g')) not between 7 and 15 then raise exception 'Check your phone number.'; end if;
  f := public.kit_fields(p, not gift);
  insert into public.kit_orders(shop_id, status, buyer_name, buyer_email, buyer_phone, is_gift, rider_name, rider_email, rider_phone,
      vehicle_type, brand, model, color, serial_number, crash_contact_name, crash_contact_relation, crash_contact_phone, crash_note, note)
  values (s.id, case when gift and f->>'brand' is null then 'waiting_rider' else 'new' end, bn, be, bp, gift,
      coalesce(f->>'rider_name', case when not gift then bn end), coalesce(f->>'rider_email', case when not gift then be end), coalesce(f->>'rider_phone', case when not gift then bp end),
      f->>'vehicle_type', f->>'brand', f->>'model', f->>'color', f->>'serial_number',
      f->>'crash_contact_name', f->>'crash_contact_relation', f->>'crash_contact_phone', f->>'crash_note', f->>'note')
  returning * into o;
  return jsonb_build_object('ok', true, 'order', o.id, 'shop', s.name, 'shop_phone', s.contact_phone, 'waiting_rider', o.status = 'waiting_rider',
    'token', case when o.status = 'waiting_rider' then o.token end);
end; $$;

do $$
declare f text;
begin
  foreach f in array array['check_cron_token(text)', 'shop_alert_email(uuid)', 'kit_order_alert(uuid)', 'due_renewal_reminders()', 'mark_renewal_reminder(uuid,text,text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
  execute 'revoke all on function public.set_renewal_emails(uuid,boolean) from public, anon';
  execute 'grant execute on function public.set_renewal_emails(uuid,boolean) to authenticated';
  execute 'revoke all on function public.public_kit_register(text,jsonb) from public';
  execute 'grant execute on function public.public_kit_register(text,jsonb) to anon, authenticated';
end $$;
