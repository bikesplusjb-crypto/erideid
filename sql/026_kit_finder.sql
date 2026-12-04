-- =====================================================================
-- eRideID · 026: "Protect your bike" shop finder (erideid.com/protect).
-- Riders type a ZIP code and see eRideID shops selling Theft Protection
-- kits near them, then shops that ship kits anywhere in the US.
-- eRideID never sells kits itself: every sale goes to a shop.
-- "Near" = same first 3 ZIP digits (the postal region), then same first digit.
-- Needs 022. Safe to run more than once.
-- =====================================================================

alter table public.shops add column if not exists kit_zip text check (kit_zip is null or kit_zip ~ '^[0-9]{5}$');
alter table public.shops add column if not exists kit_ships boolean not null default false;
alter table public.shops add column if not exists kit_city text check (kit_city is null or length(kit_city) <= 60);

create or replace function public.set_kit_reach(p_shop uuid, p_zip text, p_city text, p_ships boolean)
returns void language plpgsql security definer set search_path = public
as $$
declare z text;
begin
  perform public.require_owner(p_shop);
  z := nullif(regexp_replace(coalesce(p_zip, ''), '[^0-9]', '', 'g'), '');
  if z is not null and z !~ '^[0-9]{5}$' then raise exception 'Enter a 5-digit ZIP code.'; end if;
  update public.shops set kit_zip = z, kit_city = nullif(left(trim(coalesce(p_city, '')), 60), ''), kit_ships = coalesce(p_ships, false) where id = p_shop;
end; $$;

-- Public list for the finder. Only shops whose kit page is on and whose eRideID is active.
create or replace function public.public_kit_shops(p_zip text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare z text; near jsonb; ships jsonb;
begin
  z := regexp_replace(coalesce(p_zip, ''), '[^0-9]', '', 'g');
  if z !~ '^[0-9]{5}$' then return jsonb_build_object('status', 'bad_zip'); end if;
  with ok as (
    select s.* from public.shops s
     where s.kit_enabled and s.kit_slug is not null and not s.is_demo
       and jsonb_array_length(s.kit_offers) > 0 and public.shop_is_writable(s.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('shop', name, 'phone', contact_phone, 'slug', kit_slug, 'city', kit_city, 'zip', kit_zip, 'ships', kit_ships,
           'from', (select min((o->>'price')::numeric) from jsonb_array_elements(kit_offers) o))
           order by case when left(kit_zip, 3) = left(z, 3) then 0 else 1 end, name), '[]'::jsonb)
    into near from ok where kit_zip is not null and (left(kit_zip, 3) = left(z, 3) or left(kit_zip, 1) = left(z, 1)) ;
  with ok as (
    select s.* from public.shops s
     where s.kit_enabled and s.kit_slug is not null and not s.is_demo
       and jsonb_array_length(s.kit_offers) > 0 and public.shop_is_writable(s.id)
  )
  select coalesce(jsonb_agg(jsonb_build_object('shop', name, 'phone', contact_phone, 'slug', kit_slug, 'city', kit_city, 'zip', kit_zip, 'ships', true,
           'from', (select min((o->>'price')::numeric) from jsonb_array_elements(kit_offers) o)) order by name), '[]'::jsonb)
    into ships from ok where kit_ships and (kit_zip is null or not (left(kit_zip, 3) = left(z, 3) or left(kit_zip, 1) = left(z, 1)));
  return jsonb_build_object('status', 'ok', 'near', near, 'ships', ships);
end; $$;

do $$
begin
  execute 'revoke all on function public.set_kit_reach(uuid,text,text,boolean) from public, anon';
  execute 'grant execute on function public.set_kit_reach(uuid,text,text,boolean) to authenticated';
  execute 'revoke all on function public.public_kit_shops(text) from public';
  execute 'grant execute on function public.public_kit_shops(text) to anon, authenticated';
end $$;
