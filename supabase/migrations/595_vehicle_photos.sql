-- Condition log: dated, tagged photos of each vehicle.
--
-- vehicles.image_url stays the one "cover" photo. This table holds the
-- history behind it: the photo taken when a driver takes the vehicle,
-- damage as it is found, the same spot after repair, and routine
-- check-ups. A damage or after-repair photo can point at the
-- maintenance request it belongs to.
--
-- Everyone signed in can see the log (as with vehicles); the fleet
-- managers who can edit vehicles can add, change and remove photos.

create table if not exists public.vehicle_photos (
  id             uuid primary key default gen_random_uuid(),
  vehicle_id     uuid not null references public.vehicles(id) on delete cascade,
  photo_url      text not null,
  kind           text not null default 'routine'
                 check (kind in ('handover', 'damage', 'after_repair', 'routine')),
  taken_on       date not null default current_date,
  note           text,
  maintenance_id uuid references public.vehicle_maintenance_requests(id) on delete set null,
  created_by     uuid default auth.uid() references auth.users(id) on delete set null,
  created_at     timestamptz not null default now()
);

create index if not exists vehicle_photos_vehicle_idx
  on public.vehicle_photos (vehicle_id, taken_on desc, created_at desc);
create index if not exists vehicle_photos_maintenance_idx
  on public.vehicle_photos (maintenance_id) where maintenance_id is not null;

alter table public.vehicle_photos enable row level security;

drop policy if exists vehicle_photos_read on public.vehicle_photos;
create policy vehicle_photos_read on public.vehicle_photos
  for select using ((select get_user_role()) is not null);

drop policy if exists vehicle_photos_manage on public.vehicle_photos;
create policy vehicle_photos_manage on public.vehicle_photos
  for all using (
    (select get_user_role()) = any (array['admin'::user_role, 'executive'::user_role, 'logistics_officer'::user_role])
    or exists (select 1 from public.user_profiles
               where user_profiles.id = (select auth.uid()) and user_profiles.is_logistics_officer = true)
  );

grant select, insert, update, delete on public.vehicle_photos to authenticated;
