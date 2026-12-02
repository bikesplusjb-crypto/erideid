-- =====================================================================
-- eRideID · 012: customer texts/emails and estimate approval links
--
-- * Customers get consent ticks (OK to text / OK to email) and an opt-out date.
-- * Staff queue a message from a ticket with queue_message(). The database,
--   not the browser, writes the text (shop name first, "Reply STOP to opt out"
--   on texts), checks consent, the shop's plan and daily limits, and logs it.
-- * The "notify" Edge Function sends queued messages through Twilio (texts)
--   or Resend (email) using secrets stored only in Supabase, and records the
--   result with mark_message() (service role only).
-- * Estimate approval links: a random token (only its SHA-256 is stored) lets
--   the customer view that one estimate and approve or decline it, without an
--   account. Links expire after 14 days and stop working once decided.
-- Safe to run more than once.
-- =====================================================================

-- 1. consent + shop contact details ---------------------------------------
alter table public.customers add column if not exists sms_ok boolean not null default false;
alter table public.customers add column if not exists email_ok boolean not null default false;
alter table public.customers add column if not exists sms_opt_out_at timestamptz;
alter table public.shops add column if not exists contact_phone text check (contact_phone is null or length(contact_phone) <= 40);
alter table public.shops add column if not exists reply_email text check (reply_email is null or reply_email ~* '^[^@\s]+@[^@\s]+\.[^@\s]+$');

create or replace function public.set_shop_contact(p_shop uuid, p_phone text, p_reply_email text)
returns void language plpgsql security definer set search_path = public
as $$ begin
  perform public.require_owner(p_shop);
  if p_reply_email is not null and trim(p_reply_email) <> '' and trim(p_reply_email) !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That reply email address doesn''t look right.';
  end if;
  update public.shops set contact_phone = nullif(left(trim(coalesce(p_phone, '')), 40), ''),
                          reply_email = nullif(trim(coalesce(p_reply_email, '')), '')
   where id = p_shop;
end; $$;

-- 2. approval decisions can now come from staff or from the customer's link --
alter table public.approval_events drop constraint if exists approval_events_method_check;
alter table public.approval_events add constraint approval_events_method_check
  check (method in ('pilot_simulation', 'staff', 'customer_link'));
alter table public.approval_events add column if not exists decided_by_name text check (decided_by_name is null or length(decided_by_name) <= 120);

-- Shared by staff recording and customer links: one place applies a decision.
create or replace function public.apply_estimate_decision(p_version uuid, p_decision text, p_note text, p_method text, p_name text)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v record; t record; ev uuid;
begin
  select * into v from public.estimate_versions where id = p_version for update;
  if not found then raise exception 'Estimate not found.'; end if;
  if p_decision not in ('approved', 'declined', 'change_requested') then raise exception 'Unknown decision.'; end if;
  if v.status <> 'pending' then
    raise exception 'Only a version waiting for a decision can be approved or declined (this one is %).', v.status;
  end if;
  insert into public.approval_events(shop_id, ticket_id, estimate_version_id, decision, note, total_at_decision, actor_id, method, decided_by_name)
  values (v.shop_id, v.ticket_id, v.id, p_decision, left(p_note, 1000), v.total, auth.uid(), p_method, left(p_name, 120)) returning id into ev;
  update public.estimate_versions set status = p_decision, decided_at = now() where id = v.id;
  if v.kind = 'change_order' then
    update public.change_orders set status = p_decision where id = v.change_order_id;
  elsif p_decision = 'approved' then
    select * into t from public.repair_tickets where id = v.ticket_id;
    if t.status = 'estimate_pending' then update public.repair_tickets set status = 'approved' where id = t.id; end if;
  end if;
  if p_decision = 'approved' then
    insert into public.ticket_part_usage(shop_id, ticket_id, inventory_item_id, estimate_item_id, qty, added_by)
    select i.shop_id, v.ticket_id, i.inventory_item_id, i.id, i.qty, auth.uid()
      from public.estimate_items i where i.estimate_version_id = v.id and i.inventory_item_id is not null
    on conflict (estimate_item_id) do nothing;
  end if;
  perform public.log_activity(v.shop_id, v.ticket_id, 'approval_recorded',
    jsonb_build_object('decision', p_decision, 'version_no', v.version_no, 'kind', v.kind, 'total', v.total,
                       'method', p_method, 'name', left(p_name, 120), 'note', left(p_note, 1000)));
  -- the customer's link has done its job
  update public.approval_links set used_at = coalesce(used_at, now()) where estimate_version_id = v.id;
  return ev;
