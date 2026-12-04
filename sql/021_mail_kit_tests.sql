-- =====================================================================
-- eRideID · 021: checks for 020 (mail-order kits). Rolled back.
-- Expect "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_mk_results;
create temp table ebp_mk_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); sa uuid; ca uuid; b1 uuid; b2 uuid; p1 uuid; p2 uuid; ok boolean; msg text;
begin
  begin
    insert into auth.users(id, email, aud, role) values (ua, 'mk-a-' || ua || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Kit Shop');
    insert into public.customers(shop_id, name) values (sa, 'Gift Rider') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name, brand) values (sa, ca, 'x', 'Aventon') returning id into b1;
    insert into public.bikes(shop_id, customer_id, name, brand) values (sa, ca, 'y', 'Rad') returning id into b2;
    p1 := public.sell_protection(b1);
    r := r || format('%s|In-shop sales are not marked owner-installed|%s', case when not (select owner_installed from public.bike_protection_plans where id = p1) then 'PASS' else 'FAIL' end, '');
    p2 := public.sell_protection(p_bike => b2, p_price => 19.95, p_months => 12, p_hidden => false, p_marks => null, p_start => current_date, p_owner_install => true);
    r := r || format('%s|Mail-order kits are marked owner-installed with their own price and term|%s', case when (select owner_installed and price = 19.95 and months = 12 from public.bike_protection_plans where id = p2) then 'PASS' else 'FAIL' end, '');
    ok := false; msg := null;
    begin perform public.sell_protection(p_bike => b1, p_start => current_date); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Older app calls (no kit option) still work and still block double plans|%s', case when ok and msg like '%already protected%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    execute 'reset role';
    execute 'set local role anon';
    ok := false; begin perform public.sell_protection(b1); exception when others then ok := true; end;
    r := r || format('%s|Visitors can''t sell plans|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_mk_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_mk_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_mk_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_mk_results where result <> 'PASS'
order by n nulls first;
