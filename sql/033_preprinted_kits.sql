-- =====================================================================
-- eRideID · 033: pre-printed Theft Protection kits (start of "Option 3").
-- A shop prints a batch of sticker sets ahead of time, each with its own
-- passport code, and sells them anywhere (counter, events, fleets, other
-- stores). The buyer scans the big sticker → "Activate your kit" → fills
-- in the bike and Crash ID details → it lands in the shop's Kit orders →
-- one tap creates the bike with that same passport code, so the stickers
-- already on the bike start working.
-- Needs 024, 028, 030. Safe to run more than once.
-- =====================================================================

create table if not exists public.kit_codes (
  code text primary key check (code ~ '^EBP-[0-9A-F]{10}$'),
  shop_id uuid not null references public.shops(id) on delete cascade,
  batch integer not null,
  created_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null,
  claimed_at timestamptz,
  kit_order_id uuid references public.kit_orders(id) on delete set null,
  bike_id uuid references public.bikes(id) on delete set null
);
create index if not exists kit_codes_shop_batch on public.kit_codes(shop_id, batch);
create index if not exists kit_codes_order on public.kit_codes(kit_order_id);
create index if not exists kit_codes_bike on public.kit_codes(bike_id);
create index if not exists kit_codes_created_by on public.kit_codes(created_by);
alter table public.kit_codes enable row level security;
revoke all on public.kit_codes from anon, authenticated;
grant select on public.kit_codes to authenticated;
drop policy if exists kit_codes_member_select on public.kit_codes;
create policy kit_codes_member_select on public.kit_codes for select to authenticated using (public.is_shop_member(shop_id));

alter table public.kit_orders add column if not exists kit_code text references public.kit_codes(code) on delete set null;
create index if not exists kit_orders_kit_code on public.kit_orders(kit_code);

-- Staff: make a batch of pre-printed kit codes. Returns the batch number.
create or replace function public.create_kit_codes(p_shop uuid, p_count integer)
returns integer language plpgsql security definer set search_path = public
as $$
declare b integer; i integer := 0; c text; tries integer := 0;
begin
  perform public.require_member(p_shop);
  if not public.shop_is_writable(p_shop) then
    raise exception 'READ_ONLY_SHOP: This shop is read-only because its free trial has ended or its subscription is not active. Go to Settings → Billing to subscribe.' using errcode = 'P0001';
  end if;
  if p_count is null or p_count < 1 or p_count > 100 then raise exception 'Make between 1 and 100 kits at a time.'; end if;
  if (select count(*) from public.kit_codes where shop_id = p_shop and claimed_at is null) + p_count > 1000 then
    raise exception 'You have a lot of unused pre-printed kits already. Use some before making more.';
  end if;
  select coalesce(max(batch), 0) + 1 into b from public.kit_codes where shop_id = p_shop;
  while i < p_count loop
    c := public.new_passport_code(); tries := tries + 1;
    if tries > p_count * 20 then raise exception 'Could not make codes, please try again.'; end if;
    continue when exists (select 1 from public.bikes where passport_code = c) or exists (select 1 from public.kit_codes where code = c);
    insert into public.kit_codes(code, shop_id, batch, created_by) values (c, p_shop, b, auth.uid());
    i := i + 1;
  end loop;
  return b;
end; $$;

