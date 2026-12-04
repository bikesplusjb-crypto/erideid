-- =====================================================================
-- eRideID · 019: checks for 018 (Theft Protection plans). Rolled back.
-- Expect "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_tp_results;
create temp table ebp_tp_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid();
  sa uuid; sb uuid; ca uuid; ba uuid; p1 uuid; p2 uuid; k integer; ok boolean; msg text; j jsonb; rec record; code text; jc text;
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'tp-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'tp-b-' || ub || '@example.com', 'authenticated', 'authenticated'),
      (uc, 'tp-c-' || uc || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('Other Shop');
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Protect Shop');
    insert into public.customers(shop_id, name, phone) values (sa, 'Owner Name', '7725550123') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name, brand, model, serial_number) values (sa, ca, 'x', 'Super73', 'RX', 'S73RX0001') returning id into ba;
    select passport_code into code from public.bikes where id = ba;

    select protection_price || '/' || protection_months into msg from public.shops where id = sa;
    r := r || format('%s|New shops default to $29.95 for 24 months|%s', case when msg = '29.95/24' then 'PASS' else 'FAIL' end, msg);
    p1 := public.sell_protection(ba);
    select * into rec from public.bike_protection_plans where id = p1;
    r := r || format('%s|Selling a plan uses the shop defaults and runs 24 months|%s', case when rec.price = 29.95 and rec.months = 24 and rec.starts_on = current_date and rec.ends_on = (current_date + interval '24 months')::date and rec.certificate_no ~ '^TP-[0-9A-F]{8}$' then 'PASS' else 'FAIL' end, rec.price || ' ' || rec.ends_on || ' ' || rec.certificate_no);
    ok := false; msg := null; begin perform public.sell_protection(ba); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Can''t sell a second plan while one has more than 60 days left|%s', case when ok and msg like '%already protected%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 60));
    ok := false; msg := null; begin insert into public.bike_protection_plans(shop_id, bike_id, ends_on, price, months, certificate_no) values (sa, ba, current_date + 400, 0, 12, 'TP-FAKE0001'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Staff can''t write plans directly (no free fake plans)|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    perform public.set_protection_defaults(sa, 49.99, 36);
    select protection_price || '/' || protection_months into msg from public.shops where id = sa;
    r := r || format('%s|Owner can change the default price and term|%s', case when msg = '49.99/36' then 'PASS' else 'FAIL' end, msg);
    ok := false; msg := null; begin perform public.set_protection_defaults(sa, -1, 24); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Negative price refused|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    execute 'reset role';

    -- renewal: pretend the plan ends in 30 days
    update public.bike_protection_plans set starts_on = current_date - 700, ends_on = current_date + 30 where id = p1;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    p2 := public.sell_protection(ba, 25, 12, false, 'Red tape on fork');
    select * into rec from public.bike_protection_plans where id = p2;
    r := r || format('%s|Renewal starts the day after the current plan ends, with a custom price and term|%s', case when rec.starts_on = current_date + 31 and rec.price = 25 and rec.months = 12 and not rec.hidden_sticker and rec.marks = 'Red tape on fork' then 'PASS' else 'FAIL' end, rec.starts_on || ' ' || rec.price);
    execute 'reset role';

    execute 'set local role anon';
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_bike(code);
    r := r || format('%s|Sticker page shows "protected until" (the current plan)|%s', case when (j->>'protected_until')::date = current_date + 30 then 'PASS' else 'FAIL' end, coalesce(j->>'protected_until', 'none'));
    r := r || format('%s|Sticker page never shows price or owner|%s', case when j::text !~* '29\.95|Owner Name|7725550123|price' then 'PASS' else 'FAIL' end, 'checked');
    ok := false; msg := null; begin perform count(*) from public.bike_protection_plans; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Visitors can''t read plans|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'readable'), 40));
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.bike_protection_plans where shop_id = sa;
    r := r || format('%s|Other shops can''t see your plans|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    ok := false; msg := null; begin perform public.sell_protection(ba); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Other shops can''t sell a plan on your customer''s bike|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; msg := null; begin perform public.cancel_protection(p1); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Other shops can''t cancel your plans|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    execute 'reset role';

    -- staff (not owner) can sell but not cancel or change defaults
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    jc := public.regenerate_join_code(sa);
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.join_shop_with_code(jc);
    ok := false; msg := null; begin perform public.cancel_protection(p2); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Front-desk staff can''t cancel a plan (owner only)|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; msg := null; begin perform public.set_protection_defaults(sa, 1, 1); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Front-desk staff can''t change the default price|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.cancel_protection(p1);
    perform public.cancel_protection(p2);
    execute 'reset role';
    execute 'set local role anon';
    j := public.public_bike(code);
    r := r || format('%s|Cancelled plans drop off the sticker page|%s', case when j->>'protected_until' is null then 'PASS' else 'FAIL' end, coalesce(j->>'protected_until', 'none'));
    execute 'reset role';

    update public.shops set trial_ends_at = now() - interval '1 day' where id = sa;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    ok := false; msg := null; begin perform public.sell_protection(ba); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A shop whose trial ended can''t sell new plans|%s', case when ok and msg like 'READ_ONLY_SHOP%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_tp_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_tp_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_tp_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_tp_results where result <> 'PASS'
order by n nulls first;