end; $$;
revoke all on function public.apply_estimate_decision(uuid, text, text, text, text) from public, anon, authenticated;

-- Staff recording (customer decided in person or on the phone).
create or replace function public.record_approval(p_version uuid, p_decision text, p_note text default null)
returns uuid language plpgsql security definer set search_path = public
as $$
declare v record;
begin
  select * into v from public.estimate_versions where id = p_version;
  if not found then raise exception 'Estimate not found.'; end if;
  perform public.require_member(v.shop_id);
  return public.apply_estimate_decision(p_version, p_decision, p_note, 'staff', null);
end; $$;

-- 3. approval links --------------------------------------------------------
create table if not exists public.approval_links (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  estimate_version_id uuid not null references public.estimate_versions(id) on delete cascade,
  token_hash bytea not null unique,
  expires_at timestamptz not null default (now() + interval '14 days'),
  used_at timestamptz,
  viewed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists approval_links_version on public.approval_links(estimate_version_id);
create index if not exists approval_links_shop on public.approval_links(shop_id);
create index if not exists approval_links_created_by on public.approval_links(created_by);
alter table public.approval_links enable row level security;
revoke all on public.approval_links from anon, authenticated;

create or replace function public.link_hash(p_token text) returns bytea
language sql immutable set search_path = public as $$ select sha256(convert_to(coalesce(p_token, ''), 'UTF8')) $$;
revoke all on function public.link_hash(text) from public, anon, authenticated;

-- 4. message log -----------------------------------------------------------
create table if not exists public.ticket_messages (
  id uuid primary key default gen_random_uuid(),
  shop_id uuid not null references public.shops(id) on delete cascade,
  ticket_id uuid not null references public.repair_tickets(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  channel text not null check (channel in ('sms', 'email')),
  template text not null check (template in ('ready', 'estimate', 'parts', 'custom')),
  to_address text not null check (length(to_address) between 3 and 200),
  subject text check (subject is null or length(subject) <= 200),
  body text not null check (length(body) between 1 and 1600),
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'failed')),
  provider_id text check (provider_id is null or length(provider_id) <= 200),
  error text check (error is null or length(error) <= 500),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index if not exists ticket_messages_ticket on public.ticket_messages(ticket_id, created_at desc);
create index if not exists ticket_messages_shop_day on public.ticket_messages(shop_id, created_at desc);
create index if not exists ticket_messages_customer on public.ticket_messages(customer_id);
create index if not exists ticket_messages_created_by on public.ticket_messages(created_by);
alter table public.ticket_messages enable row level security;
revoke all on public.ticket_messages from anon, authenticated;
grant select on public.ticket_messages to authenticated;
drop policy if exists ticket_messages_member_select on public.ticket_messages;
create policy ticket_messages_member_select on public.ticket_messages for select to authenticated
  using (public.is_shop_member(shop_id));

-- Where approval links point. Change here if the site moves.
create or replace function public.approval_base_url() returns text language sql immutable as $$ select 'https://erideid.com/approve/?t=' $$;

create or replace function public.queue_message(p_ticket uuid, p_template text, p_channel text, p_custom text default null)
returns table(id uuid, channel text, to_address text, subject text, body text)
language plpgsql security definer set search_path = public
as $$
declare
  t record; c record; s record; b record; v record;
  msg_body text; msg_subject text; dest text; token text; bike text; n_shop integer; n_ticket integer; mid uuid;
begin
  select * into t from public.repair_tickets where repair_tickets.id = p_ticket;
  if not found then raise exception 'Ticket not found.'; end if;
  perform public.require_member(t.shop_id);
  if not public.shop_is_writable(t.shop_id) then
    raise exception 'READ_ONLY_SHOP: This shop is read-only because its free trial has ended or its subscription is not active. Go to Settings → Billing to subscribe.' using errcode = 'P0001';
  end if;
  if p_channel not in ('sms', 'email') then raise exception 'Choose text or email.'; end if;
  if p_template not in ('ready', 'estimate', 'parts', 'custom') then raise exception 'Unknown message type.'; end if;
  select * into c from public.customers where customers.id = t.customer_id;
  select * into s from public.shops where shops.id = t.shop_id;
  select * into b from public.bikes where bikes.id = t.bike_id;
  bike := coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name, 'bike');

  -- consent and contact details
  if p_channel = 'sms' then
    if c.sms_opt_out_at is not null then raise exception 'This customer replied STOP to texts. Ask them in person before texting again, or use email.'; end if;
    if not c.sms_ok then raise exception 'This customer hasn''t agreed to texts yet. Tick "OK to text" on their customer page first.'; end if;
    dest := regexp_replace(coalesce(c.phone, ''), '[^0-9+]', '', 'g');
    if length(regexp_replace(dest, '\D', '', 'g')) < 10 then raise exception 'This customer has no mobile number on file.'; end if;
    if dest !~ '^\+' then
      dest := regexp_replace(dest, '\D', '', 'g');
      dest := case when length(dest) = 10 then '+1' || dest when length(dest) = 11 and left(dest, 1) = '1' then '+' || dest else '+' || dest end;
    end if;
  else
    if not c.email_ok then raise exception 'This customer hasn''t agreed to emails yet. Tick "OK to email" on their customer page first.'; end if;
    dest := trim(coalesce(c.email, ''));
    if dest !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'This customer has no email address on file.'; end if;
  end if;

  -- limits: protects shops (and their texting bill) from mistakes and misuse
  select count(*) into n_shop from public.ticket_messages m where m.shop_id = t.shop_id and m.created_at > now() - interval '1 day';
  if n_shop >= 300 then raise exception 'This shop has sent 300 messages in the last day. Try again tomorrow, or contact eRideID support.'; end if;
  select count(*) into n_ticket from public.ticket_messages m where m.ticket_id = t.id and m.created_at > now() - interval '1 day';
  if n_ticket >= 10 then raise exception 'This ticket has had 10 messages today. Give the customer a call instead.'; end if;

  -- the words
  if p_template = 'ready' then
    msg_subject := 'Your ' || bike || ' is ready for pickup';
    msg_body := 'Your ' || bike || ' is ready for pickup (ticket #' || t.ticket_number || ').';
  elsif p_template = 'parts' then
    msg_subject := 'Update on your ' || bike;
    msg_body := 'We''re waiting on parts for your ' || bike || ' (ticket #' || t.ticket_number || '). We''ll let you know as soon as work continues.';
  elsif p_template = 'estimate' then
    select * into v from public.estimate_versions ev where ev.ticket_id = t.id and ev.status = 'pending' order by ev.version_no desc limit 1;
    if not found then raise exception 'There''s no estimate waiting for approval on this ticket. Lock the estimate ("mark as sent") first.'; end if;
    token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    insert into public.approval_links(shop_id, estimate_version_id, token_hash, created_by)
    values (t.shop_id, v.id, public.link_hash(token), auth.uid());
    msg_subject := 'Your estimate for ' || bike;
    msg_body := 'Your estimate for ' || bike || ' is ready: $' || to_char(coalesce(v.total, 0), 'FM999,999,990.00') ||
                '. Review and approve: ' || public.approval_base_url() || token;
  else
    if p_custom is null or length(trim(p_custom)) < 2 then raise exception 'Write the message first.'; end if;
    if length(p_custom) > 600 then raise exception 'Keep custom messages under 600 characters.'; end if;
    msg_subject := 'Message about your ' || bike;
    msg_body := trim(p_custom);
  end if;

  if p_channel = 'sms' then
    msg_body := s.name || ': ' || msg_body || coalesce(' Questions? ' || s.contact_phone, '') || ' Reply STOP to opt out.';
    msg_subject := null;
  else
    msg_subject := s.name || ': ' || msg_subject;
    msg_body := 'Hi ' || split_part(trim(c.name), ' ', 1) || ',' || chr(10) || chr(10) || msg_body || chr(10) || chr(10) ||
                s.name || coalesce(chr(10) || s.contact_phone, '') || chr(10) || chr(10) ||
                'You get these emails because you asked ' || s.name || ' to keep you updated about your repair.';
  end if;

  insert into public.ticket_messages(shop_id, ticket_id, customer_id, channel, template, to_address, subject, body, created_by)
  values (t.shop_id, t.id, c.id, p_channel, p_template, dest, msg_subject, left(msg_body, 1600), auth.uid()) returning ticket_messages.id into mid;
  perform public.log_activity(t.shop_id, t.id, 'message_queued', jsonb_build_object('channel', p_channel, 'template', p_template, 'message_id', mid));
  return query select mid, p_channel, dest, msg_subject, left(msg_body, 1600);
