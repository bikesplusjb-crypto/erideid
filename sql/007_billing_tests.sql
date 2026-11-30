-- =====================================================================
-- eRideID · billing, trial lock and Admin tests
-- Paste into the Supabase SQL Editor after 006 and press Run.
-- Everything it creates is rolled back. Every row should say PASS.
-- =====================================================================
drop table if exists pg_temp.ebp_bill_results;
create temp table ebp_bill_results(n serial, result text, test text, detail text);

do $outer$
declare
  r text[] := '{}'; line text;
  ua uuid := gen_random_uuid(); uadm uuid := gen_random_uuid();
  sa uuid; sx uuid; sadm uuid; d1 uuid; ca uuid; ba uuid; ta uuid; ia uuid; k integer; ok boolean; msg text; b record;
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'bill-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (uadm, 'bill-admin-' || uadm || '@example.com', 'authenticated', 'authenticated');
    insert into public.platform_admins(user_id) values (uadm);

    -- ---------- shop owner A ----------
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Billing Test Shop');
    select * into b from public.shop_billing(sa);
    r := r || format('%s|A new shop starts on a 14-day free trial|%s, ends in %s days', case when b.plan_status = 'trial' and b.writable and b.trial_ends_at > now() + interval '13 days' then 'PASS' else 'FAIL' end, b.plan_status, extract(day from b.trial_ends_at - now()));
    insert into public.customers(shop_id, name) values (sa, 'Trial Customer') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name) values (sa, ca, 'Trial Bike') returning id into ba;
    insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint) values (sa, ca, ba, 'x') returning id into ta;
    insert into public.inventory_items(shop_id, name, qty_on_hand) values (sa, 'Tube', 4) returning id into ia;
    r := array_append(r, 'PASS|During the trial the shop works normally|added customer, bike, ticket and stock'::text);

    ok := false; msg := null; begin sx := public.create_shop_workspace('Second Free Shop'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|One account can''t open a second shop for another free trial|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin update public.shops set plan_status = 'active' where id = sa; get diagnostics k = row_count; if k = 0 then ok := true; msg := '0 rows'; end if; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A shop owner can''t mark their own shop as paid|%s', case when ok then 'PASS' else 'FAIL' end, msg);
    ok := false; msg := null; begin perform * from public.admin_overview(); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A shop owner can''t open the Admin page data|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin perform public.admin_set_shop(sa, 'comped', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A shop owner can''t give themselves free access|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin perform * from public.admin_access_requests(); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A shop owner can''t read website access requests|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    execute 'reset role';

    -- ---------- the trial runs out ----------
    update public.shops set trial_ends_at = now() - interval '1 minute' where id = sa;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select * into b from public.shop_billing(sa);
    r := r || format('%s|After the trial the shop reports read-only|writable = %s', case when not b.writable then 'PASS' else 'FAIL' end, b.writable);
    ok := false; msg := null; begin insert into public.customers(shop_id, name) values (sa, 'After trial'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|After the trial, new customers are blocked|%s', case when ok and msg like 'READ_ONLY_SHOP%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 60));
    ok := false; msg := null; begin perform public.set_ticket_status(ta, 'inspection', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|After the trial, ticket changes are blocked (even through the app''s functions)|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 60));
    ok := false; msg := null; begin perform public.adjust_inventory(ia, 1, 'receive', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|After the trial, stock changes are blocked|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 60));
    select count(*) into k from public.customers where shop_id = sa;
    r := r || format('%s|After the trial, the shop can still see its records (to export them)|%s customer visible', case when k = 1 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';

    -- ---------- Stripe-style changes (service key) ----------
    update public.shops set plan_status = 'active', plan_interval = 'month', stripe_subscription_id = 'sub_test' where id = sa;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    ok := true; msg := null; begin insert into public.customers(shop_id, name) values (sa, 'Paid'); exception when others then ok := false; msg := sqlerrm; end;
    r := r || format('%s|Once paid (active), the shop works again|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'customer added'));
    execute 'reset role';
    update public.shops set plan_status = 'past_due' where id = sa;
    r := r || format('%s|A failed card (past due) doesn''t lock the shop while Stripe retries|writable = %s', case when public.shop_is_writable(sa) then 'PASS' else 'FAIL' end, public.shop_is_writable(sa));
    update public.shops set plan_status = 'canceled' where id = sa;
    r := r || format('%s|A canceled subscription makes the shop read-only|writable = %s', case when not public.shop_is_writable(sa) then 'PASS' else 'FAIL' end, public.shop_is_writable(sa));

    -- ---------- the software owner (platform admin) ----------
    perform set_config('request.jwt.claims', json_build_object('sub', uadm, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    r := r || format('%s|The software owner is recognised as admin|%s', case when public.is_platform_admin() then 'PASS' else 'FAIL' end, public.is_platform_admin());
    select count(*) into k from public.admin_overview() o where o.shop_id = sa and o.owner_email like 'bill-a-%' and o.customers = 2;
    r := r || format('%s|Admin page lists every shop with its owner and counts|%s match', case when k = 1 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.customers where shop_id = sa;
    r := r || format('%s|Admin still can''t open another shop''s customer records|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    perform public.admin_set_shop(sa, null, 14);
    r := r || format('%s|Admin can extend a trial|status %s, writable %s', case when public.shop_is_writable(sa) then 'PASS' else 'FAIL' end, (select plan_status from public.shops where id = sa), public.shop_is_writable(sa));
    perform public.admin_set_shop(sa, 'suspended', null);
    r := r || format('%s|Admin can suspend a shop (read-only)|writable = %s', case when not public.shop_is_writable(sa) then 'PASS' else 'FAIL' end, public.shop_is_writable(sa));
    perform public.admin_set_shop(sa, 'comped', null);
    r := r || format('%s|Admin can give a shop free access|writable = %s', case when public.shop_is_writable(sa) then 'PASS' else 'FAIL' end, public.shop_is_writable(sa));
    sadm := public.create_shop_workspace('Owner''s Own Shop');
    r := r || format('%s|The software owner''s own shops are free|%s', case when (select plan_status from public.shops where id = sadm) = 'comped' then 'PASS' else 'FAIL' end, (select plan_status from public.shops where id = sadm));
    perform * from public.admin_access_requests();
    r := array_append(r, 'PASS|Admin can read website access requests|ok'::text);
    execute 'reset role';

    -- ---------- demo shops ----------
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    d1 := public.create_demo_shop(); perform public.create_demo_shop(); perform public.create_demo_shop();
    ok := false; msg := null; begin perform public.create_demo_shop(); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Demo shops are limited to 3 per account|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed a 4th'));
    execute 'reset role';
    update public.shops set created_at = now() - interval '15 days' where id = d1;
    r := r || format('%s|Demo shops lock after 14 days (can''t be used as a free shop)|writable = %s', case when not public.shop_is_writable(d1) then 'PASS' else 'FAIL' end, public.shop_is_writable(d1));

    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_bill_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;

select (select count(*) from ebp_bill_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_bill_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_bill_results
order by n nulls first;
