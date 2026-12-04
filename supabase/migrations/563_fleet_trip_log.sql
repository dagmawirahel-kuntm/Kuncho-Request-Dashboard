-- 563: Our vehicles' trips start and end where they really are.
--
-- What the data showed (Dec 2026): the Toyota's odometer went from 305,308 km
-- on 6 Oct to 312,539 km on 27 Nov — 7,231 km in 52 days — while 20 trips
-- were recorded in 90 days. The IVECO took 500 L of fuel with no trip at all.
-- Most of what our own vehicles do was never asked for in the system, so it
-- went unseen.
--
-- Now a driver starts and ends a trip on their phone:
--   * Start: where they are (the phone's location — required), what the trip
--     is for (a site, a purchase, the office, staff, fuel, the garage), the
--     site when it is for one, and the odometer if they can read it.
--   * End: where they are (required) and the odometer.
-- A trip someone asked for starts and ends the same way. Each point snaps to
-- the nearest saved place within ~300 m; a place with no map position yet
-- learns it from the trip, and a new place can be named on the spot.
--
-- Logistics gets the vehicle log (each trip with its places, times and km) and
-- a reconciliation per vehicle: kilometres on the odometer against kilometres
-- on recorded trips, with the fuel — so driving nobody recorded shows.

ALTER TABLE transportation_requests ADD COLUMN IF NOT EXISTS trip_purpose text
  CHECK (trip_purpose IS NULL OR trip_purpose IN ('site', 'purchase', 'office', 'staff', 'fuel', 'garage'));
COMMENT ON COLUMN transportation_requests.trip_purpose IS 'What an own-vehicle trip was for (563).';

CREATE TABLE IF NOT EXISTS transport_trip_points (
  request_id uuid NOT NULL REFERENCES transportation_requests(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('start', 'end')),
  at timestamptz NOT NULL DEFAULT now(),
  latitude double precision NOT NULL CHECK (latitude BETWEEN -90 AND 90),
  longitude double precision NOT NULL CHECK (longitude BETWEEN -180 AND 180),
  accuracy_m numeric,
  place_id uuid REFERENCES locations(id) ON DELETE SET NULL,
  place_distance_m integer,
  odometer_km numeric CHECK (odometer_km IS NULL OR odometer_km >= 0),
  vehicle_id uuid REFERENCES vehicles(id) ON DELETE SET NULL,
  driver_staff_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  recorded_by uuid DEFAULT auth.uid(),
  PRIMARY KEY (request_id, kind)
);
CREATE INDEX IF NOT EXISTS idx_trip_points_vehicle_at ON transport_trip_points (vehicle_id, at);
ALTER TABLE transport_trip_points ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS trip_points_read ON transport_trip_points;
-- A point is visible to whoever can see its trip; written only by the functions below.
CREATE POLICY trip_points_read ON transport_trip_points FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM transportation_requests r WHERE r.id = request_id));
GRANT SELECT ON transport_trip_points TO authenticated;

-- The saved place nearest a point, however far.
CREATE OR REPLACE FUNCTION public.fleet_place_at(p_lat double precision, p_lng double precision)
 RETURNS TABLE(place_id uuid, place_name text, project_id uuid, distance_m integer)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT l.id, l.location_name, l.project_id, att_distance_m(p_lat, p_lng, l.latitude, l.longitude)
    FROM locations l
   WHERE auth.uid() IS NOT NULL AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL AND COALESCE(l.is_active, true)
   ORDER BY att_distance_m(p_lat, p_lng, l.latitude, l.longitude)
   LIMIT 1;
$function$;

-- Where a point is: a saved place close enough, the place the driver picked
-- (which learns its map position if it had none), or a new place they named.
CREATE OR REPLACE FUNCTION public.fleet_resolve_place(p_lat double precision, p_lng double precision, p_accuracy numeric,
  p_place uuid, p_place_name text, OUT place_id uuid, OUT place_name text, OUT project_id uuid, OUT distance_m integer)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE n record; l locations;
