-- =====================================================================
-- eRideID · 023: checks for 022 (shop kit pages). Rolled back.
-- Expect "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_kp_results;
create temp table ebp_kp_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid();
  sa uuid; sb uuid; jc text; ok boolean; msg text; j jsonb;
  offers jsonb := '[{"price":"19.95","months":12,"url":"https://square.link/u/AbC123"},{"label":"2 years (save $10)","price":29.95,"months":24,"url":"https://buy.stripe.com/test_9AQ"}]';
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'kp-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'kp-b-' || ub || '@example.com', 'authenticated', 'authenticated'),
      (uc, 'kp-c-' || uc || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('Other Shop');
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Kit Page Shop');

    perform public.set_kit_page(sa, true, '  Bikes Plus Jensen! ', offers, 'We ship within 2 business days.');
    select kit_slug into msg from public.shops where id = sa;
    r := r || format('%s|Page address is cleaned up (spaces/symbols to dashes)|%s', case when msg = 'bikes-plus-jensen' then 'PASS' else 'FAIL' end, msg);
    select kit_offers->0->>'label' || ' / ' || (kit_offers->1->>'label') into msg from public.shops where id = sa;
    r := r || format('%s|Offers saved; a missing label becomes "1 year"|%s', case when msg = '1 year / 2 years (save $10)' then 'PASS' else 'FAIL' end, msg);

    ok := false; msg := null;
    begin perform public.set_kit_page(sa, true, 'bikes-plus-jensen', '[{"price":19.95,"months":12,"url":"https://evil.example.com/pay"}]', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Links that aren''t Square/Stripe/PayPal are refused|%s', case when ok and msg like 'Checkout links must%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    ok := false; msg := null;
    begin perform public.set_kit_page(sa, true, 'bikes-plus-jensen', '[{"price":19.95,"months":12,"url":"https://square.link.evil.com/x"}]', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Look-alike payment domains are refused|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    ok := false; msg := null;
    begin perform public.set_kit_page(sa, true, 'admin', offers, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Reserved addresses are refused|%s', case when ok and msg like '%reserved%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; msg := null;
    begin perform public.set_kit_page(sa, true, 'bikes-plus-jensen', '[]', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Can''t turn the page on with no offers|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; msg := null;
    begin update public.shops set kit_offers = '[{"price":1,"months":1,"url":"https://evil.example.com"}]' where id = sa; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Can''t skip the checks by editing the shop row directly|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    execute 'reset role';

    -- other shop can't take the same address or change this shop's page
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    ok := false; msg := null;
    begin perform public.set_kit_page(sb, true, 'bikes-plus-jensen', offers, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Two shops can''t share an address|%s', case when ok and msg like '%taken%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 40));
    ok := false; begin perform public.set_kit_page(sa, false, 'x-shop', '[]', null); exception when others then ok := true; end;
    r := r || format('%s|Other shops can''t edit your page|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';

    -- staff (not owner) can't change it
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    jc := public.regenerate_join_code(sa);
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.join_shop_with_code(jc);
    ok := false; begin perform public.set_kit_page(sa, false, 'bikes-plus-jensen', '[]', null); exception when others then ok := true; end;
    r := r || format('%s|Front-desk staff can''t change the page (owner only)|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';

    execute 'set local role anon';
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_kit_page('Bikes-Plus-Jensen');
    r := r || format('%s|Visitors see the page with shop, note and offers|%s', case when j->>'status' = 'ok' and j->>'shop' = 'Kit Page Shop' and j->>'note' like 'We ship%' and jsonb_array_length(j->'offers') = 2 then 'PASS' else 'FAIL' end, j->>'status');
    r := r || format('%s|Page never exposes ids, billing or member details|%s', case when j::text !~* 'stripe_customer|join_code|plan_status|"id"' then 'PASS' else 'FAIL' end, '');
    j := public.public_kit_page('no-such-shop');
    r := r || format('%s|Unknown address says unknown|%s', case when j->>'status' = 'unknown' then 'PASS' else 'FAIL' end, j->>'status');
    execute 'reset role';

    update public.shops set trial_ends_at = now() - interval '1 day' where id = sa;
    execute 'set local role anon';
    j := public.public_kit_page('bikes-plus-jensen');
    r := r || format('%s|Page goes offline when the shop''s eRideID lapses|%s', case when j->>'status' = 'unavailable' and j->'offers' is null then 'PASS' else 'FAIL' end, j->>'status');
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_kp_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_kp_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_kp_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_kp_results where result <> 'PASS'
order by n nulls first;
