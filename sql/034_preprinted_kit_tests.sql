-- =====================================================================
-- eRideID · 034: checks for 033 (pre-printed kits). Rolled back.
-- =====================================================================
drop table if exists pg_temp.ebp_pk_results;
create temp table ebp_pk_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); sa uuid; b integer; c1 text; c2 text; j jsonb; ok boolean; msg text; oid uuid; bid uuid; k integer;
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'pk-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'pk-b-' || ub || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Kit Code Shop');
    b := public.create_kit_codes(sa, 5);
    select count(*) into k from public.kit_codes where shop_id = sa and batch = b;
    r := r || format('%s|Shop makes a batch of 5 pre-printed kit codes|%s', case when b = 1 and k = 5 then 'PASS' else 'FAIL' end, k);
    ok := false; begin perform public.create_kit_codes(sa, 500); exception when others then ok := true; end;
    r := r || format('%s|Batches are capped at 100|%s', case when ok then 'PASS' else 'FAIL' end, '');
    select code into c1 from public.kit_codes where shop_id = sa order by code limit 1;
    select code into c2 from public.kit_codes where shop_id = sa order by code desc limit 1;
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.create_shop_workspace('Other');
    select count(*) into k from public.kit_codes where shop_id = sa;
    ok := false; begin perform public.create_kit_codes(sa, 1); exception when others then ok := true; end;
    r := r || format('%s|Other shops can''t see or make your kit codes|%s', case when k = 0 and ok then 'PASS' else 'FAIL' end, k);
    execute 'reset role';

    execute 'set local role anon'; perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_bike(c1);
    r := r || format('%s|Scanning an unused kit sticker says "activate" with the shop|%s', case when j->>'status' = 'activate' and j->>'shop' = 'Kit Code Shop' then 'PASS' else 'FAIL' end, j::text);
    j := public.public_kit_register('', jsonb_build_object('kit_code', lower(c1), 'buyer_name', 'Ana Rider', 'buyer_email', 'ana@example.com', 'rider_name', 'Ana Rider', 'brand', 'Lectric', 'model', 'XP 3', 'crash_contact_name', 'Luis', 'crash_contact_phone', '7725550000'));
    oid := (j->>'order')::uuid;
    r := r || format('%s|Activation works without a kit page or payment link|%s', case when (j->>'ok')::boolean and j->>'kit_code' = c1 then 'PASS' else 'FAIL' end, j::text);
    j := public.public_bike(c1);
    r := r || format('%s|After activating, the sticker says "being set up"|%s', case when j->>'status' = 'pending' then 'PASS' else 'FAIL' end, j->>'status');
    ok := false; msg := null; begin perform public.public_kit_register('', jsonb_build_object('kit_code', c1, 'buyer_name', 'Thief', 'buyer_email', 't@example.com', 'rider_name', 'T', 'brand', 'X')); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A kit can''t be activated twice|%s', case when ok and msg like '%already activated%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; begin perform public.public_kit_register('', '{"kit_code":"EBP-0000000000","buyer_name":"A","buyer_email":"a@example.com","rider_name":"A","brand":"B"}'); exception when others then ok := true; end;
    r := r || format('%s|Made-up kit codes are refused|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    bid := public.create_from_kit_order(oid, current_date);
    r := r || format('%s|Create uses the kit''s own code, so the stickers already on the bike work|%s', case when (select passport_code from public.bikes where id = bid) = c1 and (select bike_id from public.kit_codes where code = c1) = bid then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    execute 'set local role anon';
    j := public.public_bike(c1);
    r := r || format('%s|Sticker now shows the registered bike with Theft Protection and Crash ID|%s', case when j->>'status' = 'registered' and j->>'vehicle' = 'Lectric XP 3' and j->>'protected_until' is not null and j->'crash'->>'name' = 'Luis' then 'PASS' else 'FAIL' end, j::text);
    j := public.public_kit_register('', jsonb_build_object('kit_code', c2, 'buyer_name', 'Wrong Person', 'buyer_email', 'w@example.com', 'rider_name', 'W', 'brand', 'Z'));
    oid := (j->>'order')::uuid;
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.dismiss_kit_order(oid, false);
    execute 'reset role';
    execute 'set local role anon';
    j := public.public_bike(c2);
    r := r || format('%s|Dismissing a wrong activation frees the kit for the real owner|%s', case when j->>'status' = 'activate' then 'PASS' else 'FAIL' end, j->>'status');
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_pk_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_pk_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_pk_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_pk_results where result <> 'PASS'
order by n nulls first;