BEGIN
  SELECT * INTO n FROM fleet_place_at(p_lat, p_lng);
  IF n.place_id IS NOT NULL AND n.distance_m <= GREATEST(300, LEAST(COALESCE(p_accuracy, 0), 800)) THEN
    place_id := n.place_id; place_name := n.place_name; project_id := n.project_id; distance_m := n.distance_m; RETURN;
  END IF;
  IF p_place IS NOT NULL THEN
    SELECT * INTO l FROM locations WHERE id = p_place;
    IF FOUND THEN
      IF l.latitude IS NULL OR l.longitude IS NULL THEN
        UPDATE locations SET latitude = p_lat, longitude = p_lng WHERE id = l.id;
        distance_m := 0;
      ELSE
        distance_m := att_distance_m(p_lat, p_lng, l.latitude, l.longitude);
      END IF;
      place_id := l.id; place_name := l.location_name; project_id := l.project_id; RETURN;
    END IF;
  END IF;
  IF NULLIF(btrim(p_place_name), '') IS NOT NULL THEN
    INSERT INTO locations (location_name, location_type, kind, latitude, longitude, notes, is_active)
    VALUES (btrim(p_place_name), 'Other', 'other', p_lat, p_lng, 'Named by a driver on a trip (563)', true)
    RETURNING id, location_name INTO place_id, place_name;
    distance_m := 0;
  END IF;
