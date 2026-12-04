-- =====================================================================
-- eRideID · 022: a public "Theft Protection kit" page for every shop.
-- The owner turns it on in Settings, picks an address
-- (erideid.com/kit/?s=their-shop), and adds up to 3 offers, each with a
-- checkout link from their own Square, Stripe or PayPal. The money goes
-- to the shop; eRideID only shows the page.
-- Links are limited to known payment sites so a page on erideid.com
-- can't be used to send people somewhere shady.
-- Needs 018. Safe to run more than once.
-- =====================================================================

alter table public.shops add column if not exists kit_enabled boolean not null default false;
alter table public.shops add column if not exists kit_slug text check (kit_slug is null or kit_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(kit_slug) between 3 and 40);
alter table public.shops add column if not exists kit_offers jsonb not null default '[]'::jsonb;
alter table public.shops add column if not exists kit_note text check (kit_note is null or length(kit_note) <= 300);
create unique index if not exists shops_kit_slug_key on public.shops(kit_slug) where kit_slug is not null;

create or replace function public.kit_link_ok(p_url text)
returns boolean language sql immutable set search_path = public
as $$
  select p_url is null or (length(p_url) <= 500 and p_url ~* '^https://(square\.link|squareup\.com|([a-z0-9-]+\.)?square\.site|checkout\.square\.site|buy\.stripe\.com|checkout\.stripe\.com|(www\.)?paypal\.com|(www\.)?paypal\.me)(/[^\s<>"'']*)?$');
$$;

create or replace function public.set_kit_page(p_shop uuid, p_enabled boolean, p_slug text, p_offers jsonb, p_note text default null)
returns void language plpgsql security definer set search_path = public
as $$
declare slug text; o jsonb; clean jsonb := '[]'::jsonb; lbl text; pr numeric; mo integer; url text;
begin
  perform public.require_owner(p_shop);
  slug := nullif(lower(trim(coalesce(p_slug, ''))), '');
  if slug is not null then
    slug := regexp_replace(regexp_replace(slug, '[^a-z0-9]+', '-', 'g'), '(^-+|-+$)', '', 'g');
    if length(slug) < 3 or length(slug) > 40 then raise exception 'Pick a page address between 3 and 40 letters or numbers.'; end if;
    if slug = any (array['admin','app','api','check','kit','p','erideid','support','help','login','www','shop','shops','test','demo']) then
      raise exception 'That page address is reserved. Try your shop''s name.';
    end if;
  end if;
  if coalesce(p_enabled, false) and slug is null then raise exception 'Pick a page address first.'; end if;
  if p_offers is null or jsonb_typeof(p_offers) <> 'array' then p_offers := '[]'::jsonb; end if;
  if jsonb_array_length(p_offers) > 3 then raise exception 'Up to 3 offers.'; end if;
  for o in select * from jsonb_array_elements(p_offers) loop
    lbl := nullif(left(trim(coalesce(o->>'label', '')), 40), '');
    begin pr := round((o->>'price')::numeric, 2); exception when others then pr := null; end;
    begin mo := (o->>'months')::integer; exception when others then mo := null; end;
    url := nullif(trim(coalesce(o->>'url', '')), '');
    if pr is null and mo is null and url is null and lbl is null then continue; end if;
    if pr is null or pr < 0 or pr > 10000 then raise exception 'Each offer needs a price between $0 and $10,000.'; end if;
    if mo is null or mo < 1 or mo > 120 then raise exception 'Each offer needs a term between 1 and 120 months.'; end if;
    if not public.kit_link_ok(url) then
      raise exception 'Checkout links must be a Square, Stripe or PayPal link that starts with https://';
    end if;
    clean := clean || jsonb_build_array(jsonb_build_object('label', coalesce(lbl, case when mo % 12 = 0 then (mo / 12) || case when mo = 12 then ' year' else ' years' end else mo || ' months' end), 'price', pr, 'months', mo, 'url', url));
  end loop;
  if coalesce(p_enabled, false) and jsonb_array_length(clean) = 0 then raise exception 'Add at least one offer with a price.'; end if;
  begin
    update public.shops set kit_enabled = coalesce(p_enabled, false), kit_slug = slug, kit_offers = clean,
      kit_note = nullif(left(trim(coalesce(p_note, '')), 300), '') where id = p_shop;
  exception when unique_violation then
    raise exception 'That page address is taken. Try adding your town, like bikes-plus-jensen.';
  end;
end; $$;

-- Public: the shop's kit page. Only shown while the page is on and the
-- shop's eRideID is active (trial or paid). Business details only.
create or replace function public.public_kit_page(p_slug text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare s record; slug text;
begin
  slug := lower(trim(coalesce(p_slug, '')));
  if slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' or length(slug) > 40 then return jsonb_build_object('status', 'unknown'); end if;
  select * into s from public.shops where kit_slug = slug limit 1;
  if not found or s.is_demo then return jsonb_build_object('status', 'unknown'); end if;
  if not s.kit_enabled or not public.shop_is_writable(s.id) or jsonb_array_length(s.kit_offers) = 0 then
    return jsonb_build_object('status', 'unavailable', 'shop', s.name, 'shop_phone', s.contact_phone);
  end if;
  return jsonb_build_object('status', 'ok', 'shop', s.name, 'shop_phone', s.contact_phone, 'note', s.kit_note, 'offers', s.kit_offers);
end; $$;

do $$
begin
  execute 'revoke all on function public.set_kit_page(uuid,boolean,text,jsonb,text) from public, anon';
  execute 'grant execute on function public.set_kit_page(uuid,boolean,text,jsonb,text) to authenticated';
  execute 'revoke all on function public.public_kit_page(text) from public';
  execute 'grant execute on function public.public_kit_page(text) to anon, authenticated';
  execute 'revoke all on function public.kit_link_ok(text) from public, anon';
  execute 'grant execute on function public.kit_link_ok(text) to authenticated';
end $$;
