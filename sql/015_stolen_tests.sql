-- =====================================================================
-- eRideID · 015: checks for 014 (stolen-bike protection).
-- Rolled back at the end: leaves nothing behind. Expect "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_st_results;
create temp table ebp_st_results(n serial, result text, test text, detail text);

do $outer$
declare
  r text[] := '{}'; line text;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); ud uuid := gen_random_uuid();
  sa uuid; sb uuid; sd uuid; ca uuid; ba uuid; bd uuid; code text; dcode text; k integer; ok boolean; msg text; j jsonb;
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'st-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'st-b-' || ub || '@example.com', 'authenticated', 'authenticated'),
      (ud, 'st-d-' || ud || '@example.com', 'authenticated', 'authenticated');

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Theft Shop A');
    perform public.set_shop_contact(sa, '(772) 555-0100', null);
    insert into public.customers(shop_id, name, phone, email) values (sa, 'Owner Person', '(772) 555-0142', 'owner@example.com') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name, brand, model, color, serial_number) values (sa, ca, 'x', 'Aventon', 'Level 2', 'Matte black', 'WTU 123-45x') returning id into ba;
    select passport_code into code from public.bikes where id = ba;
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('Checkpoint Shop B');
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sd := public.create_demo_shop();
    select id, passport_code into bd, dcode from public.bikes where shop_id = sd limit 1;
    execute 'reset role';

    -- before any report
    execute 'set local role anon';
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_bike(code);
    r := r || format('%s|A scan shows "registered", the vehicle and the shop|%s', case when j->>'status' = 'registered' and j->>'vehicle' = 'Aventon Level 2' and j->>'shop' = 'Theft Shop A' and j->>'color' = 'Matte black' then 'PASS' else 'FAIL' end, left(j::text, 80));
    r := r || format('%s|The scan page never shows the owner''s name, phone or email|%s', case when j::text !~* 'Owner Person|555-0142|owner@example' then 'PASS' else 'FAIL' end, 'checked');
    j := public.public_bike('EBP-0000000000');
    r := r || format('%s|An unknown code shows nothing|%s', case when j->>'status' = 'unknown' then 'PASS' else 'FAIL' end, j::text);
    j := public.public_bike(lower(code));
    r := r || format('%s|Lower-case codes still work|%s', case when j->>'status' = 'registered' then 'PASS' else 'FAIL' end, j->>'status');
    ok := false; msg := null; begin perform count(*) from public.bike_theft_reports; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Visitors can''t list theft reports|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'readable'), 40));
    ok := false; msg := null; begin perform * from public.network_stolen_check(code, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Visitors can''t search the stolen list|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    execute 'reset role';

    -- other shop can't report someone else's bike
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    ok := false; msg := null; begin perform public.report_stolen(ba, null, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Another shop can''t report your customer''s bike stolen|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    execute 'reset role';

    -- report it (even with the plan lapsed)
    update public.shops set trial_ends_at = now() - interval '1 day' where id = sa;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    ok := true; msg := null; begin perform public.report_stolen(ba, 'MCSO-2026-1234', 'Taken from outside the library'); exception when others then ok := false; msg := sqlerrm; end;
    r := r || format('%s|A shop can report a bike stolen even if its plan lapsed (safety first)|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'reported'));
    ok := false; msg := null; begin perform public.report_stolen(ba, null, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Can''t report the same bike twice|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    select count(*) into k from public.bike_theft_reports where bike_id = ba and recovered_at is null;
    r := r || format('%s|The shop sees its open report|%s', case when k = 1 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';
    update public.shops set trial_ends_at = now() + interval '14 days' where id = sa;

    execute 'set local role anon';
    j := public.public_bike(code);
    r := r || format('%s|A scan now shows REPORTED STOLEN with the date|%s', case when j->>'status' = 'stolen' and j->>'reported_at' is not null and (j->>'police_report_filed')::boolean then 'PASS' else 'FAIL' end, j->>'status');
    r := r || format('%s|The police report number isn''t shown publicly|%s', case when j::text not like '%MCSO%' then 'PASS' else 'FAIL' end, 'checked');
    j := public.public_bike_tip(code, 'seen', 'Locked outside the Publix on US-1', null, 27.2539, -80.2261);
    r := r || format('%s|A finder can send an anonymous tip with their location|%s', case when (j->>'ok')::boolean and (j->>'stolen')::boolean then 'PASS' else 'FAIL' end, left(j::text, 60));
    ok := false; msg := null; begin perform public.public_bike_tip(code, 'seen', 'x'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Empty tips refused|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; msg := null; begin perform public.public_bike_tip(code, 'seen', 'somewhere', null, 200, 5); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Impossible locations refused|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    for k in 1..12 loop begin perform public.public_bike_tip(code, 'other', 'spam message ' || k); exception when others then null; end; end loop;
    ok := false; msg := null; begin perform public.public_bike_tip(code, 'other', 'one more'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Tip flooding is limited (10 per bike per hour)|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; msg := null; begin perform count(*) from public.bike_tips; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Visitors can''t read tips|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'readable'), 40));
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.bike_tips where bike_id = ba and while_stolen and lat is not null;
    r := r || format('%s|The reporting shop sees the tip and its location|%s', case when k = 1 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';

    -- checkpoint shop
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.bike_tips where bike_id = ba;
    r := r || format('%s|Other shops can''t read the tips|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.network_stolen_check(code, null) n where n.match = 'sticker' and n.reporting_shop = 'Theft Shop A' and n.reporting_shop_phone = '(772) 555-0100' and not n.own_shop;
    r := r || format('%s|Another eRideID shop scanning the sticker gets the stolen alert and who to call|%s', case when k = 1 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.network_stolen_check(null, 'wtu12345X') n where n.match = 'serial' and n.police_report = 'MCSO-2026-1234';
    r := r || format('%s|Typing the frame serial (any spacing/case) also finds it, with the police report number|%s', case when k = 1 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.network_stolen_check(null, '123');
    r := r || format('%s|Too-short serials don''t match random bikes|%s', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';

    -- demo shop: can't plant reports network-wide
    perform set_config('request.jwt.claims', json_build_object('sub', ud, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.report_stolen(bd, null, 'demo');
    ok := false; msg := null; begin perform * from public.network_stolen_check(code, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Demo-only accounts can''t search the stolen list|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.network_stolen_check(dcode, null);
    r := r || format('%s|Demo shop reports never appear in the network check|%s', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';
    execute 'set local role anon';
    j := public.public_bike(dcode);
    r := r || format('%s|Demo bikes don''t show on the public page|%s', case when j->>'status' = 'unknown' then 'PASS' else 'FAIL' end, j->>'status');
    execute 'reset role';

    -- recovered
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.mark_recovered(ba, 'Found by police');
    perform public.mark_tips_read(sa);
    select count(*) into k from public.bike_tips where shop_id = sa and read_at is null;
    r := r || format('%s|Shop can mark tips as read|%s unread', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';
    execute 'set local role anon';
    j := public.public_bike(code);
    r := r || format('%s|After recovery the scan shows "registered" again|%s', case when j->>'status' = 'registered' then 'PASS' else 'FAIL' end, j->>'status');
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.network_stolen_check(code, 'WTU12345X');
    r := r || format('%s|Recovered bikes drop off the network list|%s', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_st_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;

select (select count(*) from ebp_st_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_st_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_st_results
order by n nulls first;
