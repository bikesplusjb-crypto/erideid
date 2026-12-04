-- =====================================================================
-- eRideID · 027: checks for 026 (shop finder). Rolled back.
-- =====================================================================
drop table if exists pg_temp.ebp_kf_results;
create temp table ebp_kf_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uc uuid := gen_random_uuid();
  sa uuid; sb uuid; sc uuid; ok boolean; j jsonb;
  offers jsonb := '[{"price":24.95,"months":24,"url":"https://square.link/u/A1"}]';
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'kf-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'kf-b-' || ub || '@example.com', 'authenticated', 'authenticated'),
      (uc, 'kf-c-' || uc || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Jensen Shop');
    perform public.set_kit_page(sa, true, 'jensen-shop', offers, null);
    perform public.set_kit_reach(sa, '34957', 'Jensen Beach, FL', true);
    ok := false; begin perform public.set_kit_reach(sa, '123', null, false); exception when others then ok := true; end;
    r := r || format('%s|Bad ZIP refused|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('Seattle Shop');
    perform public.set_kit_page(sb, true, 'seattle-shop', offers, null);
    perform public.set_kit_reach(sb, '98101', 'Seattle, WA', false);
    ok := false; begin perform public.set_kit_reach(sa, '10001', null, false); exception when others then ok := true; end;
    r := r || format('%s|Other shops can''t change your ZIP|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', uc, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sc := public.create_shop_workspace('Hidden Shop');
    perform public.set_kit_reach(sc, '34994', null, true);
    execute 'reset role';

    execute 'set local role anon'; perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_kit_shops('34996');
    r := r || format('%s|Stuart ZIP: Jensen shop is nearby|%s', case when j->'near'->0->>'shop' = 'Jensen Shop' and jsonb_array_length(j->'near') = 1 then 'PASS' else 'FAIL' end, j->>'near');
    r := r || format('%s|Shops with no kit page never show up|%s', case when j::text !~ 'Hidden Shop' then 'PASS' else 'FAIL' end, '');
    j := public.public_kit_shops('10001');
    r := r || format('%s|New York ZIP: no nearby shop, Jensen listed as ships anywhere|%s', case when jsonb_array_length(j->'near') = 0 and j->'ships'->0->>'shop' = 'Jensen Shop' and (j->'ships'->0->>'from')::numeric = 24.95 then 'PASS' else 'FAIL' end, j::text);
    r := r || format('%s|Shops that don''t ship stay local|%s', case when j::text !~ 'Seattle' then 'PASS' else 'FAIL' end, '');
    j := public.public_kit_shops('98109');
    r := r || format('%s|Seattle ZIP finds the Seattle shop|%s', case when j->'near'->0->>'shop' = 'Seattle Shop' then 'PASS' else 'FAIL' end, '');
    j := public.public_kit_shops('abc');
    r := r || format('%s|Bad ZIP says so|%s', case when j->>'status' = 'bad_zip' then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    update public.shops set trial_ends_at = now() - interval '1 day' where id = sa;
    execute 'set local role anon';
    j := public.public_kit_shops('34996');
    r := r || format('%s|Lapsed shops drop off the finder|%s', case when jsonb_array_length(j->'near') = 0 and jsonb_array_length(j->'ships') = 0 then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_kf_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_kf_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_kf_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_kf_results where result <> 'PASS'
order by n nulls first;
