-- 576: "Where am I" — every staff member can pin the place they're standing
-- at (a site, a vendor's shop, a bank branch…) from their phone, so the
-- company's map fills up from the people who are out there every day.
--
-- * where_am_i(lat, lng, accuracy): saved places around you, nearest first.
-- * pin_place(...): "I'm here" on one of them (fills in its location if it
--   had none), or saves a new place. A vendor's shop also gives the vendor
--   its place when it had none. A same-named place within 200 m is treated
--   as the same place, not a duplicate.
-- * place_pins: who pinned what, for the "places you've added" count and
--   the month's board.

-- Bank branches are a kind of place of their own.
ALTER TABLE locations DROP CONSTRAINT IF EXISTS locations_kind_check;
ALTER TABLE locations ADD CONSTRAINT locations_kind_check
  CHECK (kind = ANY (ARRAY['site','vendor_shop','market','office','workshop','warehouse','client','other','stand','bank']));

CREATE TABLE IF NOT EXISTS place_pins (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by  uuid NOT NULL DEFAULT auth.uid(),
  staff_id    uuid REFERENCES staff(id) ON DELETE SET NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  lat         double precision NOT NULL,
  lng         double precision NOT NULL,
  accuracy_m  numeric,
  location_id uuid REFERENCES locations(id) ON DELETE SET NULL,
  -- added: a new place · located: an existing place got its first location
  -- confirmed: someone was at an already-located place
  action      text NOT NULL CHECK (action IN ('added','located','confirmed')),
  vendor_id   uuid REFERENCES vendors(id) ON DELETE SET NULL,
  note        text
);
CREATE INDEX IF NOT EXISTS place_pins_at_idx ON place_pins (at DESC);
CREATE INDEX IF NOT EXISTS place_pins_by_idx ON place_pins (created_by, at DESC);
ALTER TABLE place_pins ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS place_pins_read ON place_pins;
CREATE POLICY place_pins_read ON place_pins FOR SELECT USING ((SELECT auth.uid()) IS NOT NULL);
-- Written only through pin_place.

CREATE OR REPLACE FUNCTION public.geo_m(lat1 double precision, lng1 double precision, lat2 double precision, lng2 double precision)
RETURNS double precision LANGUAGE sql IMMUTABLE AS $f$
  SELECT 6371000 * 2 * asin(sqrt(power(sin(radians(lat2 - lat1) / 2), 2)
       + cos(radians(lat1)) * cos(radians(lat2)) * power(sin(radians(lng2 - lng1) / 2), 2)));
$f$;

CREATE OR REPLACE FUNCTION public.where_am_i(p_lat double precision, p_lng double precision, p_accuracy numeric DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH r AS (SELECT GREATEST(150, LEAST(600, COALESCE(p_accuracy, 0) * 1.5))::double precision AS m),
  near AS (
    SELECT l.id, l.location_name, l.kind, l.area, l.vendor_id, v.vendor_name, l.project_id, pr.project_name, l.latitude, l.longitude,
           round(geo_m(p_lat, p_lng, l.latitude, l.longitude))::int AS dist,
           (SELECT count(*) FROM place_pins pp WHERE pp.location_id = l.id) AS pins
      FROM locations l
      LEFT JOIN vendors v ON v.id = l.vendor_id
      LEFT JOIN projects pr ON pr.id = l.project_id, r
     WHERE l.is_active AND l.latitude IS NOT NULL
       AND l.latitude BETWEEN p_lat - 0.006 AND p_lat + 0.006
       AND l.longitude BETWEEN p_lng - 0.006 AND p_lng + 0.006
       AND geo_m(p_lat, p_lng, l.latitude, l.longitude) <= r.m
  )
  SELECT jsonb_build_object(
    'radius', (SELECT m FROM r),
    'near', COALESCE((SELECT jsonb_agg(to_jsonb(n) ORDER BY n.dist) FROM (SELECT * FROM near ORDER BY dist LIMIT 8) n), '[]'::jsonb),
    -- Saved places nobody has located yet, to pick from when you're at one.
    'unlocated', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', l.id, 'location_name', l.location_name, 'kind', l.kind, 'area', l.area) ORDER BY l.location_name)
                             FROM locations l WHERE l.is_active AND l.latitude IS NULL), '[]'::jsonb)
  ) WHERE auth.uid() IS NOT NULL;