end; $$;

-- Only the sending service (service role) records results.
create or replace function public.mark_message(p_id uuid, p_status text, p_provider_id text default null, p_error text default null)
returns void language plpgsql security definer set search_path = public
as $$
declare m record;
begin
  if p_status not in ('sending', 'sent', 'failed') then raise exception 'Unknown status.'; end if;
  update public.ticket_messages set status = p_status, provider_id = coalesce(left(p_provider_id, 200), provider_id),
         error = left(p_error, 500), sent_at = case when p_status = 'sent' then now() else sent_at end
   where id = p_id returning * into m;
  if not found then raise exception 'Message not found.'; end if;
  -- Twilio error 21610: the number replied STOP. Respect it everywhere.
  if p_status = 'failed' and m.channel = 'sms' and p_error ilike '%21610%' then
    update public.customers set sms_ok = false, sms_opt_out_at = now() where id = m.customer_id;
  end if;
  insert into public.ticket_activity_log(shop_id, ticket_id, actor_id, action, detail)
  values (m.shop_id, m.ticket_id, null, case when p_status = 'sent' then 'message_sent' when p_status = 'failed' then 'message_failed' else 'message_sending' end,
          jsonb_build_object('channel', m.channel, 'template', m.template, 'message_id', m.id, 'error', left(p_error, 200)));
