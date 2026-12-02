-- =====================================================================
-- eRideID · 010: checks for 009 (error log + rewritten security rules).
-- Runs inside a transaction that is rolled back: leaves nothing behind.
-- Expect: "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_err_results;
create temp table ebp_err_results(n serial, result text, test text, detail text);

do $outer$
declare
  r text[] := '{}'; line text;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid(); uadm uuid := gen_random_uuid();
  sa uuid; sb uuid; ta uuid; ca uuid; ba uuid; k integer; ok boolean; msg text;
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'err-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'err-b-' || ub || '@example.com', 'authenticated', 'authenticated'),
      (uadm, 'err-adm-' || uadm || '@example.com', 'authenticated', 'authenticated');
    insert into public.platform_admins(user_id) values (uadm);

    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('Err Shop B');
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Err Shop A');
    insert into public.customers(shop_id, name) values (sa, 'C') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name) values (sa, ca, 'B') returning id into ba;
    insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint) values (sa, ca, ba, 'x') returning id into ta;

    ok := true; msg := null; begin insert into public.client_errors(shop_id, kind, message, page) values (sa, 'crash', 'TypeError: test', '#/dashboard'); exception when others then ok := false; msg := sqlerrm; end;
    r := r || format('%s|A signed-in user can report an error for their own shop|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'saved'));
    ok := false; msg := null; begin insert into public.client_errors(shop_id, kind, message) values (sb, 'crash', 'x'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|They can''t file errors under another shop|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin insert into public.client_errors(user_id, kind, message) values (ub, 'crash', 'x'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|They can''t file errors in someone else''s name|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin perform count(*) from public.client_errors; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop users can''t read the error log|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'readable'));
    ok := false; msg := null; begin perform * from public.admin_errors(10); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop users can''t open the Admin error list|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'allowed'));
    ok := false; msg := null; begin insert into public.client_errors(kind, message) values ('crash', repeat('x', 501)); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Overlong error messages are refused|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    for k in 1..40 loop insert into public.client_errors(kind, message) values ('crash', 'flood ' || k); end loop;
    execute 'reset role';
    select count(*) into k from public.client_errors where user_id = ua;
    r := r || format('%s|A broken page can''t flood the log (max 30 per hour)|%s stored from 41 attempts', case when k = 30 then 'PASS' else 'FAIL' end, k);

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.shop_members where shop_id = sb;
    r := r || format('%s|Rewritten rule: users still can''t see other shops'' staff|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    select count(*) into k from public.shop_members where user_id = ua;
    r := r || format('%s|Rewritten rule: users still see their own memberships|%s rows', case when k = 1 then 'PASS' else 'FAIL' end, k);
    ok := true; msg := null; begin insert into public.ticket_activity_log(shop_id, ticket_id, actor_id, action, detail) values (sa, ta, ua, 'note', '{"text":"hi"}'); exception when others then ok := false; msg := sqlerrm; end;
    r := r || format('%s|Rewritten rule: staff can still add notes in their own name|%s', case when ok then 'PASS' else 'FAIL' end, coalesce(msg, 'added'));
    ok := false; msg := null; begin insert into public.ticket_activity_log(shop_id, ticket_id, actor_id, action, detail) values (sa, ta, ub, 'note', '{"text":"fake"}'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Rewritten rule: nobody can add a note as someone else|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', uadm, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select count(*) into k from public.admin_errors(500) e where e.shop_name = 'Err Shop A' and e.user_email like 'err-a-%';
    r := r || format('%s|The software owner sees errors with shop name and email|%s match', case when k = 1 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';

    select count(*) into k from pg_indexes where schemaname = 'public' and indexname in ('repair_tickets_bike', 'part_usage_ticket_fk', 'bikes_shop_updated', 'shop_members_user');
    r := r || format('%s|Speed indexes are in place|%s of 4', case when k = 4 then 'PASS' else 'FAIL' end, k);
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_err_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;

select (select count(*) from ebp_err_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_err_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_err_results
order by n nulls first;