-- Sticker page: a pre-printed code that isn't on a bike yet says "activate", not "not found".
create or replace function public.public_bike(p_code text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare b record; s record; r record; pl record; code text; k record;
begin
  code := upper(trim(coalesce(p_code, '')));
  if code !~ '^EBP-[0-9A-F]{10}$' then return jsonb_build_object('status', 'unknown'); end if;
  select * into b from public.bikes where passport_code = code limit 1;
  if not found then
    select * into k from public.kit_codes where kit_codes.code = upper(trim(coalesce(p_code, '')));
    if found then
      select * into s from public.shops where id = k.shop_id;
      if s.is_demo then return jsonb_build_object('status', 'unknown'); end if;
      return jsonb_build_object('status', case when k.claimed_at is null then 'activate' else 'pending' end,
        'code', k.code, 'shop', s.name, 'shop_phone', s.contact_phone, 'can_activate', public.shop_is_writable(s.id));
    end if;
    return jsonb_build_object('status', 'unknown');
  end if;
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

-- Registration: either through the shop's kit page (p_slug, paid online) or by activating
-- a pre-printed kit (p.kit_code, already paid when bought).
create or replace function public.public_kit_register(p_slug text, p jsonb)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare s record; f jsonb; gift boolean; n integer; o record; bn text; be text; bp text; kc text; k record;
begin
  kc := upper(nullif(trim(coalesce(p->>'kit_code', '')), ''));
  if kc is not null then
    if kc !~ '^EBP-[0-9A-F]{10}$' then raise exception 'That kit code isn''t valid. Check the code under the QR on the big sticker.'; end if;
    select * into k from public.kit_codes where code = kc for update;
    if not found then raise exception 'That kit code isn''t valid. Check the code under the QR on the big sticker.'; end if;
    if k.claimed_at is not null then raise exception 'This kit was already activated. Call the shop if that wasn''t you.'; end if;
    select * into s from public.shops where id = k.shop_id;
    if s.is_demo or not public.shop_is_writable(s.id) then raise exception 'This kit can''t be activated online right now. Please call the shop.'; end if;
  else
    select * into s from public.shops where kit_slug = lower(trim(coalesce(p_slug, ''))) limit 1;
    if not found or s.is_demo or not s.kit_enabled or not public.shop_is_writable(s.id) then
      raise exception 'This shop isn''t taking kit registrations online right now. Please call the shop.';
    end if;
  end if;
  select count(*) into n from public.kit_orders where shop_id = s.id and created_at > now() - interval '1 hour';
  if n >= 30 then raise exception 'Lots of registrations right now. Please try again in a few minutes, or call the shop.'; end if;
  gift := coalesce((p->>'is_gift')::boolean, false);
  bn := public.kit_clean(p->>'buyer_name', 120); be := lower(public.kit_clean(p->>'buyer_email', 200)); bp := public.kit_clean(p->>'buyer_phone', 40);
  if bn is null then raise exception 'Add your name.'; end if;
  if be is null and bp is null then raise exception 'Add your email or phone so the shop can reach you.'; end if;
  if be is not null and be !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'Check your email address.'; end if;
  if bp is not null and length(regexp_replace(bp, '[^0-9]', '', 'g')) not between 7 and 15 then raise exception 'Check your phone number.'; end if;
  f := public.kit_fields(p, not gift);
  insert into public.kit_orders(shop_id, status, buyer_name, buyer_email, buyer_phone, is_gift, rider_name, rider_email, rider_phone,
      vehicle_type, brand, model, color, serial_number, crash_contact_name, crash_contact_relation, crash_contact_phone, crash_note, note, kit_code)
  values (s.id, case when gift and f->>'brand' is null then 'waiting_rider' else 'new' end, bn, be, bp, gift,
      coalesce(f->>'rider_name', case when not gift then bn end), coalesce(f->>'rider_email', case when not gift then be end), coalesce(f->>'rider_phone', case when not gift then bp end),
      f->>'vehicle_type', f->>'brand', f->>'model', f->>'color', f->>'serial_number',
      f->>'crash_contact_name', f->>'crash_contact_relation', f->>'crash_contact_phone', f->>'crash_note', f->>'note', kc)
  returning * into o;
  if kc is not null then update public.kit_codes set claimed_at = now(), kit_order_id = o.id where code = kc; end if;
  return jsonb_build_object('ok', true, 'order', o.id, 'shop', s.name, 'shop_phone', s.contact_phone, 'waiting_rider', o.status = 'waiting_rider',
    'token', case when o.status = 'waiting_rider' then o.token end, 'kit_code', kc);
end; $$;

-- Create: a pre-printed kit's bike gets the kit's own passport code (the stickers are already on it).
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
  if o.kit_code is not null and exists (select 1 from public.bikes where passport_code = o.kit_code) then raise exception 'A bike with this kit''s code already exists.'; end if;
  nm := coalesce(o.rider_name, o.buyer_name);
  digits := nullif(regexp_replace(coalesce(o.rider_phone, ''), '[^0-9]', '', 'g'), '');
  select id into cid from public.customers
   where shop_id = o.shop_id and archived_at is null
     and ((o.rider_email is not null and lower(email) = o.rider_email)
       or (digits is not null and length(digits) >= 7 and right(regexp_replace(coalesce(phone, ''), '[^0-9]', '', 'g'), 10) = right(digits, 10)))
   order by created_at limit 1;
  if cid is null then
    insert into public.customers(shop_id, name, phone, email, notes)
    values (o.shop_id, nm, o.rider_phone, o.rider_email, case when o.kit_code is not null then 'Pre-printed kit ' || o.kit_code else 'Theft Protection kit order' end || case when o.is_gift then ' (gift from ' || o.buyer_name || ')' else '' end)
    returning id into cid;
  end if;
  insert into public.bikes(shop_id, customer_id, name, brand, model, color, serial_number, vehicle_type,
      crash_contact_name, crash_contact_relation, crash_contact_phone, crash_note, crash_public, notes, passport_code)
  values (o.shop_id, cid, coalesce(nullif(trim(concat_ws(' ', o.brand, o.model)), ''), 'Bike'), o.brand, o.model, o.color, o.serial_number, o.vehicle_type,
      o.crash_contact_name, o.crash_contact_relation, o.crash_contact_phone, o.crash_note, o.crash_contact_name is not null and o.crash_contact_phone is not null,
      'Details provided by owner (' || case when o.kit_code is not null then 'pre-printed kit' else 'kit order' end || ').' || case when o.note is not null then ' Note: ' || o.note else '' end,
      coalesce(o.kit_code, public.new_passport_code()))
  returning id into bid;
  if o.kit_code is not null then update public.kit_codes set bike_id = bid where code = o.kit_code; end if;
  select * into s from public.shops where id = o.shop_id;
  if jsonb_array_length(s.kit_offers) > 0 then
    pr := (s.kit_offers->0->>'price')::numeric; mo := (s.kit_offers->0->>'months')::integer;
  end if;
  perform public.sell_protection(bid, coalesce(pr, s.protection_price), coalesce(mo, s.protection_months), true, null, p_start, true);
  update public.kit_orders set status = 'done', bike_id = bid, handled_at = now(), handled_by = auth.uid() where id = o.id;
  return bid;
end; $$;

-- Dismissing a pre-printed kit's activation frees the code so the real owner can activate it.
create or replace function public.dismiss_kit_order(p_order uuid, p_restore boolean default false)
returns void language plpgsql security definer set search_path = public
as $$
declare o record;
begin
  select * into o from public.kit_orders where id = p_order;
  if not found then raise exception 'Order not found.'; end if;
  perform public.require_member(o.shop_id);
  if o.status = 'done' then raise exception 'This order was already set up.'; end if;
  if p_restore and o.kit_code is not null and exists (select 1 from public.kit_codes where code = o.kit_code and claimed_at is not null and kit_order_id is distinct from o.id) then
    raise exception 'Someone else has activated this kit since. Keep this one dismissed.';
  end if;
  update public.kit_orders set status = case when p_restore then (case when o.brand is null and o.is_gift then 'waiting_rider' else 'new' end) else 'dismissed' end,
    handled_at = case when p_restore then null else now() end, handled_by = case when p_restore then null else auth.uid() end
   where id = o.id;
  if o.kit_code is not null then
    update public.kit_codes set claimed_at = case when p_restore then now() else null end, kit_order_id = case when p_restore then o.id else null end where code = o.kit_code;
  end if;
end; $$;

do $$
begin
  execute 'revoke all on function public.create_kit_codes(uuid,integer) from public, anon';
  execute 'grant execute on function public.create_kit_codes(uuid,integer) to authenticated';
  execute 'revoke all on function public.public_bike(text) from public';
  execute 'grant execute on function public.public_bike(text) to anon, authenticated';
  execute 'revoke all on function public.public_kit_register(text,jsonb) from public';
  execute 'grant execute on function public.public_kit_register(text,jsonb) to anon, authenticated';
  execute 'revoke all on function public.create_from_kit_order(uuid,date) from public, anon';
  execute 'grant execute on function public.create_from_kit_order(uuid,date) to authenticated';
  execute 'revoke all on function public.dismiss_kit_order(uuid,boolean) from public, anon';
  execute 'grant execute on function public.dismiss_kit_order(uuid,boolean) to authenticated';
end $$;
