-- =====================================================================
-- eRideID · 013: checks for 012 (customer messages + approval links).
-- Rolled back at the end: leaves nothing behind. Expect "N passed, 0 failed".
-- =====================================================================
drop table if exists pg_temp.ebp_msg_results;
create temp table ebp_msg_results(n serial, result text, test text, detail text);

do $outer$
declare
  r text[] := '{}'; line text;
  ua uuid := gen_random_uuid(); ub uuid := gen_random_uuid();
  sa uuid; sb uuid; ca uuid; ba uuid; ta uuid; ev uuid; tbk uuid; k integer; ok boolean; msg text; j jsonb; m record; tok text; body text;
begin
  begin
    insert into auth.users(id, email, aud, role) values
      (ua, 'msg-a-' || ua || '@example.com', 'authenticated', 'authenticated'),
      (ub, 'msg-b-' || ub || '@example.com', 'authenticated', 'authenticated');

    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sb := public.create_shop_workspace('Msg Shop B');
    execute 'reset role';

    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    sa := public.create_shop_workspace('Msg Shop A');
    perform public.set_shop_contact(sa, '(772) 555-0100', 'service@example.com');
    insert into public.customers(shop_id, name, phone, email) values (sa, 'Dana Rider', '(772) 555-0142', 'dana@example.com') returning id into ca;
    insert into public.bikes(shop_id, customer_id, name, brand, model) values (sa, ca, 'x', 'Aventon', 'Level 2') returning id into ba;
    insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint) values (sa, ca, ba, 'brakes') returning id into ta;

    ok := false; msg := null; begin perform * from public.queue_message(ta, 'ready', 'sms'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|No text without the customer''s OK|%s', case when ok and msg like '%agreed to texts%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'sent'), 60));
    ok := false; msg := null; begin perform * from public.queue_message(ta, 'ready', 'email'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|No email without the customer''s OK|%s', case when ok and msg like '%agreed to emails%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'sent'), 60));

    update public.customers set sms_ok = true, email_ok = true where id = ca;
    select * into m from public.queue_message(ta, 'ready', 'sms');
    r := r || format('%s|Ready-for-pickup text: shop name first, bike, ticket, shop phone, STOP line|%s',
      case when m.body like 'Msg Shop A: Your Aventon Level 2 is ready for pickup (ticket #%' and m.body like '%(772) 555-0100%' and m.body like '%Reply STOP to opt out.' then 'PASS' else 'FAIL' end, m.body);
    r := r || format('%s|Phone number converted for texting|%s', case when m.to_address = '+17725550142' then 'PASS' else 'FAIL' end, m.to_address);
    select * into m from public.queue_message(ta, 'parts', 'email');
    r := r || format('%s|Email has a subject, greeting and why-you-get-this line|%s', case when m.subject = 'Msg Shop A: Update on your Aventon Level 2' and m.body like 'Hi Dana,%' and m.body like '%asked Msg Shop A to keep you updated%' then 'PASS' else 'FAIL' end, left(m.subject, 60));
    ok := false; msg := null; begin perform * from public.queue_message(ta, 'custom', 'sms', ' '); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Empty custom message refused|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'sent'), 50));
    ok := false; msg := null; begin perform * from public.queue_message(ta, 'estimate', 'sms'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Estimate message needs a locked estimate|%s', case when ok and msg like '%no estimate waiting%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'sent'), 60));

    select count(*) into k from public.ticket_messages where ticket_id = ta;
    r := r || format('%s|Shop staff can see their ticket''s messages|%s', case when k = 2 then 'PASS' else 'FAIL' end, k);
    ok := false; msg := null; begin insert into public.ticket_messages(shop_id, ticket_id, customer_id, channel, template, to_address, body) values (sa, ta, ca, 'sms', 'custom', '+15555550000', 'spam'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Messages can''t be written directly (only through the checks)|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    ok := false; msg := null; begin perform public.mark_message(m.id, 'sent', 'x'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Shop staff can''t fake "sent" results|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    execute 'reset role';

    -- other shop can't message or read
    perform set_config('request.jwt.claims', json_build_object('sub', ub, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    ok := false; msg := null; begin perform * from public.queue_message(ta, 'ready', 'sms'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Another shop can''t message your customer|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'sent'), 50));
    select count(*) into k from public.ticket_messages where ticket_id = ta;
    r := r || format('%s|Another shop can''t read your messages|%s rows', case when k = 0 then 'PASS' else 'FAIL' end, k);
    execute 'reset role';

    -- sending service records results; STOP replies are respected
    execute 'set local role service_role';
    perform public.mark_message(m.id, 'sent', 'SM123');
    execute 'reset role';
    select status into msg from public.ticket_messages where id = m.id;
    r := r || format('%s|Sending service records "sent"|%s', case when msg = 'sent' then 'PASS' else 'FAIL' end, msg);
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    select * into m from public.queue_message(ta, 'custom', 'sms', 'Your loaner is ready too.');
    execute 'reset role';
    execute 'set local role service_role';
    perform public.mark_message(m.id, 'failed', null, 'Twilio 21610: Attempt to send to unsubscribed recipient');
    execute 'reset role';
    select sms_ok::text || '/' || (sms_opt_out_at is not null)::text into msg from public.customers where id = ca;
    r := r || format('%s|A STOP reply turns texting off for that customer|%s', case when msg = 'false/true' then 'PASS' else 'FAIL' end, msg);
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    update public.customers set sms_ok = true where id = ca;
    ok := false; msg := null; begin perform * from public.queue_message(ta, 'ready', 'sms'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|After STOP, ticking OK again doesn''t restart texts|%s', case when ok and msg like '%replied STOP%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'sent'), 60));

    -- estimate link
    ev := public.create_estimate_version(ta, null, null);
    insert into public.estimate_items(shop_id, estimate_version_id, kind, description, qty, unit_price) values (sa, ev, 'labor', 'Brake bleed', 1, 60), (sa, ev, 'part', 'Pads', 2, 15);
    perform public.submit_estimate(ev);
    select * into m from public.queue_message(ta, 'estimate', 'email');
    tok := substring(m.body from 'approve/\?t=([0-9a-f]{64})');
    r := r || format('%s|Estimate email carries a private approval link|%s', case when tok is not null and m.body like '%Review and approve:%' then 'PASS' else 'FAIL' end, coalesce(left(tok, 8), 'none') || '…');
    execute 'reset role';
    select count(*) into k from public.approval_links where token_hash = sha256(convert_to(tok, 'UTF8'));
    r := r || format('%s|Only a fingerprint of the link is stored|%s', case when k = 1 and not exists (select 1 from public.approval_links where token_hash = convert_to(tok, 'UTF8')) then 'PASS' else 'FAIL' end, k);

    execute 'set local role anon';
    perform set_config('request.jwt.claims', '{"role":"anon"}', true);
    j := public.public_estimate(tok);
    r := r || format('%s|Customer sees the estimate through the link (no account)|%s', case when j->>'shop' = 'Msg Shop A' and (j->>'total')::numeric > 0 and jsonb_array_length(j->'items') = 2 and j->>'customer_first_name' = 'Dana' then 'PASS' else 'FAIL' end, left(j::text, 70));
    r := r || format('%s|The link shows no phone, email or other customers|%s', case when j::text not like '%555-0142%' and j::text not like '%dana@%' then 'PASS' else 'FAIL' end, 'checked');
    j := public.public_estimate(repeat('a', 64));
    r := r || format('%s|A made-up link shows nothing|%s', case when j->>'error' = 'invalid' then 'PASS' else 'FAIL' end, j::text);
    ok := false; msg := null; begin perform count(*) from public.approval_links; exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Visitors can''t list approval links|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'readable'), 50));
    ok := false; msg := null; begin perform public.public_estimate_decide(tok, 'approved', ''); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|Approval needs the customer''s typed name|%s', case when ok then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 50));
    j := public.public_estimate_decide(tok, 'approved', 'Dana Rider');
    execute 'reset role';
    select status into msg from public.estimate_versions where id = ev;
    select count(*) into k from public.approval_events where estimate_version_id = ev and method = 'customer_link' and decided_by_name = 'Dana Rider';
    r := r || format('%s|Customer approval updates the estimate and records who approved|%s, %s event', case when msg = 'approved' and k = 1 then 'PASS' else 'FAIL' end, msg, k);
    select status into msg from public.repair_tickets where id = ta;
    r := r || format('%s|Ticket moves on when the customer approves (if it was waiting)|%s', case when msg in ('approved', 'checked_in', 'inspection') then 'PASS' else 'FAIL' end, msg);
    execute 'set local role anon';
    ok := false; msg := null; begin perform public.public_estimate_decide(tok, 'declined', 'Someone Else'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A used link can''t change the decision|%s', case when ok and msg like '%already been approved%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'allowed'), 60));
    execute 'reset role';
    update public.approval_links set expires_at = now() - interval '1 day' where token_hash = public.link_hash(tok);
    execute 'set local role anon';
    j := public.public_estimate(tok);
    r := r || format('%s|A decided estimate still shows its result after the link expires|%s', case when j->>'status' = 'approved' then 'PASS' else 'FAIL' end, coalesce(j->>'status', j->>'error'));
    execute 'reset role';

    -- staff recording still works (method = staff)
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    insert into public.repair_tickets(shop_id, customer_id, bike_id, complaint) values (sa, ca, ba, 'tune-up') returning id into tbk;
    ev := public.create_estimate_version(tbk, null, null);
    insert into public.estimate_items(shop_id, estimate_version_id, kind, description, qty, unit_price) values (sa, ev, 'labor', 'Tune-up', 1, 80);
    perform public.submit_estimate(ev);
    perform public.record_approval(ev, 'declined', 'by phone');
    execute 'reset role';
    select count(*) into k from public.approval_events where estimate_version_id = ev and method = 'staff';
    r := r || format('%s|Staff can still record a decision made in person or by phone|%s', case when k = 1 then 'PASS' else 'FAIL' end, k);

    -- read-only shop can't send
    update public.shops set trial_ends_at = now() - interval '1 minute' where id = sa;
    perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
    execute 'set local role authenticated';
    ok := false; msg := null; begin perform * from public.queue_message(ta, 'parts', 'email'); exception when others then ok := true; msg := sqlerrm; end;
    r := r || format('%s|A shop whose trial ended can''t send messages|%s', case when ok and msg like 'READ_ONLY_SHOP%' then 'PASS' else 'FAIL' end, left(coalesce(msg, 'sent'), 40));
    execute 'reset role';
    raise exception 'ebp_test_rollback';
  exception when others then
    if sqlerrm <> 'ebp_test_rollback' then r := r || format('FAIL|Test script stopped early|%s', sqlerrm); end if;
  end;
  foreach line in array r loop
    insert into ebp_msg_results(result, test, detail) values (split_part(line, '|', 1), split_part(line, '|', 2), split_part(line, '|', 3));
  end loop;
end $outer$;

select (select count(*) from ebp_msg_results where result = 'PASS') || ' passed, '
    || (select count(*) from ebp_msg_results where result <> 'PASS') || ' failed' as summary,
       null::int as n, null as result, null as test, null as detail
union all
select null, n, result, test, detail from ebp_msg_results
order by n nulls first;