END $function$;
REVOKE EXECUTE ON FUNCTION public.fleet_resolve_place(double precision, double precision, numeric, uuid, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.fleet_can_see_all()
 RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT COALESCE(transport_full_view() OR get_user_role()::text IN ('admin', 'executive', 'operations_manager') OR is_ops_manager(), false)
$function$;

-- ── Start a trip ─────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fleet_trip_start(p_vehicle uuid, p_lat double precision, p_lng double precision, p_accuracy numeric,
  p_purpose text, p_project uuid, p_odometer numeric, p_note text, p_place uuid DEFAULT NULL, p_place_name text DEFAULT NULL,
  p_job uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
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

  INSERT INTO transport_trip_points (request_id, kind, latitude, longitude, accuracy_m, place_id, place_distance_m, odometer_km, vehicle_id, driver_staff_id)
  VALUES (v_id, 'start', p_lat, p_lng, p_accuracy, pl.place_id, pl.distance_m, p_odometer, v.id, v_staff);

  RETURN jsonb_build_object('request_id', v_id, 'place', pl.place_name, 'project_id', v_project, 'vehicle', v.name);
END $function$;

-- ── End a trip ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fleet_trip_end(p_job uuid, p_lat double precision, p_lng double precision, p_accuracy numeric,
  p_odometer numeric, p_note text, p_place uuid DEFAULT NULL, p_place_name text DEFAULT NULL, p_project uuid DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_staff uuid := current_staff_id();
  j transportation_requests; s transport_trip_points; pl record;
  v_km numeric; v_line numeric; v_from text;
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

  SELECT * INTO pl FROM fleet_resolve_place(p_lat, p_lng, p_accuracy, p_place, p_place_name);
  v_km := CASE WHEN p_odometer IS NOT NULL AND s.odometer_km IS NOT NULL THEN p_odometer - s.odometer_km END;
  v_line := CASE WHEN s.latitude IS NOT NULL THEN round(att_distance_m(s.latitude, s.longitude, p_lat, p_lng) / 1000.0, 1) END;
  v_from := COALESCE((SELECT location_name FROM locations WHERE id = s.place_id), j.pickup_location_text, 'Trip');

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

  INSERT INTO transport_trip_points (request_id, kind, latitude, longitude, accuracy_m, place_id, place_distance_m, odometer_km, vehicle_id, driver_staff_id)
  VALUES (j.id, 'end', p_lat, p_lng, p_accuracy, pl.place_id, pl.distance_m, p_odometer, j.vehicle_id, COALESCE(v_staff, j.assigned_staff_id));

  RETURN jsonb_build_object('request_id', j.id, 'place', pl.place_name, 'km', v_km, 'line_km', v_line,
    'minutes', CASE WHEN s.at IS NOT NULL THEN round(extract(epoch FROM now() - s.at) / 60) END);
END $function$;

-- Started by mistake: the driver can take it back within 30 minutes.
CREATE OR REPLACE FUNCTION public.fleet_trip_discard(p_job uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE j transportation_requests;
BEGIN
  SELECT * INTO j FROM transportation_requests WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR j.created_via <> 'trip_log' OR j.job_status <> 'in_progress' THEN RAISE EXCEPTION 'Only a trip you started yourself can be taken back'; END IF;
  IF NOT (j.assigned_staff_id IS NOT DISTINCT FROM current_staff_id() OR fleet_can_see_all()) THEN RAISE EXCEPTION 'This trip is with another driver'; END IF;
  IF j.started_at < now() - interval '30 minutes' AND NOT fleet_can_see_all() THEN
    RAISE EXCEPTION 'It started more than 30 minutes ago — end it instead, or ask logistics';
  END IF;
  UPDATE transportation_requests SET job_status = 'cancelled', notes = concat_ws(E'\n', notes, 'Started by mistake — taken back') WHERE id = j.id;
END $function$;

-- ── The vehicle log ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.fleet_vehicle_log(p_from date, p_to date)
 RETURNS TABLE(request_id uuid, vehicle_id uuid, vehicle text, driver text, name text, purpose text, job_type text, status text,
   via text, project_name text, started_at timestamptz, ended_at timestamptz,
   start_place text, start_lat double precision, start_lng double precision, start_odometer numeric,
   end_place text, end_lat double precision, end_lng double precision, end_odometer numeric,
   km numeric, line_km numeric, located boolean)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT r.id, r.vehicle_id, v.name, btrim(st.employee_name), r.request_name, r.trip_purpose, r.job_type, r.job_status,
         CASE WHEN r.created_via = 'trip_log' THEN 'driver' ELSE 'requested' END, btrim(p.project_name),
         COALESCE(s.at, r.started_at), COALESCE(e.at, r.completed_at),
         COALESCE(sl.location_name, r.pickup_location_text), s.latitude, s.longitude, s.odometer_km,
         COALESCE(el.location_name, r.dropoff_location_text), e.latitude, e.longitude, e.odometer_km,
         e.odometer_km - s.odometer_km,
         CASE WHEN s.latitude IS NOT NULL AND e.latitude IS NOT NULL THEN round(att_distance_m(s.latitude, s.longitude, e.latitude, e.longitude) / 1000.0, 1) END,
         s.request_id IS NOT NULL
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

-- ── Odometer and fuel against recorded trips ─────────────────────────────
-- Odometer readings come from trip points and fuel bills; readings under
-- 100 km are taken as typing mistakes. Kilometres on a trip without both
-- odometer readings count the straight line × 1.3.
CREATE OR REPLACE FUNCTION public.fleet_reconcile(p_from date, p_to date)
 RETURNS TABLE(vehicle_id uuid, vehicle text, driver text, status text, odo_first numeric, odo_last numeric, odo_km numeric,
   trips integer, trips_located integer, trips_by_driver integer, open_trips integer, recorded_km numeric, unrecorded_km numeric,
   fuel_litres numeric, fuel_etb numeric, last_seen_at timestamptz, last_seen_place text)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  WITH odo AS (
    SELECT t.vehicle_id AS vid, t.at, t.odometer_km AS km FROM transport_trip_points t
     WHERE t.odometer_km >= 100 AND (t.at AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN p_from AND p_to
    UNION ALL
    SELECT e.vehicle_id, e.date::timestamptz, e.odometer_km FROM expenses e
     WHERE e.vehicle_id IS NOT NULL AND e.odometer_km >= 100 AND e.date BETWEEN p_from AND p_to AND NOT COALESCE(e.is_archived, false)
  ), lg AS (SELECT * FROM fleet_vehicle_log(p_from, p_to))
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
         lp.at, lp.place
    FROM vehicles v
    LEFT JOIN staff st ON st.id = v.assigned_driver_id
    LEFT JOIN LATERAL (SELECT t.at, COALESCE(l.location_name, round(t.latitude::numeric, 4) || ', ' || round(t.longitude::numeric, 4)) AS place
                         FROM transport_trip_points t LEFT JOIN locations l ON l.id = t.place_id
                        WHERE t.vehicle_id = v.id ORDER BY t.at DESC LIMIT 1) lp ON true
   WHERE auth.uid() IS NOT NULL AND v.active AND (fleet_can_see_all() OR v.assigned_driver_id = current_staff_id())
   ORDER BY v.name;
$function$;

GRANT EXECUTE ON FUNCTION public.fleet_place_at(double precision, double precision) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_can_see_all() TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_trip_start(uuid, double precision, double precision, numeric, text, uuid, numeric, text, uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_trip_end(uuid, double precision, double precision, numeric, numeric, text, uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_trip_discard(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_vehicle_log(date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.fleet_reconcile(date, date) TO authenticated;