$f$;

CREATE OR REPLACE FUNCTION public.pin_place(
  p_lat double precision, p_lng double precision, p_accuracy numeric DEFAULT NULL,
  p_location_id uuid DEFAULT NULL, p_name text DEFAULT NULL, p_kind text DEFAULT NULL,
  p_vendor_id uuid DEFAULT NULL, p_project_id uuid DEFAULT NULL, p_address text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  v_uid uuid := auth.uid();
  v_staff uuid := current_staff_id();
  v_who text;
  v_loc locations%ROWTYPE;
  v_action text;
  v_name text := NULLIF(btrim(COALESCE(p_name, '')), '');
  v_vendor_set boolean := false;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'Sign in first'; END IF;
  IF p_lat IS NULL OR p_lng IS NULL OR abs(p_lat) > 90 OR abs(p_lng) > 180 THEN RAISE EXCEPTION 'Your phone gave no location'; END IF;
  IF p_accuracy IS NOT NULL AND p_accuracy > 300 THEN
    RAISE EXCEPTION 'Your phone''s location is too rough (± % m). Turn on precise location or step outside, then try again', round(p_accuracy);
  END IF;
  SELECT COALESCE(btrim(s.employee_name), up.full_name, 'Someone') INTO v_who
    FROM (SELECT 1) x LEFT JOIN staff s ON s.id = v_staff LEFT JOIN user_profiles up ON up.id = v_uid;

  IF p_location_id IS NOT NULL THEN
    SELECT * INTO v_loc FROM locations WHERE id = p_location_id AND is_active;
    IF NOT FOUND THEN RAISE EXCEPTION 'That place is no longer on the list'; END IF;
  ELSE
    IF v_name IS NULL OR length(v_name) < 2 THEN RAISE EXCEPTION 'Give the place a name'; END IF;
    IF p_kind IS NULL OR p_kind NOT IN ('site','vendor_shop','market','office','workshop','warehouse','client','other','stand','bank') THEN
      RAISE EXCEPTION 'Say what kind of place it is';
    END IF;
    -- The same name close by is the same place.
    SELECT * INTO v_loc FROM locations l
     WHERE l.is_active AND (lower(l.location_name) = lower(v_name) OR lower(v_name) = ANY (SELECT lower(a) FROM unnest(l.aliases) a))
       AND (l.latitude IS NULL OR geo_m(p_lat, p_lng, l.latitude, l.longitude) <= 200)
     ORDER BY l.latitude IS NULL, geo_m(p_lat, p_lng, COALESCE(l.latitude, p_lat), COALESCE(l.longitude, p_lng))
     LIMIT 1;
  END IF;

  IF v_loc.id IS NULL THEN
    INSERT INTO locations (location_name, kind, latitude, longitude, address, vendor_id, project_id, notes, aliases, is_active)
    VALUES (v_name, p_kind, p_lat, p_lng, NULLIF(btrim(COALESCE(p_address, '')), ''),
            CASE WHEN p_kind = 'vendor_shop' THEN p_vendor_id END,
            CASE WHEN p_kind IN ('site','client') THEN p_project_id END,
            concat_ws(E'\n', 'Pinned by ' || v_who || ' on ' || to_char(now() AT TIME ZONE 'Africa/Addis_Ababa', 'DD Mon YYYY'),
                      NULLIF(btrim(COALESCE(p_note, '')), '')),
            '{}', true)
    RETURNING * INTO v_loc;
    v_action := 'added';
  ELSIF v_loc.latitude IS NULL THEN
    UPDATE locations SET latitude = p_lat, longitude = p_lng,
           address = COALESCE(address, NULLIF(btrim(COALESCE(p_address, '')), '')),
           vendor_id = COALESCE(vendor_id, CASE WHEN kind = 'vendor_shop' THEN p_vendor_id END),
           project_id = COALESCE(project_id, CASE WHEN kind IN ('site','client') THEN p_project_id END),
           notes = concat_ws(E'\n', notes, 'Located by ' || v_who || ' on ' || to_char(now() AT TIME ZONE 'Africa/Addis_Ababa', 'DD Mon YYYY'))
     WHERE id = v_loc.id RETURNING * INTO v_loc;
    v_action := 'located';
  ELSE
    UPDATE locations SET vendor_id = COALESCE(vendor_id, CASE WHEN kind = 'vendor_shop' THEN p_vendor_id END),
           project_id = COALESCE(project_id, CASE WHEN kind IN ('site','client') THEN p_project_id END)
     WHERE id = v_loc.id;
    v_action := 'confirmed';
  END IF;

  -- A vendor with no place gets this one.
  IF p_vendor_id IS NOT NULL AND v_loc.kind = 'vendor_shop' THEN
    UPDATE vendors SET location_id = v_loc.id,
           location_source = 'pinned: ' || v_who || ' was there on ' || to_char(now() AT TIME ZONE 'Africa/Addis_Ababa', 'DD Mon YYYY')
     WHERE id = p_vendor_id AND location_id IS NULL;
    v_vendor_set := FOUND;
  END IF;

  INSERT INTO place_pins (created_by, staff_id, lat, lng, accuracy_m, location_id, action, vendor_id, note)
  VALUES (v_uid, v_staff, p_lat, p_lng, p_accuracy, v_loc.id, v_action, p_vendor_id, NULLIF(btrim(COALESCE(p_note, '')), ''));

  RETURN jsonb_build_object('location_id', v_loc.id, 'name', v_loc.location_name, 'action', v_action, 'vendor_set', v_vendor_set);
END $f$;

-- Your count, the month's board, the latest pins, and what's still missing.
CREATE OR REPLACE FUNCTION public.place_pins_summary()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH who AS (
    SELECT pp.*, COALESCE(btrim(s.employee_name), up.full_name, 'Someone') AS name
      FROM place_pins pp LEFT JOIN staff s ON s.id = pp.staff_id LEFT JOIN user_profiles up ON up.id = pp.created_by
  )
  SELECT jsonb_build_object(
    'mine', (SELECT count(*) FROM place_pins WHERE created_by = auth.uid() AND action IN ('added','located')),
    'mine_all', (SELECT count(*) FROM place_pins WHERE created_by = auth.uid()),
    'board', COALESCE((SELECT jsonb_agg(b ORDER BY b.places DESC, b.pins DESC) FROM (
        SELECT name, count(*) FILTER (WHERE action IN ('added','located')) AS places, count(*) AS pins, bool_or(created_by = auth.uid()) AS me
          FROM who WHERE at >= date_trunc('month', now() AT TIME ZONE 'Africa/Addis_Ababa') AT TIME ZONE 'Africa/Addis_Ababa'
         GROUP BY name ORDER BY 2 DESC, 3 DESC LIMIT 10) b), '[]'::jsonb),
    'recent', COALESCE((SELECT jsonb_agg(x ORDER BY x.at DESC) FROM (
        SELECT w.at, w.name AS who, w.action, l.id AS location_id, l.location_name AS place, l.kind
          FROM who w LEFT JOIN locations l ON l.id = w.location_id ORDER BY w.at DESC LIMIT 15) x), '[]'::jsonb),
    'vendors_without', (SELECT count(*) FROM vendors WHERE active AND location_id IS NULL),
    'places_without', (SELECT count(*) FROM locations WHERE is_active AND latitude IS NULL)
  ) WHERE auth.uid() IS NOT NULL;
$f$;

GRANT EXECUTE ON FUNCTION public.where_am_i(double precision, double precision, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.pin_place(double precision, double precision, numeric, uuid, text, text, uuid, uuid, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.place_pins_summary() TO authenticated;
