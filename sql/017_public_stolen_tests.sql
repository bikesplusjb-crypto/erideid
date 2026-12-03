-- =====================================================================
-- eRideID · 017: checks for 016. Rolled back; expect "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_ps_results;
create temp table ebp_ps_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); sa uuid; ca uuid; b1 uuid; b2 uuid; j jsonb;
begin
  begin
    insert into auth.users(id, email, aud, role) values (ua, 'ps-' || ua || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Serial Shop');
    insert into public.customers(shop_id, name, phone) values (sa, 'Private Owner', '7725550199') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name, brand, model, serial_number, color) values (sa, ca, 'x', 'Rad', 'Wagon', 'RAD-77881-Q', 'Blue') returning id into b1;
    insert into public.bikes(shop_id, customer_id, name, brand, model, serial_number) values (sa, ca, 'y', 'Trek', 'Allant', 'TRK55443') returning id into b2;
    perform public.report_stolen(b1, 'PD-1', null);
    execute 'reset role';
    execute 'set local role anon';
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_stolen_serial('rad 77881 q');
    r := r || format('%s|A stolen serial (any spacing/case) shows as reported stolen|%s', case when j->>'status' = 'stolen' and j->'matches'->0->>'vehicle' = 'Rad Wagon' and j->'matches'->0->>'color' = 'Blue' then 'PASS' else 'FAIL' end, left(j::text, 70));
    r := r || format('%s|No owner details or police report number|%s', case when j::text !~* 'Private Owner|7725550199|PD-1' then 'PASS' else 'FAIL' end, 'checked');
    j := public.public_stolen_serial('TRK55443');
    r := r || format('%s|A registered (not stolen) serial reveals nothing about where it is registered|%s', case when j->>'status' = 'clear' and j::text !~ 'Serial Shop|Trek' then 'PASS' else 'FAIL' end, j::text);
    j := public.public_stolen_serial('12');
    r := r || format('%s|Too-short input is refused|%s', case when j->>'status' = 'invalid' then 'PASS' else 'FAIL' end, j::text);
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.mark_recovered(b1, null);
    execute 'reset role';
    execute 'set local role anon';
    j := public.public_stolen_serial('RAD77881Q');
    r := r || format('%s|Recovered bikes show as clear|%s', case when j->>'status' = 'clear' then 'PASS' else 'FAIL' end, j->>'status');
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_ps_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_ps_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_ps_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_ps_results
order by n nulls first;