end; $$;

-- 5. what the customer sees through the link (anonymous) ----------------------
create or replace function public.public_estimate(p_token text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare l record; v record; t record; s record; b record; c record; items jsonb;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then return jsonb_build_object('error', 'invalid'); end if;
  select * into l from public.approval_links where token_hash = public.link_hash(p_token);
  if not found then return jsonb_build_object('error', 'invalid'); end if;
  select * into v from public.estimate_versions where id = l.estimate_version_id;
  select * into t from public.repair_tickets where id = v.ticket_id;
  select * into s from public.shops where id = v.shop_id;
  select * into b from public.bikes where id = t.bike_id;
  select * into c from public.customers where id = t.customer_id;
  if l.expires_at < now() and v.status = 'pending' then
    return jsonb_build_object('error', 'expired', 'shop', s.name, 'shop_phone', s.contact_phone);
  end if;
  update public.approval_links set viewed_at = coalesce(viewed_at, now()) where id = l.id;
  select coalesce(jsonb_agg(jsonb_build_object('kind', i.kind, 'description', i.description, 'qty', i.qty, 'unit_price', i.unit_price)
         order by i.sort, i.created_at), '[]'::jsonb) into items
    from public.estimate_items i where i.estimate_version_id = v.id;
  return jsonb_build_object(
    'shop', s.name, 'shop_phone', s.contact_phone, 'ticket_number', t.ticket_number,
    'bike', coalesce(nullif(trim(concat_ws(' ', b.brand, b.model)), ''), b.name),
    'customer_first_name', split_part(trim(c.name), ' ', 1),
    'version_no', v.version_no, 'kind', v.kind, 'status', v.status,
    'subtotal', v.subtotal, 'tax', v.tax, 'total', v.total, 'notes', v.notes,
    'items', items, 'expires_at', l.expires_at, 'decided_at', v.decided_at);
end; $$;

create or replace function public.public_estimate_decide(p_token text, p_decision text, p_name text)
returns jsonb language plpgsql security definer set search_path = public
as $$
declare l record; v record;
begin
  if p_token is null or p_token !~ '^[0-9a-f]{64}$' then raise exception 'This link isn''t valid.'; end if;
  if p_decision not in ('approved', 'declined') then raise exception 'Choose approve or decline.'; end if;
  if p_name is null or length(trim(p_name)) < 2 then raise exception 'Please type your name.'; end if;
  select * into l from public.approval_links where token_hash = public.link_hash(p_token) for update;
  if not found then raise exception 'This link isn''t valid.'; end if;
  select * into v from public.estimate_versions where id = l.estimate_version_id;
  if v.status <> 'pending' then raise exception 'This estimate has already been %.', v.status; end if;
  if l.expires_at < now() then raise exception 'This link has expired. Please contact the shop for a new one.'; end if;
  perform public.apply_estimate_decision(v.id, p_decision, 'Decided by the customer through the estimate link', 'customer_link', trim(p_name));
  return jsonb_build_object('ok', true, 'decision', p_decision);
end; $$;

-- 6. permissions -------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array['set_shop_contact(uuid,text,text)', 'queue_message(uuid,text,text,text)', 'record_approval(uuid,text,text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array['public_estimate(text)', 'public_estimate_decide(text,text,text)'] loop
    execute format('revoke all on function public.%s from public', f);
    execute format('grant execute on function public.%s to anon, authenticated', f);
  end loop;
  foreach f in array array['mark_message(uuid,text,text,text)', 'approval_base_url()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  -- the sending service (Edge Function, service role) records results
  execute 'grant execute on function public.mark_message(uuid,text,text,text) to service_role';
end $$;
