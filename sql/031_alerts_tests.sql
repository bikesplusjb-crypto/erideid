-- =====================================================================
-- eRideID · 031: checks for 030 (alerts and renewal reminders). Rolled back.
-- =====================================================================
drop table if exists pg_temp.ebp_al_results;
create temp table ebp_al_results(n serial, result text, test text, detail text);
do $outer$
declare r text[] := '{}'; line text; ua uuid := gen_random_uuid(); sa uuid; ca uuid; cb uuid; ba uuid; bb uuid; p1 uuid; j jsonb; ok boolean; k integer; tok text;
begin
  begin
    insert into auth.users(id, email, aud, role) values (ua, 'owner-' || ua || '@example.com', 'authenticated', 'authenticated');
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Alert Shop');
    perform public.set_kit_page(sa, true, 'alert-shop', '[{"price":24.95,"months":24}]', null);
    insert into public.customers(shop_id, name, email) values (sa, 'Has Email', 'rider@example.com') returning id into ca;
    insert into public.customers(shop_id, name) values (sa, 'No Email') returning id into cb;
    insert into public.bikes(shop_id, customer_id, name, brand) values (sa, ca, 'x', 'Rad') returning id into ba;
    insert into public.bikes(shop_id, customer_id, name, brand) values (sa, cb, 'y', 'Trek') returning id into bb;
    p1 := public.sell_protection(ba, 24.95, 24);
    perform public.sell_protection(bb, 24.95, 24);
    ok := false; begin perform public.due_renewal_reminders(); exception when others then ok := true; end;
    r := r || format('%s|Staff can''t call the reminder list directly|%s', case when ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    execute 'set local role anon'; perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_kit_register('alert-shop', '{"buyer_name":"Pat","buyer_email":"pat@example.com","rider_name":"Pat","brand":"Aventon"}');
    ok := false; begin perform public.kit_order_alert((j->>'order')::uuid); exception when others then ok := true; end;
    r := r || format('%s|Register returns the order id; visitors can''t trigger alerts directly|%s', case when j->>'order' is not null and ok then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    execute 'set local role service_role';
    j := public.kit_order_alert((j->>'order')::uuid);
    r := r || format('%s|Kit order alert goes to the owner''s email with the bike|%s', case when j->>'to' like 'owner-%' and j->>'bike' = 'Aventon' then 'PASS' else 'FAIL' end, j::text);
    select public.kit_order_alert(id) is null into ok from public.kit_orders where shop_id = sa limit 1;
    r := r || format('%s|Only one alert per order|%s', case when ok then 'PASS' else 'FAIL' end, '');
    select count(*) into k from public.due_renewal_reminders() d where d.shop_id = sa;
    r := r || format('%s|No reminders for plans ending in 2 years|%s', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';
    update public.bike_protection_plans set starts_on = current_date - 700, ends_on = current_date + 20 where shop_id = sa;
    execute 'set local role service_role';
    select count(*) into k from public.due_renewal_reminders() d where d.shop_id = sa;
    select d.renew_url into j from (select to_jsonb(x.renew_url) as renew_url from public.due_renewal_reminders() x where x.shop_id = sa) d;
    r := r || format('%s|Plan ending in 20 days: one reminder (customer without email skipped), with renew link|%s', case when k = 1 and j::text like '%kit/?s=alert-shop%' then 'PASS' else 'FAIL' end, k || ' ' || coalesce(j::text, ''));
    perform public.mark_renewal_reminder(p1, 'sent');
    select count(*) into k from public.due_renewal_reminders() d where d.shop_id = sa;
    r := r || format('%s|Each plan gets one reminder only|%s', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role'; select token into tok from private.cron_tokens where name = 'alerts'; execute 'set local role service_role';
    r := r || format('%s|Scheduler token check works|%s', case when public.check_cron_token(tok) and not public.check_cron_token('nope') then 'PASS' else 'FAIL' end, '');
    execute 'reset role';
    delete from public.protection_reminders where plan_id = p1;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.set_renewal_emails(sa, false);
    execute 'reset role';
    execute 'set local role service_role';
    select count(*) into k from public.due_renewal_reminders() d where d.shop_id = sa;
    r := r || format('%s|Owner can switch renewal emails off|%s', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_al_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;
select (select count(*) from ebp_al_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_al_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_al_results where result <> 'PASS'
order by n nulls first;
