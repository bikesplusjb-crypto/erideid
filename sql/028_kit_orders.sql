-- =====================================================================
-- eRideID · 028: kit orders. After paying for a Theft Protection kit
-- (Square, Stripe or PayPal, set up by the shop), the buyer lands on
-- erideid.com/register/?s=<shop page> and fills in the bike and rider
-- details in proper fields. The registration shows up in the shop's
-- "Kit orders" list; one tap creates the customer, bike, plan and Crash ID.
-- Gift buyers can leave the rider details for the rider to finish later
-- from a private link.
-- Needs 018, 020, 022, 024. Safe to run more than once.
-- =====================================================================

create table if not exists public.kit_orders (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  status text not null default 'new' check (status in ('new', 'waiting_rider', 'done', 'dismissed')),
  token text not null unique default left(replace(gen_random_uuid()::text, '-', ''), 24),
  buyer_name text not null check (length(trim(buyer_name)) between 1 and 120),
  buyer_email text check (buyer_email is null or (length(buyer_email) <= 200 and buyer_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  buyer_phone text check (buyer_phone is null or length(buyer_phone) <= 40),
  is_gift boolean not null default false,
  rider_name text check (rider_name is null or length(rider_name) <= 120),
  rider_email text check (rider_email is null or (length(rider_email) <= 200 and rider_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$')),
  rider_phone text check (rider_phone is null or length(rider_phone) <= 40),
  vehicle_type text not null default 'ebike' check (vehicle_type in ('ebike', 'escooter', 'other')),
  brand text check (brand is null or length(brand) <= 80),
  model text check (model is null or length(model) <= 80),
  color text check (color is null or length(color) <= 60),
  serial_number text check (serial_number is null or length(serial_number) <= 60),
  crash_contact_name text check (crash_contact_name is null or length(crash_contact_name) <= 80),
  crash_contact_relation text check (crash_contact_relation is null or length(crash_contact_relation) <= 40),
  crash_contact_phone text check (crash_contact_phone is null or length(crash_contact_phone) <= 40),
  crash_note text check (crash_note is null or length(crash_note) <= 200),
  note text check (note is null or length(note) <= 500),
  bike_id uuid references public.bikes(id) on delete set null,
  created_at timestamptz not null default now(),
  rider_completed_at timestamptz,
  handled_at timestamptz,
  handled_by uuid references auth.users(id) on delete set null
);
create index if not exists kit_orders_shop_status on public.kit_orders(shop_id, status, created_at desc);
create index if not exists kit_orders_bike on public.kit_orders(bike_id);
create index if not exists kit_orders_handled_by on public.kit_orders(handled_by);
alter table public.kit_orders enable row level security;
revoke all on public.kit_orders from anon, authenticated;
grant select on public.kit_orders to authenticated;
drop policy if exists kit_orders_member_select on public.kit_orders;
create policy kit_orders_member_select on public.kit_orders for select to authenticated using (public.is_shop_member(shop_id));

create or replace function public.kit_clean(p text, n integer) returns text
language sql immutable set search_path = public
as $$ select nullif(left(regexp_replace(trim(coalesce(p, '')), '\s+', ' ', 'g'), n), '') $$;

-- Shared field checks for the two public forms. Returns cleaned values.
create or replace function public.kit_fields(p jsonb, require_rider boolean)
returns jsonb language plpgsql immutable set search_path = public
as $$
declare r jsonb; vt text; cp text; rp text; re text;
begin
  vt := coalesce(nullif(p->>'vehicle_type', ''), 'ebike');
  if vt not in ('ebike', 'escooter', 'other') then vt := 'ebike'; end if;
  r := jsonb_build_object(
    'vehicle_type', vt,
    'brand', public.kit_clean(p->>'brand', 80), 'model', public.kit_clean(p->>'model', 80),
    'color', public.kit_clean(p->>'color', 60), 'serial_number', upper(public.kit_clean(p->>'serial_number', 60)),
    'rider_name', public.kit_clean(p->>'rider_name', 120), 'rider_phone', public.kit_clean(p->>'rider_phone', 40),
    'rider_email', lower(public.kit_clean(p->>'rider_email', 200)),
    'crash_contact_name', public.kit_clean(p->>'crash_contact_name', 80), 'crash_contact_relation', public.kit_clean(p->>'crash_contact_relation', 40),
    'crash_contact_phone', public.kit_clean(p->>'crash_contact_phone', 40), 'crash_note', public.kit_clean(p->>'crash_note', 200),
    'note', public.kit_clean(p->>'note', 500));
  if require_rider then
    if r->>'rider_name' is null then raise exception 'Add the rider''s name.'; end if;
    if r->>'brand' is null then raise exception 'Add the bike''s brand.'; end if;
  end if;
  re := r->>'rider_email';
  if re is not null and re !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Check the rider''s email address.'; end if;
  rp := r->>'rider_phone';
  if rp is not null and length(regexp_replace(rp, '[^0-9]', '', 'g')) not between 7 and 15 then raise exception 'Check the rider''s phone number.'; end if;
  cp := r->>'crash_contact_phone';
  if cp is not null and length(regexp_replace(cp, '[^0-9]', '', 'g')) not between 7 and 15 then raise exception 'Check the emergency contact''s phone number.'; end if;
  if (r->>'crash_contact_name' is null) <> (cp is null) then raise exception 'For Crash ID, add both the emergency contact''s name and phone (or leave both empty).'; end if;
  return r;
end; $$;

-- Public: register a kit after paying. Anyone with the shop's page address can call it,
-- so it's rate-limited per shop and only works while the shop's kit page is on.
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
  return jsonb_build_object('ok', true, 'shop', s.name, 'shop_phone', s.contact_phone, 'waiting_rider', o.status = 'waiting_rider',
    'token', case when o.status = 'waiting_rider' then o.token end);
end; $$;

-- Public: what the rider's private link shows (no buyer details, just enough to say "a gift from").
create or replace function public.public_kit_rider_get(p_token text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare o record; s record;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{24}$' then return jsonb_build_object('status', 'unknown'); end if;
  select * into o from public.kit_orders where token = p_token;
  if not found then return jsonb_build_object('status', 'unknown'); end if;
  select * into s from public.shops where id = o.shop_id;
  if o.status <> 'waiting_rider' then return jsonb_build_object('status', 'done', 'shop', s.name, 'shop_phone', s.contact_phone); end if;
  return jsonb_build_object('status', 'open', 'shop', s.name, 'shop_phone', s.contact_phone, 'from', split_part(o.buyer_name, ' ', 1), 'rider_name', o.rider_name);
end; $$;

create or replace function public.public_kit_rider_complete(p_token text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare o record; f jsonb; s record;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{24}$' then raise exception 'This link isn''t valid.'; end if;
  select * into o from public.kit_orders where token = p_token for update;
  if not found then raise exception 'This link isn''t valid.'; end if;
  if o.status <> 'waiting_rider' then raise exception 'These details were already sent. Call the shop to change them.'; end if;
  f := public.kit_fields(p, true);
  update public.kit_orders set status = 'new', rider_name = f->>'rider_name', rider_email = f->>'rider_email', rider_phone = f->>'rider_phone',
    vehicle_type = f->>'vehicle_type', brand = f->>'brand', model = f->>'model', color = f->>'color', serial_number = f->>'serial_number',
    crash_contact_name = f->>'crash_contact_name', crash_contact_relation = f->>'crash_contact_relation', crash_contact_phone = f->>'crash_contact_phone',
    crash_note = f->>'crash_note', note = coalesce(f->>'note', o.note), rider_completed_at = now()
   where id = o.id;
  select * into s from public.shops where id = o.shop_id;
  return jsonb_build_object('ok', true, 'shop', s.name, 'shop_phone', s.contact_phone);
end; $$;

-- Staff: turn a registration into a customer + bike + Theft Protection plan (+ Crash ID).
-- Reuses an existing customer with the same email or phone.
create or replace function public.create_from_kit_order(p_order uuid, p_start date default null)
returns uuid language plpgsql security definer set search_path = public
as $$
declare o record; s record; cid uuid; bid uuid; pr numeric; mo integer; digits text; nm text;
begin
  select * into o from public.kit_orders where id = p_order for update;
  if not found then raise exception 'Order not found.'; end if;
  perform public.require_member(o.shop_id);
  if not public.shop_is_writable(o.shop_id) then
    raise exception 'READ_ONLY_SHOP: This shop is read-only because its free trial has ended or its subscription is not active. Go to Settings → Billing to subscribe.' using errcode = 'P0001';
  end if;
  if o.status = 'done' then raise exception 'This order was already set up.'; end if;
  if o.status = 'waiting_rider' then raise exception 'Still waiting for the rider to add their bike details.'; end if;
  nm := coalesce(o.rider_name, o.buyer_name);
  digits := nullif(regexp_replace(coalesce(o.rider_phone, ''), '[^0-9]', '', 'g'), '');
  select id into cid from public.customers
   where shop_id = o.shop_id and archived_at is null
     and ((o.rider_email is not null and lower(email) = o.rider_email)
       or (digits is not null and length(digits) >= 7 and right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10) = right(digits, 10)))
   order by created_at limit 1;
  if cid is null then
    insert into public.customers(shop_id, name, phone, email, notes)
    values (o.shop_id, nm, o.rider_phone, o.rider_email, 'Theft Protection kit order' || case when o.is_gift then ' (gift from ' || o.buyer_name || ')' else '' end)
    returning id into cid;
  end if;
  insert into public.bikes(shop_id, customer_id, name, brand, model, color, serial_number, vehicle_type,
      crash_contact_name, crash_contact_relation, crash_contact_phone, crash_note, crash_public, notes)
  values (o.shop_id, cid, coalesce(nullif(trim(concat_ws(' ', o.brand, o.model)), ''), 'Bike'), o.brand, o.model, o.color, o.serial_number, o.vehicle_type,
      o.crash_contact_name, o.crash_contact_relation, o.crash_contact_phone, o.crash_note, o.crash_contact_name is not null and o.crash_contact_phone is not null,
      'Details provided by owner (kit order).' || case when o.note is not null then ' Note: ' || o.note else '' end)
  returning id into bid;
  select * into s from public.shops where id = o.shop_id;
  if jsonb_array_length(s.kit_offers) > 0 then
    pr := (s.kit_offers->0->>'price')::numeric; mo := (s.kit_offers->0->>'months')::integer;
  end if;
  perform public.sell_protection(bid, coalesce(pr, s.protection_price), coalesce(mo, s.protection_months), true, null, p_start, true);
  update public.kit_orders set status = 'done', bike_id = bid, handled_at = now(), handled_by = auth.uid() where id = o.id;
  return bid;
end; $$;

create or replace function public.dismiss_kit_order(p_order uuid, p_restore boolean default false)
returns void language plpgsql security definer set search_path = public
as $$
declare o record;
begin
  select * into o from public.kit_orders where id = p_order;
  if not found then raise exception 'Order not found.'; end if;
  perform public.require_member(o.shop_id);
  if o.status = 'done' then raise exception 'This order was already set up.'; end if;
  update public.kit_orders set status = case when p_restore then (case when o.brand is null and o.is_gift then 'waiting_rider' else 'new' end) else 'dismissed' end,
    handled_at = case when p_restore then null else now() end, handled_by = case when p_restore then null else auth.uid() end
   where id = o.id;
end; $$;

do $$
declare f text;
begin
  foreach f in array array['create_from_kit_order(uuid,date)', 'dismiss_kit_order(uuid,boolean)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['public_kit_register(text,jsonb)', 'public_kit_rider_get(text)', 'public_kit_rider_complete(text,jsonb)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
  execute 'revoke all on function public.kit_fields(jsonb,boolean) from public, anon, authenticated';
  execute 'revoke all on function public.kit_clean(text,integer) from public, anon, authenticated';
end $$;
