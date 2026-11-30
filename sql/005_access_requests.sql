-- =====================================================================
-- eRideID · "Request access" form on erideid.com
-- Run after 004. Safe to run more than once.
--
-- Visitors (signed out) can ADD a request and nothing else: they can't
-- read, change or delete any request, including their own. You read the
-- requests in Supabase → Table Editor → access_requests.
-- =====================================================================

create table if not exists public.access_requests (
  id uuid primary key default gen_random_uuid(),
  shop_name text not null check (length(trim(shop_name)) between 1 and 160),
  contact_name text check (contact_name is null or length(contact_name) <= 120),
  email text not null check (length(email) <= 200 and email ~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  phone text check (phone is null or length(phone) <= 40),
  city text check (city is null or length(city) <= 120),
  weekly_repairs text check (weekly_repairs is null or weekly_repairs in ('Under 10', '10–30', '30–75', '75+')),
  message text check (message is null or length(message) <= 2000),
  status text not null default 'new' check (status in ('new', 'contacted', 'onboarded', 'declined')),
  created_at timestamptz not null default now()
);
create index if not exists access_requests_created on public.access_requests(created_at desc);

alter table public.access_requests enable row level security;
drop policy if exists access_requests_public_insert on public.access_requests;
create policy access_requests_public_insert on public.access_requests
  for insert to anon, authenticated
  with check (status = 'new');

revoke all on public.access_requests from anon, authenticated;
grant insert (shop_name, contact_name, email, phone, city, weekly_repairs, message) on public.access_requests to anon, authenticated;
