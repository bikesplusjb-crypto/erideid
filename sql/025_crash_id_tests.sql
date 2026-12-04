-- =====================================================================
-- eRideID · 025: checks for 024 (Crash ID). Rolled back.
-- Expect "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_ci_results;
create temp table ebp_ci_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); sa uuid; ca uuid; ba uuid; code text; ok boolean; j jsonb; k integer;
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'ci-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'ci-b-' || ub || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.create_shop_workspace('Other Shop');
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Crash Shop');
    insert into public.customers(shop_id, name, phone) values (sa, 'Owner Person', '7725550000') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name, brand, model) values (sa, ca, 'x', 'Rad', 'Runner') returning id into ba;
    select passport_code into code from public.bikes where id = ba;
    update public.bikes set crash_contact_name = 'Maria', crash_contact_relation = 'Wife', crash_contact_phone = '(772) 555-0199', crash_note = 'Type 1 diabetic' where id = ba;
    execute 'reset role';

    execute 'set local role anon'; perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_bike(code);
    r := r || format('%s|Nothing shows until the owner opts in|%s', case when j->'crash' = 'null'::jsonb or j->'crash' is null then 'PASS' else 'FAIL' end, coalesce(j->>'crash', 'none'));
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    update public.bikes set crash_public = true where id = ba;
    ok := false; begin update public.bikes set crash_contact_phone = '12' where id = ba; exception when others then ok := true; end;
    r := r || format('%s|A phone number needs at least 7 digits|%s', case when ok then 'PASS' else 'FAIL' end, '');
    ok := false; begin update public.bikes set crash_contact_name = null where id = ba; exception when others then ok := true; end;
    r := r || format('%s|Can''t show Crash ID without a name and phone|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';

    execute 'set local role anon';
    j := public.public_bike(code);
    r := r || format('%s|Opted in: sticker page shows the emergency contact and note|%s', case when j->'crash'->>'name' = 'Maria' and j->'crash'->>'phone' = '(772) 555-0199' and j->'crash'->>'relation' = 'Wife' and j->'crash'->>'note' = 'Type 1 diabetic' then 'PASS' else 'FAIL' end, coalesce(j->>'crash', 'none'));
    r := r || format('%s|Owner''s own name and phone still never shown|%s', case when j::text !~* 'Owner Person|7725550000' then 'PASS' else 'FAIL' end, '');
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.report_stolen(ba, 'PR-1', null);
    execute 'reset role';
    execute 'set local role anon';
    j := public.public_bike(code);
    r := r || format('%s|Hidden while the bike is reported stolen|%s', case when j->>'status' = 'stolen' and (j->'crash' is null or j->'crash' = 'null'::jsonb) then 'PASS' else 'FAIL' end, coalesce(j->>'crash', 'none'));
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.bikes where id = ba;
    update public.bikes set crash_contact_phone = '9999999999' where id = ba;
    execute 'reset role';
    r := r || format('%s|Other shops can''t see or change it|%s', case when k = 0 and (select crash_contact_phone from public.bikes where id = ba) = '(772) 555-0199' then 'PASS' else 'FAIL' end, k);
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_ci_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_ci_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_ci_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_ci_results where result <> 'PASS'
order by n nulls first;
