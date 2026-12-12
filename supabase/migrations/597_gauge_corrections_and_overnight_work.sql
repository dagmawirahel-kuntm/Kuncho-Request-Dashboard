-- Make the fuel guess the driver's tool, and treat home parking as the
-- company's arrangement rather than something to police.
--
-- 1. vehicle_energy_log.odometer_km: when a driver says "my gauge says a
--    quarter", the reading carries the odometer at that moment, so the
--    fuel guess restarts from the gauge instead of arguing with it.
-- 2. vehicle_check_ins.overnight_work: vehicles are kept at the drivers'
--    homes because the yard has no room for them, and a run at night can
--    be work. When the odometer has moved since parking, the driver can
--    say it was a work run (with a note), and the fleet page shows it as
--    such instead of an unexplained gap.
-- 3. vehicle_odometer_points() also returns gauge readings that carry an
--    odometer (source 'gauge'), and each check-in's note and work flag.

alter table public.vehicle_energy_log add column if not exists odometer_km numeric check (odometer_km >= 0);
alter table public.vehicle_check_ins add column if not exists overnight_work boolean;

drop function if exists public.vehicle_odometer_points(uuid[], timestamptz);
create function public.vehicle_odometer_points(p_vehicle_ids uuid[], p_since timestamptz default now() - interval '120 days')
returns table (vehicle_id uuid, at timestamptz, source text, odometer_km numeric, fuel_liters numeric, staff_id uuid,
               note text, overnight_work boolean)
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
         case when e.date = (e.created_at at time zone 'Africa/Addis_Ababa')::date then e.created_at
              else (e.date + time '12:00') at time zone 'Africa/Addis_Ababa' end,
         'fill', e.odometer_km, e.fuel_liters, null::uuid, null::text, null::boolean
    from expenses e
   where e.expense_type = 'fuel' and e.vehicle_id in (select id from allowed)
     and e.approval_status is distinct from 'rejected'
     and e.date >= (p_since at time zone 'Africa/Addis_Ababa')::date
  union all
  select c.vehicle_id, c.at, c.kind, c.odometer_km, null, c.staff_id, c.note, c.overnight_work
    from vehicle_check_ins c
   where c.vehicle_id in (select id from allowed) and c.at >= p_since
  union all
  select l.vehicle_id, l.reading_at, 'gauge', l.odometer_km, l.fuel_liters, null, l.note, null
    from vehicle_energy_log l
   where l.vehicle_id in (select id from allowed) and l.reading_at >= p_since
     and l.odometer_km is not null and l.fuel_liters is not null
  order by 2
$$;
revoke all on function public.vehicle_odometer_points(uuid[], timestamptz) from public;
grant execute on function public.vehicle_odometer_points(uuid[], timestamptz) to authenticated;
