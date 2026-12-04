-- =====================================================================
-- eRideID · 029: checks for 028 (kit orders). Rolled back.
-- =====================================================================
drop table if exists pg_temp.ebp_ko_results;
create temp table ebp_ko_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid();
  sa uuid; sb uuid; ok boolean; msg text; j jsonb; oid uuid; bid uuid; rec record; tok text; k integer;
  offers jsonb := '[{"price":24.95,"months":24,"url":"https://square.link/u/A1"}]';
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'ko-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'ko-b-' || ub || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Order Shop');
    perform public.set_kit_page(sa, true, 'order-shop', offers, null);
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('Other Shop');
    execute 'reset role';

    execute 'set local role anon'; perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    ok := false; msg := null;
    begin perform public.public_kit_register('order-shop', '{"buyer_name":"Pat Buyer","buyer_email":"pat@example.com"}'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Not a gift: rider name and brand are required|%s', case when ok and msg like '%rider%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; msg := null;
    begin perform public.public_kit_register('order-shop', '{"buyer_name":"Pat","buyer_email":"pat@example.com","rider_name":"Pat","brand":"Rad","crash_contact_name":"Sam"}'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Crash ID needs both name and phone|%s', case when ok and msg like '%both%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    j := public.public_kit_register('Order-Shop', '{"buyer_name":"Pat Buyer","buyer_email":"Pat@Example.com","buyer_phone":"(772) 555-0100","rider_name":"Pat Buyer","brand":"Rad Power","model":"RadRunner 3","color":"Black","serial_number":" rad 12345 ","crash_contact_name":"Sam","crash_contact_relation":"Wife","crash_contact_phone":"772-555-0199","crash_note":"Diabetic"}');
    r := r || format('%s|Visitor can register a kit; no private link for a non-gift|%s', case when (j->>'ok')::boolean and j->>'token' is null and j->>'shop' = 'Order Shop' then 'PASS' else 'FAIL' end, j::text);
    j := public.public_kit_register('order-shop', '{"buyer_name":"Grandma Jo","buyer_email":"jo@example.com","is_gift":true,"rider_name":"Kid"}');
    tok := j->>'token';
    r := r || format('%s|Gift without bike details waits for the rider and returns a private link|%s', case when (j->>'waiting_rider')::boolean and tok ~ '^[0-9a-f]{24}$' then 'PASS' else 'FAIL' end, j::text);
    ok := false; begin perform count(*) from public.kit_orders; exception when others then ok := true; end;
    r := r || format('%s|Visitors can''t read orders|%s', case when ok then 'PASS' else 'FAIL' end, '');
    j := public.public_kit_rider_get(tok);
    r := r || format('%s|Rider link shows who it''s from (first name only)|%s', case when j->>'status' = 'open' and j->>'from' = 'Grandma' and j::text !~ 'jo@example' then 'PASS' else 'FAIL' end, j::text);
    j := public.public_kit_rider_complete(tok, '{"rider_name":"Kid Rider","rider_phone":"7725550111","brand":"Aventon","model":"Sinch","serial_number":"AV9"}');
    ok := false; begin perform public.public_kit_rider_complete(tok, '{"rider_name":"X","brand":"Y"}'); exception when others then ok := true; end;
    r := r || format('%s|Rider fills in details once; the link can''t be reused|%s', case when (j->>'ok')::boolean and ok then 'PASS' else 'FAIL' end, '');
    ok := false; begin perform public.public_kit_register('other-shop', '{"buyer_name":"A","buyer_email":"a@example.com","rider_name":"A","brand":"B"}'); exception when others then ok := true; end;
    r := r || format('%s|Shops without a kit page don''t take registrations|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.kit_orders where shop_id = sa;
    select id into oid from public.kit_orders where shop_id = sa and buyer_name = 'Pat Buyer';
    ok := oid is null;
    execute 'reset role';
    select id into oid from public.kit_orders where shop_id = sa and buyer_name = 'Pat Buyer';
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    begin perform public.create_from_kit_order(oid); ok := false; exception when others then null; end;
    r := r || format('%s|Other shops can''t see or use your orders|%s', case when k = 0 and ok then 'PASS' else 'FAIL' end, k);
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    insert into public.customers(shop_id, name, phone) values (sa, 'Pat (existing)', '772.555.0100');
    bid := public.create_from_kit_order(oid, current_date);
    select b.brand, b.model, b.color, b.serial_number, b.crash_public, b.crash_contact_phone, c.name as cname,
           p.price, p.months, p.owner_installed into rec
      from public.bikes b join public.customers c on c.id = b.customer_id join public.bike_protection_plans p on p.bike_id = b.id where b.id = bid;
    r := r || format('%s|Create: bike with brand, model, colour, cleaned serial|%s', case when rec.brand = 'Rad Power' and rec.model = 'RadRunner 3' and rec.color = 'Black' and rec.serial_number = 'RAD 12345' then 'PASS' else 'FAIL' end, rec.serial_number);
    r := r || format('%s|Create: matches the existing customer by phone|%s', case when rec.cname = 'Pat (existing)' then 'PASS' else 'FAIL' end, rec.cname);
    r := r || format('%s|Create: Crash ID switched on with the contact|%s', case when rec.crash_public and rec.crash_contact_phone = '772-555-0199' then 'PASS' else 'FAIL' end, '');
    r := r || format('%s|Create: plan at the kit price/term, marked as a mail-order kit|%s', case when rec.price = 24.95 and rec.months = 24 and rec.owner_installed then 'PASS' else 'FAIL' end, rec.price || '/' || rec.months);
    ok := false; begin perform public.create_from_kit_order(oid); exception when others then ok := true; end;
    r := r || format('%s|Can''t create the same order twice|%s', case when ok and (select status from public.kit_orders where id = oid) = 'done' then 'PASS' else 'FAIL' end, '');
    select id into oid from public.kit_orders where shop_id = sa and buyer_name = 'Grandma Jo';
    bid := public.create_from_kit_order(oid, current_date);
    select c.name, c.notes into rec from public.bikes b join public.customers c on c.id = b.customer_id where b.id = bid;
    r := r || format('%s|Gift order: customer is the rider, note says who it''s from|%s', case when rec.name = 'Kid Rider' and rec.notes like '%gift from Grandma Jo%' then 'PASS' else 'FAIL' end, rec.name);
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_ko_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_ko_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_ko_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_ko_results where result <> 'PASS'
order by n nulls first;
