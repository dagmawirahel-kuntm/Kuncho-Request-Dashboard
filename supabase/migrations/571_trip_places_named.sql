-- 571: Our own vehicles' trips get named places, not map numbers.
--
-- A trip that starts or ends where no saved place is (within 300 m) used to
-- keep only the phone's coordinates, unless the driver typed a name. Now:
--  1. The job names it first: a trip for a vendor or a project offers that
--     vendor or site as the place (one tap), and the vendor or site keeps
--     the spot for next time.
--  2. Where nothing names it, the trip point keeps the area's name, looked
--     up by the phone from OpenStreetMap ("Near Merkato, Addis Ketema"), so
--     no one reads coordinates.
--  3. The driver names a new place once, by picking from short choices;
--     only a trip logistics sent to an unnamed spot has to be named.
--  4. A typed name that a nearby saved place already has (or has as another
--     name) joins that place instead of making a second one.
SET search_path TO public;

ALTER TABLE transport_trip_points ADD COLUMN IF NOT EXISTS area_name text;
COMMENT ON COLUMN transport_trip_points.area_name IS
  'The area this point is in, from OpenStreetMap, when no saved place names it (571).';

-- The same name however it was typed ("  Bole   Garage" = "bole garage").
CREATE OR REPLACE FUNCTION public.place_name_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT NULLIF(lower(regexp_replace(btrim(COALESCE(p, '')), '\s+', ' ', 'g')), '')
$f$;

