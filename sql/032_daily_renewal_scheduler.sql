-- =====================================================================
-- eRideID · 032: run renewal reminders once a day (14:17 UTC, ~9:17 am ET).
-- Supabase only (needs pg_cron + pg_net). Not part of the local test stack.
-- =====================================================================
create extension if not exists pg_net;
create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'erideid-renewal-reminders';
select cron.schedule('erideid-renewal-reminders', '17 14 * * *',
  $job$ select net.http_post(
    url := 'https://yiodudlwihtaogvfrlvh.supabase.co/functions/v1/alerts',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-token', (select token from private.cron_tokens where name = 'alerts')),
    body := '{"kind":"renewals"}'::jsonb) $job$);
