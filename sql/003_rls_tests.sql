-- =====================================================================
-- EbikeBuy Passport · Build 28 security and rules test
-- Paste into the Supabase SQL Editor and press Run, after 001 and 002.
--
-- It creates two pretend users with two separate shops, tries to reach
-- across from one shop into the other, and checks the repair rules.
-- Everything it creates is rolled back at the end: nothing is left behind.
-- The result is a table: every row should say PASS.
-- =====================================================================

drop table if exists pg_temp.ebp_test_results;
create temp table ebp_test_results(n serial, result text, test text, detail text);

do $outer$
declare
  r text[] := '{}';                       -- collected "PASS|test|detail" lines; survive the rollback
  ua uuid := gen_random_uuid();           -- user A, owner of shop A
  ub uuid := gen_random_uuid();           -- user B, owner of shop B
  sa uuid; sb uuid; ca uuid; cb uuid; ba uuid; bb uuid; ta uuid; tb uuid; tb2 uuid;
  ia uuid; ib uuid; va uuid; va2 uuid; co uuid; cov uuid; ev uuid; u1 uuid; code text;
  n numeric; k integer; ok boolean; msg text; line text;
begin
  begin  -- everything in here is undone by the final raise
    insert into auth.users(id, email, aud, role) values
      (ua, 'rls-test-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'rls-test-b-' || ub || '@example.com', 'authenticated', 'authenticated');

    -- ---------- as user A ----------
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('RLS Test Shop A');
    insert into public.customers(shop_id, name, phone) values (sa, 'Customer A', '555-000-1111') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name, serial_number) values (sa, ca, 'Bike A', 'SERIAL-A') returning id into ba;
    insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint) values (sa, ca, ba, 'Flat') returning id into ta;
    insert into public.inventory_items(shop_id, sku, name, sale_price, qty_on_hand) values (sa, 'PADS', 'Brake pads', 24.99, 5) returning id into ia;
    execute 'reset role';

    -- ---------- as user B ----------
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('RLS Test Shop B');
    insert into public.customers(shop_id, name) values (sb, 'Customer B') returning id into cb;
    insert into public.bikes(shop_id, customer_id, name) values (sb, cb, 'Bike B') returning id into bb;
    insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint) values (sb, cb, bb, 'Noise') returning id into tb;
    insert into public.inventory_items(shop_id, name, qty_on_hand) values (sb, 'Tube', 3) returning id into ib;

    select ticket_number into k from public.repair_tickets where id = tb;
    r := r || format('%s|Ticket numbers start at 1 in each shop|shop B first ticket = %s', case when k = 1 then 'PASS' else 'FAIL' end, k);

    -- Cross-shop reads: B looks for A's rows by their exact IDs
    select count(*) into k from public.customers where id = ca;
    r := r || format('%s|Shop B cannot read shop A customers|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.bikes where id = ba or serial_number = 'SERIAL-A';
    r := r || format('%s|Shop B cannot read shop A bikes or serials|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.repair_tickets where id = ta;
    r := r || format('%s|Shop B cannot read shop A tickets|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.shops where id = sa;
    r := r || format('%s|Shop B cannot read shop A profile|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.inventory_items where id = ia;
    r := r || format('%s|Shop B cannot read shop A stock|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.ticket_activity_log where shop_id = sa;
    r := r || format('%s|Shop B cannot read shop A activity log|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);

    -- Cross-shop writes
    update public.repair_tickets set complaint = 'hacked' where id = ta;
    get diagnostics k = row_count;
    r := r || format('%s|Shop B cannot edit shop A tickets|%s rows changed', case when k = 0 then 'PASS' else 'FAIL' end, k);
    update public.inventory_items set name = 'hacked' where id = ia;
    get diagnostics k = row_count;
    r := r || format('%s|Shop B cannot edit shop A stock|%s rows changed', case when k = 0 then 'PASS' else 'FAIL' end, k);

    ok := false; begin insert into public.customers(shop_id, name) values (sa, 'Intruder'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop B cannot add a customer to shop A|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'insert was allowed'));
    ok := false; msg := null; begin insert into public.bikes(shop_id, customer_id, name) values (sb, ca, 'Stolen link'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A bike cannot be attached to another shop''s customer|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'insert was allowed'));
    ok := false; msg := null; begin insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint) values (sb, cb, ba, 'x'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A ticket cannot use another shop''s bike|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'insert was allowed'));
    ok := false; msg := null; begin perform public.set_ticket_status(ta, 'inspection', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop B cannot change shop A ticket status|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'call was allowed'));
    ok := false; msg := null; begin perform public.create_estimate_version(ta, null, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop B cannot start an estimate on shop A ticket|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'call was allowed'));
    ok := false; msg := null; begin perform public.adjust_inventory(ia, 10, 'receive', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop B cannot change shop A stock counts|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'call was allowed'));
    ok := false; msg := null; begin perform public.add_part_usage(tb, ia, 1); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop B cannot use shop A stock on its own ticket|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'call was allowed'));
    ok := false; msg := null; begin perform * from public.list_shop_members(sa); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop B cannot list shop A staff emails|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'call was allowed'));
    ok := false; msg := null; begin perform public.join_shop_with_code('000000000000'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A wrong join code is refused|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'joined'));
    ok := false; msg := null; begin perform public.regenerate_join_code(sa); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop B cannot make a join code for shop A|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'call was allowed'));
    ok := false; msg := null; begin insert into public.shop_members(shop_id, user_id, role) values (sa, ub, 'owner'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Nobody can add themselves to a shop directly|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'insert was allowed'));
    execute 'reset role';

    -- ---------- signed-out visitor (anon key) ----------
    perform set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
    execute 'set local role anon';
    ok := false; msg := null; begin select count(*) into k from public.customers; if k = 0 then ok := true; msg := '0 rows'; end if; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Signed-out visitors see no customers|%s', case when ok then 'PASS' else 'FAIL' end, msg);
    ok := false; msg := null; begin select count(*) into k from public.bikes; if k = 0 then ok := true; msg := '0 rows'; end if; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Signed-out visitors see no bikes|%s', case when ok then 'PASS' else 'FAIL' end, msg);
    ok := false; msg := null; begin perform public.create_demo_shop(); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Signed-out visitors cannot call shop functions|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'call was allowed'));
    execute 'reset role';

    -- ---------- back to user A: repair rules ----------
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';

    ok := false; msg := null; begin perform public.set_ticket_status(ta, 'completed', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A ticket cannot jump from checked in to completed|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    perform public.set_ticket_status(ta, 'inspection', 'test');
    perform public.set_ticket_status(ta, 'estimate_pending', null);
    ok := false; msg := null; begin perform public.set_ticket_status(ta, 'approved', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Approved needs a recorded estimate approval|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin update public.repair_tickets set ticket_number = 99 where id = ta; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Ticket numbers cannot be changed|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    msg := null; begin delete from public.repair_tickets where id = ta; exception when others then msg := sqlerrm; end;
    select count(*) into k from public.repair_tickets where id = ta;
    r := r || format('%s|Tickets cannot be deleted|%s', case when k = 1 then 'PASS' else 'FAIL' end, coalesce(msg, case when k = 1 then 'still there' else 'deleted' end));

    -- Estimate: 2 x 24.99 taxable + 45.00 labor not taxable, 6.5% tax
    va := public.create_estimate_version(ta, null, null);
    perform public.set_estimate_tax_rate(va, 0.065);
    insert into public.estimate_items(shop_id, estimate_version_id, kind, description, inventory_item_id, qty, unit_price, taxable)
      values (sa, va, 'part', 'Brake pads', ia, 2, 24.99, true), (sa, va, 'labor', 'Fit pads', null, 1, 45.00, false);
    perform public.submit_estimate(va);
    select total into n from public.estimate_versions where id = va;
    r := r || format('%s|Estimate total: 49.98 + 45.00 + 3.25 tax = 98.23|got %s', case when n = 98.23 then 'PASS' else 'FAIL' end, n);
    ok := false; msg := null; begin update public.estimate_items set unit_price = 1 where estimate_version_id = va; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A sent estimate is locked|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'edit allowed'));
    ok := false; msg := null; begin update public.estimate_versions set status = 'approved' where id = va; get diagnostics k = row_count; if k = 0 then ok := true; msg := '0 rows changed'; end if; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Nobody can mark an estimate approved by editing it directly|%s', case when ok then 'PASS' else 'FAIL' end, msg);
    ok := false; msg := null; begin insert into public.approval_events(shop_id, ticket_id, estimate_version_id, decision) values (sa, ta, va, 'approved'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Nobody can insert a fake approval record|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'insert allowed'));

    -- Revise: v2 supersedes v1, v1 can no longer be approved
    va2 := public.create_estimate_version(ta, null, null);
    ok := false; msg := null; begin perform public.record_approval(va, 'approved', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|An old, replaced estimate version cannot be approved|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    select count(*) into k from public.estimate_items where estimate_version_id = va2;
    r := r || format('%s|New version copies the previous lines|%s lines', case when k = 2 then 'PASS' else 'FAIL' end, k);
    perform public.submit_estimate(va2);
    ev := public.record_approval(va2, 'approved', 'Customer said yes at counter');
    select status into msg from public.repair_tickets where id = ta;
    r := r || format('%s|Approval moves the ticket to approved|%s', case when msg = 'approved' then 'PASS' else 'FAIL' end, msg);
    select count(*) into k from public.ticket_part_usage where ticket_id = ta and consumed_at is null;
    r := r || format('%s|Approved stock parts become planned parts (not deducted yet)|%s planned', case when k = 1 then 'PASS' else 'FAIL' end, k);
    select qty_on_hand into n from public.inventory_items where id = ia;
    r := r || format('%s|Approval alone does not touch stock|%s on hand', case when n = 5 then 'PASS' else 'FAIL' end, n);
    ok := false; msg := null; begin perform public.create_estimate_version(ta, null, null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|An approved estimate cannot be replaced (use a change order)|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));

    -- Change order: separate version, separate decision
    co := public.create_change_order(ta, 'Rear rotor bent');
    select id into cov from public.estimate_versions where change_order_id = co;
    insert into public.estimate_items(shop_id, estimate_version_id, kind, description, qty, unit_price) values (sa, cov, 'part', 'Rotor', 1, 39.99);
    perform public.submit_estimate(cov);
    select count(*) into k from public.estimate_versions where change_order_id = co and status = 'pending';
    r := r || format('%s|Change order waits for its own approval|%s pending', case when k = 1 then 'PASS' else 'FAIL' end, k);
    perform public.record_approval(cov, 'declined', 'Customer will think about it');
    select status into msg from public.change_orders where id = co;
    r := r || format('%s|Declining the change order is recorded on it|%s', case when msg = 'declined' then 'PASS' else 'FAIL' end, msg);
    select status into msg from public.estimate_versions where id = va2;
    r := r || format('%s|Declining the change order leaves the original approval alone|%s', case when msg = 'approved' then 'PASS' else 'FAIL' end, msg);

    -- Stock: deduct once only
    select id into u1 from public.ticket_part_usage where ticket_id = ta limit 1;
    perform public.consume_part_usage(u1);
    ok := false; msg := null; begin perform public.consume_part_usage(u1); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|The same part cannot be deducted twice|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'deducted again'));
    k := public.consume_ticket_parts(ta);
    select qty_on_hand into n from public.inventory_items where id = ia;
    r := r || format('%s|Stock went down once: 5 - 2 = 3|%s on hand, %s more deducted by the bulk button', case when n = 3 and k = 0 then 'PASS' else 'FAIL' end, n, k);
    select count(*) into k from public.inventory_movements where inventory_item_id = ia;
    r := r || format('%s|Stock history: starting count + one use|%s movements', case when k = 2 then 'PASS' else 'FAIL' end, k);
    ok := false; msg := null; begin update public.inventory_items set qty_on_hand = 100 where id = ia; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Stock counts cannot be typed over (must go through the ledger)|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin perform public.adjust_inventory(ia, -50, 'adjust', null); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Stock cannot go below zero|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    k := 0; msg := null;
    begin update public.ticket_activity_log set action = 'edited' where shop_id = sa; get diagnostics k = row_count; exception when others then msg := sqlerrm; end;
    r := r || format('%s|The activity log cannot be edited|%s', case when k = 0 then 'PASS' else 'FAIL' end, coalesce(msg, k || ' rows changed'));
    select count(*) into k from public.ticket_activity_log where ticket_id = ta;
    r := r || format('%s|Activity is logged for the ticket|%s entries', case when k >= 8 then 'PASS' else 'FAIL' end, k);

    -- Demo data goes only into a new demo shop
    sb := public.create_demo_shop();
    select count(*) into k from public.customers where shop_id = sa;
    r := r || format('%s|Demo data never lands in the real shop|shop A still has %s customer', case when k = 1 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.shops where id = sb and is_demo;
    r := r || format('%s|Demo data goes into a separate shop marked DEMO|%s demo shop', case when k = 1 then 'PASS' else 'FAIL' end, k);

    -- Join code: owner A invites B, then B can see shop A
    code := public.regenerate_join_code(sa);
    execute 'reset role';
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    perform public.join_shop_with_code(code);
    select count(*) into k from public.repair_tickets where id = ta;
    r := r || format('%s|With the owner''s join code, staff can see the shop|%s ticket visible', case when k = 1 then 'PASS' else 'FAIL' end, k);
    select role into msg from public.shop_members where shop_id = sa and user_id = ub;
    r := r || format('%s|Staff who join start as front desk, not owner|%s', case when msg = 'front_desk' then 'PASS' else 'FAIL' end, msg);
    ok := false; msg := null; begin perform public.set_member_role(sa, ub, 'owner'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Staff cannot promote themselves to owner|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    execute 'reset role';

    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then
      r := r || format('FAIL|Test script stopped early|%s', sqlerrm);
    end if;
  end;

  foreach line in array r loop
    insert into ebp_test_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;

select (select count(*) from ebp_test_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_test_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_test_results
order by n nulls first;