-- ---------------------------------------------------------------------------
-- What this spot could be, for the driver to pick from: the job's vendor,
-- site and planned places first (fits = it has no map position yet, or the
-- driver is within 800 m of it), then saved places within 2 km.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fleet_place_choices(p_job uuid, p_lat double precision, p_lng double precision)
RETURNS TABLE(kind text, ref_id uuid, location_id uuid, label text, detail text, distance_m integer, fits boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH j AS (
    SELECT r.id, COALESCE(r.vendor_id, b.vendor_id) AS vendor_id, r.project_id, r.pickup_location_id, r.dropoff_location_id
      FROM transportation_requests r LEFT JOIN sourcing_bundles b ON b.id = r.sourcing_bundle_id
     WHERE r.id = p_job
  ), job_places AS (
    SELECT 'job_vendor'::text AS kind, v.id AS ref_id, l.id AS location_id, btrim(v.vendor_name) AS label,
           'The vendor on this job'::text AS detail, l.latitude, l.longitude, 1 AS ord
      FROM j JOIN vendors v ON v.id = j.vendor_id LEFT JOIN locations l ON l.id = v.location_id
    UNION ALL
    SELECT 'job_site', p.id, l.id, btrim(p.project_name) || CASE WHEN l.id IS NULL THEN ' site' ELSE '' END,
           'The project on this job', l.latitude, l.longitude, 2
      FROM j JOIN projects p ON p.id = j.project_id LEFT JOIN locations l ON l.id = p.location_id
    UNION ALL
    SELECT 'job_place', l.id, l.id, btrim(l.location_name),
           CASE WHEN l.id = j.dropoff_location_id THEN 'Where this trip was going' ELSE 'Where this trip started' END,
           l.latitude, l.longitude, 3
      FROM j JOIN locations l ON l.id IN (j.dropoff_location_id, j.pickup_location_id)
  ), job_rows AS (
    SELECT DISTINCT ON (COALESCE(location_id, ref_id)) kind, ref_id, location_id, label, detail,
           CASE WHEN latitude IS NOT NULL AND longitude IS NOT NULL THEN att_distance_m(p_lat, p_lng, latitude, longitude) END AS distance_m, ord
      FROM job_places ORDER BY COALESCE(location_id, ref_id), ord
  ), near AS (
    SELECT 'nearby'::text AS kind, l.id AS ref_id, l.id AS location_id, btrim(l.location_name) AS label,
           NULLIF(btrim(COALESCE(l.area, '')), '') AS detail, att_distance_m(p_lat, p_lng, l.latitude, l.longitude) AS distance_m
      FROM locations l
     WHERE COALESCE(l.is_active, true) AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL
       AND att_distance_m(p_lat, p_lng, l.latitude, l.longitude) <= 2000
       AND l.id NOT IN (SELECT location_id FROM job_rows WHERE location_id IS NOT NULL)
     ORDER BY 6 LIMIT 4
  )
  SELECT z.kind, z.ref_id, z.location_id, z.label, z.detail, z.distance_m, z.fits FROM (
    SELECT kind, ref_id, location_id, label, detail, distance_m, (distance_m IS NULL OR distance_m <= 800) AS fits, ord
      FROM job_rows
    UNION ALL
    SELECT kind, ref_id, location_id, label, detail, distance_m, distance_m <= 800, 9
      FROM near
  ) z
   WHERE auth.uid() IS NOT NULL
   ORDER BY z.ord, z.distance_m NULLS FIRST;
$f$;
REVOKE ALL ON FUNCTION public.fleet_place_choices(uuid, double precision, double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fleet_place_choices(uuid, double precision, double precision) TO authenticated;

-- ---------------------------------------------------------------------------
-- The saved place for a vendor or a project site, made when it has none yet
-- (no map position: the trip that picks it gives it the driver's). The
-- vendor or project keeps it, so the next trip there is named at once.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fleet_place_for(p_kind text, p_id uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_loc uuid; v_name text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF p_kind = 'job_vendor' THEN
    SELECT location_id, btrim(vendor_name) INTO v_loc, v_name FROM vendors WHERE id = p_id FOR UPDATE;
    IF v_name IS NULL THEN RAISE EXCEPTION 'Vendor not found'; END IF;
    IF v_loc IS NULL THEN
      INSERT INTO locations (location_name, location_type, kind, vendor_id, notes, is_active)
      VALUES (v_name, 'Vendor shop', 'vendor_shop', p_id, 'Placed by a driver on a trip (571)', true)
      RETURNING id INTO v_loc;
      UPDATE vendors SET location_id = v_loc, location_source = 'Pinned by a driver on a trip' WHERE id = p_id;
    END IF;
  ELSIF p_kind = 'job_site' THEN
    SELECT location_id, btrim(project_name) INTO v_loc, v_name FROM projects WHERE id = p_id FOR UPDATE;
    IF v_name IS NULL THEN RAISE EXCEPTION 'Project not found'; END IF;
    IF v_loc IS NULL THEN
      INSERT INTO locations (location_name, location_type, kind, project_id, notes, is_active)
      VALUES (v_name || ' site', 'Site', 'site', p_id, 'Placed by a driver on a trip (571)', true)
      RETURNING id INTO v_loc;
      UPDATE projects SET location_id = v_loc, location_source = 'Pinned by a driver on a trip' WHERE id = p_id;
    END IF;
  ELSE
    RAISE EXCEPTION 'Unknown kind of place';
  END IF;
  RETURN v_loc;
END $f$;
REVOKE ALL ON FUNCTION public.fleet_place_for(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fleet_place_for(text, uuid) TO authenticated;

-- ---------------------------------------------------------------------------
-- The place the driver picked comes first, so a vendor's shop inside a
-- market is saved as the vendor, not the market. A typed name joins a
-- saved place within 2 km that already has that name (or has it as
-- another name), rather than making a second one.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fleet_resolve_place(p_lat double precision, p_lng double precision, p_accuracy numeric, p_place uuid, p_place_name text, OUT place_id uuid, OUT place_name text, OUT project_id uuid, OUT distance_m integer)
RETURNS record LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $function$
DECLARE n record; l locations; v_key text := place_name_key(p_place_name);
BEGIN
  -- 571: the place the driver picked wins (a vendor inside a market, say);
  -- otherwise the nearest saved place within reach.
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
  SELECT * INTO n FROM fleet_place_at(p_lat, p_lng);
  IF n.place_id IS NOT NULL AND n.distance_m <= GREATEST(300, LEAST(COALESCE(p_accuracy, 0), 800)) THEN
    place_id := n.place_id; place_name := n.place_name; project_id := n.project_id; distance_m := n.distance_m; RETURN;
  END IF;
  IF v_key IS NOT NULL THEN
    -- 571: the same name nearby is the same place.
    SELECT * INTO l FROM locations x
     WHERE COALESCE(x.is_active, true)
       AND (place_name_key(x.location_name) = v_key
            OR EXISTS (SELECT 1 FROM unnest(COALESCE(x.aliases, '{}'::text[])) a WHERE place_name_key(a) = v_key))
       AND (x.latitude IS NULL OR att_distance_m(p_lat, p_lng, x.latitude, x.longitude) <= 2000)
     ORDER BY x.latitude IS NULL, CASE WHEN x.latitude IS NOT NULL THEN att_distance_m(p_lat, p_lng, x.latitude, x.longitude) END
     LIMIT 1;
    IF FOUND THEN
      IF l.latitude IS NULL OR l.longitude IS NULL THEN
        UPDATE locations SET latitude = p_lat, longitude = p_lng WHERE id = l.id;
        distance_m := 0;
      ELSE
        distance_m := att_distance_m(p_lat, p_lng, l.latitude, l.longitude);
      END IF;
      place_id := l.id; place_name := l.location_name; project_id := l.project_id; RETURN;
    END IF;
    INSERT INTO locations (location_name, location_type, kind, latitude, longitude, notes, is_active)
    VALUES (btrim(regexp_replace(p_place_name, '\s+', ' ', 'g')), 'Other', 'other', p_lat, p_lng, 'Named by a driver on a trip (563)', true)
    RETURNING id, location_name INTO place_id, place_name;
    distance_m := 0;
  END IF;
END $function$;

-- ---------------------------------------------------------------------------
-- The area's name, kept on a trip point no saved place names. The phone
-- looks it up after the trip starts or ends; it never replaces a place.
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fleet_trip_set_area(p_job uuid, p_kind text, p_area text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE j transportation_requests; v_area text := NULLIF(left(btrim(regexp_replace(COALESCE(p_area, ''), '\s+', ' ', 'g')), 120), '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF v_area IS NULL OR p_kind NOT IN ('start', 'end') THEN RETURN; END IF;
  SELECT * INTO j FROM transportation_requests WHERE id = p_job;
  IF NOT FOUND THEN RETURN; END IF;
  IF NOT (j.assigned_staff_id IS NOT DISTINCT FROM current_staff_id()
          OR EXISTS (SELECT 1 FROM vehicles WHERE id = j.vehicle_id AND assigned_driver_id = current_staff_id())
          OR fleet_can_see_all()) THEN
    RETURN;
  END IF;
  UPDATE transport_trip_points SET area_name = v_area
   WHERE request_id = p_job AND kind = p_kind AND place_id IS NULL AND area_name IS NULL;
  IF FOUND AND j.created_via = 'trip_log' AND p_kind = 'end' AND j.request_name LIKE '% → unnamed place' THEN
    UPDATE transportation_requests SET request_name = left(request_name, length(request_name) - length('unnamed place')) || 'near ' || v_area
     WHERE id = p_job;
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.fleet_trip_set_area(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fleet_trip_set_area(uuid, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- fleet_trip_end: a trip logistics sent with no destination named has to
-- name where it ended; a trip whose start has only an area is called after
-- that area.
-- ---------------------------------------------------------------------------
DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.fleet_trip_end(uuid,double precision,double precision,numeric,numeric,text,uuid,text,uuid)'::regprocedure);
  IF position('571' IN d) = 0 THEN
    IF position(E'  SELECT * INTO pl FROM fleet_resolve_place(p_lat, p_lng, p_accuracy, p_place, p_place_name);\n' IN d) = 0
       OR position($s$v_from := COALESCE((SELECT location_name FROM locations WHERE id = s.place_id), j.pickup_location_text, 'Trip');$s$ IN d) = 0 THEN
      RAISE EXCEPTION 'fleet_trip_end: not shaped as expected';
    END IF;
    d := replace(d, E'  SELECT * INTO pl FROM fleet_resolve_place(p_lat, p_lng, p_accuracy, p_place, p_place_name);\n',
      E'  SELECT * INTO pl FROM fleet_resolve_place(p_lat, p_lng, p_accuracy, p_place, p_place_name);\n'
      || E'  -- 571: a trip sent to an unnamed spot names where it ended.\n'
      || E'  IF pl.place_id IS NULL AND COALESCE(j.created_via, '''') <> ''trip_log'' AND j.dropoff_location_id IS NULL\n'
      || E'     AND NULLIF(btrim(COALESCE(j.dropoff_location_text, '''')), '''') IS NULL THEN\n'
      || E'    RAISE EXCEPTION ''This trip was sent without a destination name — say where you are (pick one or type it)'';\n'
      || E'  END IF;\n');
    d := replace(d, $s$v_from := COALESCE((SELECT location_name FROM locations WHERE id = s.place_id), j.pickup_location_text, 'Trip');$s$,
      $s$v_from := COALESCE((SELECT location_name FROM locations WHERE id = s.place_id), 'Near ' || s.area_name, j.pickup_location_text, 'Trip');$s$);
    EXECUTE d;
  END IF;

  -- The vehicle log names a point by its area when no place does.
  d := pg_get_functiondef('public.fleet_vehicle_log(date,date)'::regprocedure);
  IF position('area_name' IN d) = 0 THEN
    IF position('COALESCE(sl.location_name, r.pickup_location_text)' IN d) = 0 OR position('COALESCE(el.location_name, r.dropoff_location_text)' IN d) = 0 THEN
      RAISE EXCEPTION 'fleet_vehicle_log: not shaped as expected';
    END IF;
    d := replace(d, 'COALESCE(sl.location_name, r.pickup_location_text)', $s$COALESCE(sl.location_name, r.pickup_location_text, 'Near ' || s.area_name)$s$);
    d := replace(d, 'COALESCE(el.location_name, r.dropoff_location_text)', $s$COALESCE(el.location_name, r.dropoff_location_text, 'Near ' || e.area_name)$s$);
    EXECUTE d;
  END IF;
END $$;
