-- 573: Electric vehicles are measured by their battery, the way fuel
-- vehicles are measured by their fuel bills.
--
-- Two of our motorbikes are electric. They never produce a fuel bill, so the
-- vehicle log (563) had nothing to set their driving against: no "fuelled,
-- but no trip recorded", no km per litre. Now:
--   * A trip in an electric vehicle can carry the battery % at the start
--     and the end (next to the odometer). Each one is also a reading in the
--     vehicle's energy log, so its battery gauge stays current.
--   * The vehicle log adds, per electric vehicle: the battery used over the
--     period (every drop between one reading and the next), the part used on
--     recorded trips, the rest (battery used outside any recorded trip), and
--     km per full charge from trips with both readings.
--
-- (Dodai Electric Bike was set up as a fuel vehicle; it was corrected to
-- electric by hand before this migration.)

ALTER TABLE transport_trip_points ADD COLUMN IF NOT EXISTS charge_percent numeric
  CHECK (charge_percent IS NULL OR charge_percent BETWEEN 0 AND 100);
COMMENT ON COLUMN transport_trip_points.charge_percent IS 'Battery % at this point of the trip (electric vehicles only).';

-- ── Start ────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.fleet_trip_start(uuid, double precision, double precision, numeric, text, uuid, numeric, text, uuid, text, uuid);
CREATE FUNCTION public.fleet_trip_start(p_vehicle uuid, p_lat double precision, p_lng double precision, p_accuracy numeric, p_purpose text, p_project uuid, p_odometer numeric, p_note text, p_place uuid DEFAULT NULL::uuid, p_place_name text DEFAULT NULL::text, p_job uuid DEFAULT NULL::uuid, p_charge numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_staff uuid := current_staff_id();
  v vehicles; j transportation_requests; pl record; o record;
  v_purpose text := p_purpose; v_project uuid := p_project; v_id uuid; v_last numeric;
  v_type text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF p_lat IS NULL OR p_lng IS NULL THEN RAISE EXCEPTION 'A trip starts with your location. Turn on location for Kuncho and try again.'; END IF;
  IF v_staff IS NULL AND NOT fleet_can_see_all() THEN RAISE EXCEPTION 'Only our staff can drive our vehicles'; END IF;

  IF p_job IS NOT NULL THEN
    SELECT * INTO j FROM transportation_requests WHERE id = p_job FOR UPDATE;
    IF NOT FOUND OR j.transport_mode <> 'own_fleet' OR j.job_status NOT IN ('requested', 'assigned') THEN
      RAISE EXCEPTION 'This trip can''t be started now';
    END IF;
    IF NOT (j.assigned_staff_id IS NOT DISTINCT FROM v_staff OR j.assigned_staff_id IS NULL OR fleet_can_see_all()) THEN
      RAISE EXCEPTION 'This trip is with another driver';
    END IF;
    p_vehicle := COALESCE(p_vehicle, j.vehicle_id);
    v_purpose := COALESCE(v_purpose, j.trip_purpose, CASE j.job_type WHEN 'purchase_pickup' THEN 'purchase' WHEN 'document_courier' THEN 'office'
                                                         WHEN 'people_move' THEN 'staff' ELSE 'site' END);
    v_project := COALESCE(v_project, j.project_id);
  END IF;

  SELECT * INTO v FROM vehicles WHERE id = p_vehicle AND active;
  IF NOT FOUND THEN RAISE EXCEPTION 'Pick the vehicle you are driving'; END IF;

  SELECT r.id, t.at INTO o FROM transportation_requests r JOIN transport_trip_points t ON t.request_id = r.id AND t.kind = 'start'
   WHERE r.vehicle_id = v.id AND r.job_status = 'in_progress'
     AND NOT EXISTS (SELECT 1 FROM transport_trip_points e WHERE e.request_id = r.id AND e.kind = 'end')
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION '% is already on a trip since % — end that one first', v.name, to_char(o.at AT TIME ZONE 'Africa/Addis_Ababa', 'HH24:MI');
  END IF;

  IF v_purpose IS NULL OR v_purpose NOT IN ('site', 'purchase', 'office', 'staff', 'fuel', 'garage') THEN
    RAISE EXCEPTION 'What is the trip for?';
  END IF;

  IF p_odometer IS NOT NULL THEN
    SELECT max(odometer_km) INTO v_last FROM transport_trip_points WHERE vehicle_id = v.id;
    IF v_last IS NOT NULL AND p_odometer < v_last - 1 THEN
      RAISE EXCEPTION 'The odometer reads % but the last trip ended at % km — check the number', p_odometer, v_last;
    END IF;
  END IF;

  -- 573: the battery, for an electric vehicle.
  IF p_charge IS NOT NULL THEN
    IF v.energy_type IS DISTINCT FROM 'electric' THEN RAISE EXCEPTION 'Battery charge is only for electric vehicles'; END IF;
    IF p_charge < 0 OR p_charge > 100 THEN RAISE EXCEPTION 'The battery is between 0 and 100%%'; END IF;
  END IF;

  SELECT * INTO pl FROM fleet_resolve_place(p_lat, p_lng, p_accuracy, p_place, p_place_name);
  -- Starting at a site's own place: that's the site.
  v_project := COALESCE(v_project, CASE WHEN v_purpose = 'site' THEN pl.project_id END);
  IF v_purpose = 'site' AND v_project IS NULL THEN
    RAISE EXCEPTION 'Which site is the trip for?';
  END IF;

  v_type := CASE v_purpose WHEN 'purchase' THEN 'purchase_pickup' WHEN 'office' THEN 'document_courier' WHEN 'staff' THEN 'people_move' ELSE 'material_move' END;

  IF p_job IS NOT NULL THEN
    UPDATE transportation_requests
       SET job_status = 'in_progress', vehicle_id = v.id, assigned_staff_id = COALESCE(assigned_staff_id, v_staff),
           trip_purpose = v_purpose, project_id = COALESCE(project_id, v_project),
           pickup_location_id = COALESCE(pickup_location_id, pl.place_id),
           pickup_location_text = COALESCE(pickup_location_text, pl.place_name),
           notes = CASE WHEN NULLIF(btrim(p_note), '') IS NULL THEN notes ELSE concat_ws(E'\n', notes, btrim(p_note)) END
     WHERE id = p_job RETURNING id INTO v_id;
  ELSE
    INSERT INTO transportation_requests (request_name, requested_date, job_type, transport_mode, vehicle_id, assigned_staff_id,
      requested_by_id, requested_by_staff_id, pickup_location_id, pickup_location_text, project_id, priority, job_status,
      assigned_at, started_at, created_via, trip_purpose, notes)
    VALUES (COALESCE(pl.place_name, 'Trip') || ' →', (now() AT TIME ZONE 'Africa/Addis_Ababa')::date, v_type, 'own_fleet', v.id, v_staff,
      auth.uid(), v_staff, pl.place_id, pl.place_name, v_project, 'normal', 'in_progress',
      now(), now(), 'trip_log', v_purpose, NULLIF(btrim(p_note), ''))
    RETURNING id INTO v_id;
  END IF;

  INSERT INTO transport_trip_points (request_id, kind, latitude, longitude, accuracy_m, place_id, place_distance_m, odometer_km, vehicle_id, driver_staff_id, charge_percent)
  VALUES (v_id, 'start', p_lat, p_lng, p_accuracy, pl.place_id, pl.distance_m, p_odometer, v.id, v_staff, p_charge);

  IF p_charge IS NOT NULL THEN
    INSERT INTO vehicle_energy_log (vehicle_id, logged_by, energy_type, charge_percent, transportation_request_id, note)
    VALUES (v.id, auth.uid(), 'electric', p_charge, v_id, 'Trip start');
  END IF;

  RETURN jsonb_build_object('request_id', v_id, 'place', pl.place_name, 'project_id', v_project, 'vehicle', v.name);
END $function$;

-- ── End ──────────────────────────────────────────────────────────────────
DROP FUNCTION IF EXISTS public.fleet_trip_end(uuid, double precision, double precision, numeric, numeric, text, uuid, text, uuid);
CREATE FUNCTION public.fleet_trip_end(p_job uuid, p_lat double precision, p_lng double precision, p_accuracy numeric, p_odometer numeric, p_note text, p_place uuid DEFAULT NULL::uuid, p_place_name text DEFAULT NULL::text, p_project uuid DEFAULT NULL::uuid, p_charge numeric DEFAULT NULL::numeric)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_staff uuid := current_staff_id();
  j transportation_requests; s transport_trip_points; pl record;
  v_km numeric; v_line numeric; v_from text; v_energy text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF p_lat IS NULL OR p_lng IS NULL THEN RAISE EXCEPTION 'A trip ends with your location. Turn on location for Kuncho and try again.'; END IF;
  SELECT * INTO j FROM transportation_requests WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR j.transport_mode <> 'own_fleet' OR j.job_status NOT IN ('assigned', 'in_progress') THEN
    RAISE EXCEPTION 'This trip isn''t on the road';
  END IF;
  IF NOT (j.assigned_staff_id IS NOT DISTINCT FROM v_staff OR j.assigned_staff_id IS NULL
          OR EXISTS (SELECT 1 FROM vehicles WHERE id = j.vehicle_id AND assigned_driver_id = v_staff) OR fleet_can_see_all()) THEN
    RAISE EXCEPTION 'This trip is with another driver';
  END IF;
  IF EXISTS (SELECT 1 FROM transport_trip_points WHERE request_id = j.id AND kind = 'end') THEN RAISE EXCEPTION 'This trip has already ended'; END IF;

  SELECT * INTO s FROM transport_trip_points WHERE request_id = j.id AND kind = 'start';
  IF p_odometer IS NOT NULL AND s.odometer_km IS NOT NULL AND p_odometer < s.odometer_km THEN
    RAISE EXCEPTION 'The odometer reads % but the trip started at % km — check the number', p_odometer, s.odometer_km;
  END IF;

  -- 573: the battery, for an electric vehicle. It can be higher than at the
  -- start (charged on the way); that trip just doesn't count toward km per charge.
  IF p_charge IS NOT NULL THEN
    SELECT energy_type INTO v_energy FROM vehicles WHERE id = j.vehicle_id;
    IF v_energy IS DISTINCT FROM 'electric' THEN RAISE EXCEPTION 'Battery charge is only for electric vehicles'; END IF;
    IF p_charge < 0 OR p_charge > 100 THEN RAISE EXCEPTION 'The battery is between 0 and 100%%'; END IF;
  END IF;

  SELECT * INTO pl FROM fleet_resolve_place(p_lat, p_lng, p_accuracy, p_place, p_place_name);
  -- 571: a trip sent to an unnamed spot names where it ended.
  IF pl.place_id IS NULL AND COALESCE(j.created_via, '') <> 'trip_log' AND j.dropoff_location_id IS NULL
     AND NULLIF(btrim(COALESCE(j.dropoff_location_text, '')), '') IS NULL THEN
    RAISE EXCEPTION 'This trip was sent without a destination name — say where you are (pick one or type it)';
  END IF;
  v_km := CASE WHEN p_odometer IS NOT NULL AND s.odometer_km IS NOT NULL THEN p_odometer - s.odometer_km END;
  v_line := CASE WHEN s.latitude IS NOT NULL THEN round(att_distance_m(s.latitude, s.longitude, p_lat, p_lng) / 1000.0, 1) END;
  v_from := COALESCE((SELECT location_name FROM locations WHERE id = s.place_id), 'Near ' || s.area_name, j.pickup_location_text, 'Trip');

  PERFORM set_config('kuncho.delivery_proof', 'driver_location', true);
  UPDATE transportation_requests
     SET job_status = 'completed',
         assigned_staff_id = COALESCE(assigned_staff_id, v_staff),
         dropoff_location_id = COALESCE(dropoff_location_id, pl.place_id),
         dropoff_location_text = COALESCE(dropoff_location_text, pl.place_name),
         project_id = COALESCE(project_id, p_project, CASE WHEN trip_purpose = 'site' THEN pl.project_id END),
         request_name = CASE WHEN created_via = 'trip_log' THEN v_from || ' → ' || COALESCE(pl.place_name, 'unnamed place') ELSE request_name END,
         notes = CASE WHEN NULLIF(btrim(p_note), '') IS NULL THEN notes ELSE concat_ws(E'\n', notes, btrim(p_note)) END
   WHERE id = j.id;

  INSERT INTO transport_trip_points (request_id, kind, latitude, longitude, accuracy_m, place_id, place_distance_m, odometer_km, vehicle_id, driver_staff_id, charge_percent)
  VALUES (j.id, 'end', p_lat, p_lng, p_accuracy, pl.place_id, pl.distance_m, p_odometer, j.vehicle_id, COALESCE(v_staff, j.assigned_staff_id), p_charge);

  IF p_charge IS NOT NULL THEN
    INSERT INTO vehicle_energy_log (vehicle_id, logged_by, energy_type, charge_percent, transportation_request_id, note)
    VALUES (j.vehicle_id, auth.uid(), 'electric', p_charge, j.id, 'Trip end');
  END IF;

  RETURN jsonb_build_object('request_id', j.id, 'place', pl.place_name, 'km', v_km, 'line_km', v_line,
    'minutes', CASE WHEN s.at IS NOT NULL THEN round(extract(epoch FROM now() - s.at) / 60) END,
    'charge_used', CASE WHEN p_charge IS NOT NULL AND s.charge_percent IS NOT NULL AND s.charge_percent >= p_charge THEN s.charge_percent - p_charge END);
END $function$;

-- ── The vehicle log: each trip's battery ─────────────────────────────────
DROP FUNCTION IF EXISTS public.fleet_vehicle_log(date, date);
CREATE FUNCTION public.fleet_vehicle_log(p_from date, p_to date)
 RETURNS TABLE(request_id uuid, vehicle_id uuid, vehicle text, driver text, name text, purpose text, job_type text, status text, via text, project_name text, started_at timestamp with time zone, ended_at timestamp with time zone, start_place text, start_lat double precision, start_lng double precision, start_odometer numeric, end_place text, end_lat double precision, end_lng double precision, end_odometer numeric, km numeric, line_km numeric, located boolean,
   energy_type text, start_charge numeric, end_charge numeric)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT r.id, r.vehicle_id, v.name, btrim(st.employee_name), r.request_name, r.trip_purpose, r.job_type, r.job_status,
         CASE WHEN r.created_via = 'trip_log' THEN 'driver' ELSE 'requested' END, btrim(p.project_name),
         COALESCE(s.at, r.started_at), COALESCE(e.at, r.completed_at),
         COALESCE(sl.location_name, r.pickup_location_text, 'Near ' || s.area_name), s.latitude, s.longitude, s.odometer_km,
         COALESCE(el.location_name, r.dropoff_location_text, 'Near ' || e.area_name), e.latitude, e.longitude, e.odometer_km,
         e.odometer_km - s.odometer_km,
         CASE WHEN s.latitude IS NOT NULL AND e.latitude IS NOT NULL THEN round(att_distance_m(s.latitude, s.longitude, e.latitude, e.longitude) / 1000.0, 1) END,
         s.request_id IS NOT NULL,
         v.energy_type, s.charge_percent, e.charge_percent
    FROM transportation_requests r
    JOIN vehicles v ON v.id = r.vehicle_id
    LEFT JOIN staff st ON st.id = r.assigned_staff_id
    LEFT JOIN projects p ON p.id = r.project_id
    LEFT JOIN transport_trip_points s ON s.request_id = r.id AND s.kind = 'start'
    LEFT JOIN transport_trip_points e ON e.request_id = r.id AND e.kind = 'end'
    LEFT JOIN locations sl ON sl.id = s.place_id
    LEFT JOIN locations el ON el.id = e.place_id
   WHERE auth.uid() IS NOT NULL AND r.transport_mode = 'own_fleet' AND r.job_status <> 'cancelled'
     AND (COALESCE(s.at, r.started_at, r.completed_at, r.created_at) AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN p_from AND p_to
     AND (fleet_can_see_all() OR v.assigned_driver_id = current_staff_id() OR r.assigned_staff_id = current_staff_id())
   ORDER BY v.name, COALESCE(s.at, r.started_at, r.completed_at, r.created_at);
$function$;

-- ── Per vehicle: battery used against battery on trips ───────────────────
DROP FUNCTION IF EXISTS public.fleet_reconcile(date, date);
CREATE FUNCTION public.fleet_reconcile(p_from date, p_to date)
 RETURNS TABLE(vehicle_id uuid, vehicle text, driver text, status text, odo_first numeric, odo_last numeric, odo_km numeric, trips integer, trips_located integer, trips_by_driver integer, open_trips integer, recorded_km numeric, unrecorded_km numeric, fuel_litres numeric, fuel_etb numeric, last_seen_at timestamp with time zone, last_seen_place text,
   energy_type text, charge_readings integer, battery_used_pct numeric, battery_trips_pct numeric, unrecorded_battery_pct numeric, km_per_charge numeric, last_charge numeric, last_charge_at timestamp with time zone)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH odo AS (
    SELECT t.vehicle_id AS vid, t.at, t.odometer_km AS km FROM transport_trip_points t
     WHERE t.odometer_km >= 100 AND (t.at AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN p_from AND p_to
    UNION ALL
    SELECT e.vehicle_id, e.date::timestamptz, e.odometer_km FROM expenses e
     WHERE e.vehicle_id IS NOT NULL AND e.odometer_km >= 100 AND e.date BETWEEN p_from AND p_to AND NOT COALESCE(e.is_archived, false)
  ), lg AS (SELECT * FROM fleet_vehicle_log(p_from, p_to)),
  -- Every battery reading up to the end of the period, with the one before it
  -- (so the first reading in the period is set against the last one before).
  eg AS (
    SELECT l.vehicle_id AS vid, l.reading_at, l.charge_percent AS pct,
           lag(l.charge_percent) OVER (PARTITION BY l.vehicle_id ORDER BY l.reading_at, l.created_at) AS prev
      FROM vehicle_energy_log l
     WHERE l.energy_type = 'electric' AND l.charge_percent IS NOT NULL
       AND (l.reading_at AT TIME ZONE 'Africa/Addis_Ababa')::date <= p_to
  ), egp AS (SELECT * FROM eg WHERE (reading_at AT TIME ZONE 'Africa/Addis_Ababa')::date >= p_from),
  bat AS (
    SELECT egp.vid, count(*)::int AS readings,
           CASE WHEN count(egp.prev) > 0 THEN sum(GREATEST(egp.prev - egp.pct, 0)) END AS used
      FROM egp GROUP BY egp.vid
  ), trip_bat AS (
    SELECT lg.vehicle_id AS vid,
           sum(GREATEST(lg.start_charge - lg.end_charge, 0)) AS on_trips,
           sum(CASE WHEN lg.start_charge > lg.end_charge THEN COALESCE(lg.km, lg.line_km * 1.3) END) AS km_measured,
           sum(CASE WHEN lg.start_charge > lg.end_charge AND COALESCE(lg.km, lg.line_km * 1.3) IS NOT NULL THEN lg.start_charge - lg.end_charge END) AS pct_measured
      FROM lg WHERE lg.start_charge IS NOT NULL AND lg.end_charge IS NOT NULL GROUP BY lg.vehicle_id
  )
  SELECT v.id, v.name, btrim(st.employee_name), v.status,
         (SELECT min(km) FROM odo WHERE vid = v.id), (SELECT max(km) FROM odo WHERE vid = v.id),
         CASE WHEN (SELECT count(*) FROM odo WHERE vid = v.id) >= 2 THEN (SELECT max(km) - min(km) FROM odo WHERE vid = v.id) END,
         (SELECT count(*)::int FROM lg WHERE lg.vehicle_id = v.id),
         (SELECT count(*)::int FROM lg WHERE lg.vehicle_id = v.id AND lg.located),
         (SELECT count(*)::int FROM lg WHERE lg.vehicle_id = v.id AND lg.via = 'driver'),
         (SELECT count(*)::int FROM lg WHERE lg.vehicle_id = v.id AND lg.status = 'in_progress'),
         round((SELECT COALESCE(sum(COALESCE(lg.km, lg.line_km * 1.3)), 0) FROM lg WHERE lg.vehicle_id = v.id), 1),
         CASE WHEN (SELECT count(*) FROM odo WHERE vid = v.id) >= 2 THEN
           round(GREATEST((SELECT max(km) - min(km) FROM odo WHERE vid = v.id)
                 - (SELECT COALESCE(sum(COALESCE(lg.km, lg.line_km * 1.3)), 0) FROM lg WHERE lg.vehicle_id = v.id), 0), 1) END,
         (SELECT sum(e.fuel_liters) FROM expenses e WHERE e.vehicle_id = v.id AND e.date BETWEEN p_from AND p_to AND NOT COALESCE(e.is_archived, false)),
         (SELECT round(sum(e.amount_etb)) FROM expenses e WHERE e.vehicle_id = v.id AND e.fuel_liters IS NOT NULL AND e.date BETWEEN p_from AND p_to AND NOT COALESCE(e.is_archived, false)),
         lp.at, lp.place,
         v.energy_type,
         COALESCE(b.readings, 0),
         round(b.used, 0),
         round(COALESCE(tb.on_trips, 0), 0),
         CASE WHEN b.used IS NOT NULL THEN round(GREATEST(b.used - COALESCE(tb.on_trips, 0), 0), 0) END,
         -- only once at least 10% of battery has been measured on trips, so one short hop doesn't set it
         CASE WHEN tb.pct_measured >= 10 THEN round(tb.km_measured / tb.pct_measured * 100, 0) END,
         lc.pct, lc.reading_at
    FROM vehicles v
    LEFT JOIN staff st ON st.id = v.assigned_driver_id
    LEFT JOIN bat b ON b.vid = v.id
    LEFT JOIN trip_bat tb ON tb.vid = v.id
    LEFT JOIN LATERAL (SELECT eg.pct, eg.reading_at FROM eg WHERE eg.vid = v.id ORDER BY eg.reading_at DESC LIMIT 1) lc ON v.energy_type = 'electric'
    LEFT JOIN LATERAL (SELECT t.at, COALESCE(l.location_name, round(t.latitude::numeric, 4) || ', ' || round(t.longitude::numeric, 4)) AS place
                         FROM transport_trip_points t LEFT JOIN locations l ON l.id = t.place_id
                        WHERE t.vehicle_id = v.id ORDER BY t.at DESC LIMIT 1) lp ON true
   WHERE auth.uid() IS NOT NULL AND v.active AND (fleet_can_see_all() OR v.assigned_driver_id = current_staff_id())
   ORDER BY v.name;
$function$;

REVOKE ALL ON FUNCTION public.fleet_trip_start(uuid, double precision, double precision, numeric, text, uuid, numeric, text, uuid, text, uuid, numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_trip_end(uuid, double precision, double precision, numeric, numeric, text, uuid, text, uuid, numeric) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_vehicle_log(date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.fleet_reconcile(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fleet_trip_start(uuid, double precision, double precision, numeric, text, uuid, numeric, text, uuid, text, uuid, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_trip_end(uuid, double precision, double precision, numeric, numeric, text, uuid, text, uuid, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_vehicle_log(date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_reconcile(date, date) TO authenticated;
