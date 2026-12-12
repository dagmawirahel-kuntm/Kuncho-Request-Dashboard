-- Drivers who take the vehicle home.
--
-- Most of the fleet does not sleep at the yard: the dedicated driver
-- drives it home at night and starts the day from there. So the driver
-- says "Leaving home" in the morning and "Parked at home" at night, each
-- with the odometer reading. That tells the fleet where each vehicle is
-- overnight, shows any kilometres driven between parking and leaving, and
-- gives two odometer readings a day between fuel fill-ups, which the app
-- uses to estimate what is left in the tank and when the next fill-up is
-- due.
--
-- vehicle_odometer_points() hands the app the odometer and litres of each
-- fill-up alongside these check-ins. Drivers cannot read expenses, so it
-- returns only those three things, and only for vehicles the caller may
-- see (fleet managers and finance: all; a driver: their own vehicle).

create table if not exists public.vehicle_check_ins (
  id          uuid primary key default gen_random_uuid(),
  vehicle_id  uuid not null references public.vehicles(id) on delete cascade,
  staff_id    uuid references public.staff(id) on delete set null,
  kind        text not null check (kind in ('left_home', 'parked_home')),
  odometer_km numeric check (odometer_km >= 0),
  at          timestamptz not null default now(),
  note        text,
  created_by  uuid default auth.uid() references auth.users(id) on delete set null,
  created_at  timestamptz not null default now()
);

create index if not exists vehicle_check_ins_vehicle_idx on public.vehicle_check_ins (vehicle_id, at desc);

alter table public.vehicle_check_ins enable row level security;

-- Who runs the fleet (same as vehicles_manage).
create or replace function public.is_fleet_manager() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(get_user_role() = any (array['admin'::user_role, 'executive'::user_role, 'logistics_officer'::user_role]), false)
      or exists (select 1 from user_profiles where id = auth.uid() and is_logistics_officer = true)
$$;

drop policy if exists vehicle_check_ins_read on public.vehicle_check_ins;
create policy vehicle_check_ins_read on public.vehicle_check_ins for select using (
  (select is_fleet_manager())
  or (select get_user_role()) = any (array['finance'::user_role, 'operations_manager'::user_role])
  or (select is_ops_manager())
  or staff_id = (select my_staff_id())
  or exists (select 1 from vehicles v where v.id = vehicle_check_ins.vehicle_id and v.assigned_driver_id = (select my_staff_id()))
);

-- A driver checks in their own vehicle, as themselves.
drop policy if exists vehicle_check_ins_driver_insert on public.vehicle_check_ins;
create policy vehicle_check_ins_driver_insert on public.vehicle_check_ins for insert with check (
  staff_id = (select my_staff_id())
  and exists (select 1 from vehicles v where v.id = vehicle_check_ins.vehicle_id and v.assigned_driver_id = (select my_staff_id()))
);

drop policy if exists vehicle_check_ins_manage on public.vehicle_check_ins;
create policy vehicle_check_ins_manage on public.vehicle_check_ins for all using ((select is_fleet_manager()));

grant select, insert, update, delete on public.vehicle_check_ins to authenticated;

-- Odometer readings and litres for the fuel estimate: fill-ups (not
-- rejected) and home check-ins, oldest first.
create or replace function public.vehicle_odometer_points(p_vehicle_ids uuid[], p_since timestamptz default now() - interval '120 days')
returns table (vehicle_id uuid, at timestamptz, source text, odometer_km numeric, fuel_liters numeric, staff_id uuid)
language sql stable security definer set search_path = public as $$
  with allowed as (
    select v.id from vehicles v
     where v.id = any (p_vehicle_ids)
       and (is_fleet_manager()
            or get_user_role() = any (array['finance'::user_role, 'operations_manager'::user_role])
            or is_ops_manager()
            or v.assigned_driver_id = my_staff_id())
  )
  select e.vehicle_id,
         -- the fill-up's own day; the time it was entered when that is the same day
         case when e.date = (e.created_at at time zone 'Africa/Addis_Ababa')::date then e.created_at
              else (e.date + time '12:00') at time zone 'Africa/Addis_Ababa' end,
         'fill', e.odometer_km, e.fuel_liters, null::uuid
    from expenses e
   where e.expense_type = 'fuel' and e.vehicle_id in (select id from allowed)
     and e.approval_status is distinct from 'rejected'
     and e.date >= (p_since at time zone 'Africa/Addis_Ababa')::date
  union all
  select c.vehicle_id, c.at, c.kind, c.odometer_km, null, c.staff_id
    from vehicle_check_ins c
   where c.vehicle_id in (select id from allowed) and c.at >= p_since
  order by 2
$$;

revoke all on function public.vehicle_odometer_points(uuid[], timestamptz) from public;
grant execute on function public.vehicle_odometer_points(uuid[], timestamptz) to authenticated;
grant execute on function public.is_fleet_manager() to authenticated;
