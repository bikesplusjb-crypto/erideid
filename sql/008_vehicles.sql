-- =====================================================================
-- eRideID · 008: scooters and motor systems
-- Adds what kind of vehicle each "bike" record is, and its motor system
-- (used to open the right error-code list in the Tech library).
-- Safe to run more than once. Existing records become e-bikes.
-- =====================================================================
alter table public.bikes add column if not exists vehicle_type text not null default 'ebike';
alter table public.bikes drop constraint if exists bikes_vehicle_type_check;
alter table public.bikes add constraint bikes_vehicle_type_check check (vehicle_type in ('ebike', 'escooter', 'other'));

alter table public.bikes add column if not exists drive_system text;
alter table public.bikes drop constraint if exists bikes_drive_system_check;
alter table public.bikes add constraint bikes_drive_system_check
  check (drive_system is null or drive_system ~ '^[a-z0-9-]{1,40}$');

create index if not exists bikes_shop_vehicle on public.bikes(shop_id, vehicle_type);
