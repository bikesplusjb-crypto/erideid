-- =====================================================================
-- eRideID · 011: the last indexes the database advisor asked for.
-- (Two names in 009 were already taken by older indexes on different
-- columns, so those were skipped; these use new names.)
-- =====================================================================
create index if not exists estimate_items_version_fk on public.estimate_items(estimate_version_id);
create index if not exists part_usage_ticket_fk on public.ticket_part_usage(ticket_id);
create index if not exists client_errors_shop on public.client_errors(shop_id);
create index if not exists client_errors_user on public.client_errors(user_id, created_at desc);
