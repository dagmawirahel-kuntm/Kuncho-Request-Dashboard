-- 566: Where hired drivers wait for work, and whose regulars they are.
--
-- Hired pickups bunch up: in 180 days Merkato alone was 44 of 151, and one
-- Merkato vendor's 31 trips went 27 times to his own three drivers. A truck
-- that already waits near the pickup gets there sooner and doesn't charge
-- for the empty run; a vendor's regular knows the loading. The dispatch
-- ranking (565) saw neither. Now:
--
--   * a driver has a BASE — the stand or market where he waits for work in
--     the day (a saved place), or his own pinned spot. He can set it from
--     his offer link; logistics can set it on the Drivers page.
--   * a driver is a REGULAR for a vendor when his history says so (3+ trips
--     with them, or most of his work on 2+), or logistics says so; logistics
--     can also take a name off.
--   * dispatch_candidates ranks with distance from base to pickup and gives
--     a vendor's regulars a boost — a boost only, so prices stay open.
--   * transport_stand_coverage: pickups vs drivers based near each stand.

-- ── Stands ───────────────────────────────────────────────────────────────
ALTER TABLE locations DROP CONSTRAINT IF EXISTS locations_kind_check;
ALTER TABLE locations ADD CONSTRAINT locations_kind_check CHECK (kind IN (
  'site', 'vendor_shop', 'market', 'office', 'workshop', 'warehouse', 'client', 'other', 'stand'));

-- Places a driver can wait at: truck stands and market areas, with a map point.
CREATE OR REPLACE FUNCTION public.transport_stand_options()
 RETURNS TABLE(id uuid, name text, area text, kind text, lat double precision, lng double precision)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $f$
  SELECT l.id, l.location_name, l.area, l.kind, l.latitude, l.longitude
    FROM locations l
   WHERE l.is_active AND l.kind IN ('stand', 'market') AND l.latitude IS NOT NULL AND l.longitude IS NOT NULL
   ORDER BY (l.kind = 'stand') DESC, l.location_name
$f$;

CREATE OR REPLACE FUNCTION public.transport_nearest_stand(p_lat double precision, p_lng double precision, p_max_m numeric DEFAULT 500)
 RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public'
AS $f$
  SELECT s.id FROM transport_stand_options() s
   WHERE att_distance_m(p_lat, p_lng, s.lat, s.lng) <= p_max_m
   ORDER BY att_distance_m(p_lat, p_lng, s.lat, s.lng)
   LIMIT 1
$f$;

-- ── A driver's base ──────────────────────────────────────────────────────
ALTER TABLE transport_drivers
  ADD COLUMN IF NOT EXISTS base_location_id uuid REFERENCES locations(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS base_lat double precision,
  ADD COLUMN IF NOT EXISTS base_lng double precision,
  ADD COLUMN IF NOT EXISTS base_source text CHECK (base_source IS NULL OR base_source IN ('driver', 'logistics')),
  ADD COLUMN IF NOT EXISTS base_set_at timestamptz;

-- ── Vendor regulars ──────────────────────────────────────────────────────
-- What logistics says, over what the history says.
CREATE TABLE IF NOT EXISTS transport_driver_vendors (
  driver_id uuid NOT NULL REFERENCES transport_drivers(id) ON DELETE CASCADE,
  vendor_id uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  is_regular boolean NOT NULL,
  set_by uuid DEFAULT auth.uid(),
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (driver_id, vendor_id)
);
ALTER TABLE transport_driver_vendors ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS driver_vendors_read ON transport_driver_vendors;
CREATE POLICY driver_vendors_read ON transport_driver_vendors FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM transport_drivers d WHERE d.id = driver_id));
GRANT SELECT ON transport_driver_vendors TO authenticated;

-- the "usually for" already written on 7 drivers
INSERT INTO transport_driver_vendors (driver_id, vendor_id, is_regular, set_by)
SELECT id, usual_vendor_id, true, NULL FROM transport_drivers WHERE usual_vendor_id IS NOT NULL
ON CONFLICT DO NOTHING;

CREATE OR REPLACE VIEW public.v_driver_vendor_regulars WITH (security_invoker = true) AS
WITH hist AS (
  SELECT t.hired_driver_id AS driver_id, COALESCE(t.vendor_id, sb.vendor_id) AS vendor_id,
         count(*)::int AS trips, max(COALESCE(t.requested_date, t.created_at::date)) AS last_trip
    FROM transportation_requests t
    LEFT JOIN sourcing_bundles sb ON sb.id = t.sourcing_bundle_id
   WHERE t.hired_driver_id IS NOT NULL AND t.job_status <> 'cancelled' AND COALESCE(t.vendor_id, sb.vendor_id) IS NOT NULL
   GROUP BY 1, 2),
tot AS (SELECT driver_id, sum(trips) AS total FROM hist GROUP BY 1)
SELECT COALESCE(h.driver_id, m.driver_id) AS driver_id,
       COALESCE(h.vendor_id, m.vendor_id) AS vendor_id,
       vn.vendor_name,
       COALESCE(h.trips, 0) AS trips,
       h.last_trip,
       COALESCE(m.is_regular, h.trips >= 3 OR (h.trips >= 2 AND h.trips::numeric / NULLIF(tot.total, 0) >= 0.6)) AS is_regular,
       CASE WHEN m.is_regular IS NOT NULL THEN 'logistics' ELSE 'history' END AS source
  FROM hist h
  FULL JOIN transport_driver_vendors m ON m.driver_id = h.driver_id AND m.vendor_id = h.vendor_id
  LEFT JOIN tot ON tot.driver_id = COALESCE(h.driver_id, m.driver_id)
  LEFT JOIN vendors vn ON vn.id = COALESCE(h.vendor_id, m.vendor_id);
GRANT SELECT ON public.v_driver_vendor_regulars TO authenticated;

-- The driver list gains the base and the regulars.
DO $m$
DECLARE v text := pg_get_viewdef('public.v_transport_drivers'::regclass, true); v_new text;
  v_opts text := (SELECT array_to_string(reloptions, ', ') FROM pg_class WHERE oid = 'public.v_transport_drivers'::regclass);
BEGIN
  v_new := regexp_replace(v, 'COALESCE\(s\.signed, 0::bigint\) AS signed_collections',
    'COALESCE(s.signed, 0::bigint) AS signed_collections, d.base_location_id, bl.location_name AS base_name, COALESCE(bl.latitude, d.base_lat) AS base_lat, COALESCE(bl.longitude, d.base_lng) AS base_lng, d.base_source, d.base_set_at, COALESCE(( SELECT jsonb_agg(jsonb_build_object(''vendor_id'', r.vendor_id, ''name'', r.vendor_name, ''trips'', r.trips, ''source'', r.source) ORDER BY r.trips DESC) FROM v_driver_vendor_regulars r WHERE r.driver_id = d.id AND r.is_regular), ''[]''::jsonb) AS regulars');
  v_new := regexp_replace(v_new, 'LEFT JOIN vendors v ON v\.id = d\.usual_vendor_id', 'LEFT JOIN vendors v ON v.id = d.usual_vendor_id LEFT JOIN locations bl ON bl.id = d.base_location_id');
  IF v_new = v OR position('bl.location_name' in v_new) = 0 OR position('locations bl' in v_new) = 0 THEN RAISE EXCEPTION 'v_transport_drivers: anchor not found'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.v_transport_drivers' || CASE WHEN v_opts IS NOT NULL THEN ' WITH (' || v_opts || ')' ELSE '' END || ' AS ' || rtrim(v_new, '; ');
END $m$;

-- ── Setting them ─────────────────────────────────────────────────────────
-- The driver, from his offer or trip link (no sign-in): a listed place, or
-- where he is now (snapped to a stand within 500 m, else kept as a pin).
CREATE OR REPLACE FUNCTION public.driver_set_base(p_token uuid, p_location uuid DEFAULT NULL,
  p_lat double precision DEFAULT NULL, p_lng double precision DEFAULT NULL, p_accuracy numeric DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE v_driver uuid; v_loc uuid;
BEGIN
  SELECT o.driver_id INTO v_driver FROM transport_offers o WHERE o.token = p_token;
  IF v_driver IS NULL THEN SELECT t.hired_driver_id INTO v_driver FROM transportation_requests t WHERE t.sheet_token = p_token; END IF;
  IF v_driver IS NULL THEN RAISE EXCEPTION 'This link is not valid'; END IF;
  IF p_location IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM transport_stand_options() s WHERE s.id = p_location) THEN RAISE EXCEPTION 'Pick one of the places listed'; END IF;
    v_loc := p_location;
  ELSIF p_lat IS NOT NULL AND p_lng IS NOT NULL THEN
    IF p_accuracy IS NOT NULL AND p_accuracy > 1000 THEN RAISE EXCEPTION 'The location is too rough — try again outside'; END IF;
    v_loc := transport_nearest_stand(p_lat, p_lng, 500);
  ELSE
    RAISE EXCEPTION 'Pick a place or share your location';
  END IF;
  UPDATE transport_drivers
     SET base_location_id = v_loc,
         base_lat = CASE WHEN v_loc IS NULL THEN p_lat END,
         base_lng = CASE WHEN v_loc IS NULL THEN p_lng END,
         base_source = 'driver', base_set_at = now(),
         home_area = COALESCE((SELECT location_name FROM locations WHERE id = v_loc), home_area)
   WHERE id = v_driver;
  RETURN jsonb_build_object('ok', true, 'name', (SELECT location_name FROM locations WHERE id = v_loc));
END $f$;

-- Logistics: a listed place, or none.
CREATE OR REPLACE FUNCTION public.dispatch_set_driver_base(p_driver uuid, p_location uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
BEGIN
  IF NOT can_manage_drivers() THEN RAISE EXCEPTION 'Only logistics, procurement or management manage drivers'; END IF;
  IF p_location IS NOT NULL AND NOT EXISTS (SELECT 1 FROM transport_stand_options() s WHERE s.id = p_location) THEN
    RAISE EXCEPTION 'Pick a stand or market area';
  END IF;
  UPDATE transport_drivers
     SET base_location_id = p_location, base_lat = NULL, base_lng = NULL,
         base_source = CASE WHEN p_location IS NULL THEN NULL ELSE 'logistics' END,
         base_set_at = CASE WHEN p_location IS NULL THEN NULL ELSE now() END,
         home_area = COALESCE((SELECT location_name FROM locations WHERE id = p_location), home_area)
   WHERE id = p_driver;
END $f$;

-- Logistics: a regular (true), not one (false), or back to what history says (null).
CREATE OR REPLACE FUNCTION public.dispatch_set_driver_regular(p_driver uuid, p_vendor uuid, p_regular boolean)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
BEGIN
  IF NOT can_manage_drivers() THEN RAISE EXCEPTION 'Only logistics, procurement or management manage drivers'; END IF;
  IF p_regular IS NULL THEN
    DELETE FROM transport_driver_vendors WHERE driver_id = p_driver AND vendor_id = p_vendor;
  ELSE
    INSERT INTO transport_driver_vendors (driver_id, vendor_id, is_regular) VALUES (p_driver, p_vendor, p_regular)
    ON CONFLICT (driver_id, vendor_id) DO UPDATE SET is_regular = EXCLUDED.is_regular, set_by = auth.uid(), set_at = now();
  END IF;
END $f$;

-- ── The offer link asks where he waits, once ─────────────────────────────
CREATE OR REPLACE FUNCTION public.driver_offer(p_token uuid)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE o transport_offers; t transportation_requests; v jsonb;
BEGIN
  SELECT * INTO o FROM transport_offers WHERE token = p_token;
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO t FROM transportation_requests WHERE id = o.job_id;
  -- only the driver's own opening counts (dispatch previewing it is signed in)
  IF auth.uid() IS NULL THEN UPDATE transport_offers SET seen_at = COALESCE(seen_at, now()) WHERE id = o.id; END IF;
  SELECT jsonb_build_object(
    'status', o.status, 'fare', o.fare, 'counter_fare', o.counter_fare,
    'counter_allowed', o.counter_fare IS NULL AND o.status = 'offered',
    'taken', t.job_status IN ('cancelled', 'completed') OR (t.hired_driver_id IS NOT NULL AND t.hired_driver_id <> o.driver_id),
    'mine', COALESCE(t.hired_driver_id = o.driver_id, false),
    'trip_token', CASE WHEN t.hired_driver_id = o.driver_id THEN t.sheet_token END,
    'driver', d.full_name,
    'job', t.request_name,
    'date', COALESCE(t.expected_delivery_date, t.requested_date),
    'vehicle', COALESCE(t.hired_vehicle_class, transport_job_class(t)),
    'pickup', COALESCE(pl.location_name, t.pickup_location_text, v2.vendor_name, t.vendor_name),
    'pickup_area', COALESCE(pl.area, pl.address),
    'dropoff', COALESCE(dl.location_name, t.dropoff_location_text, btrim(p.project_name)),
    'dropoff_area', COALESCE(dl.area, dl.address),
    'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('name', r.item_name, 'qty', r.outstanding, 'unit', r.unit) ORDER BY r.sort_order)
                         FROM v_bundle_line_receipts r WHERE r.bundle_id = t.sourcing_bundle_id AND r.outstanding > 0), '[]'::jsonb),
    'base', COALESCE(bl.location_name, CASE WHEN d.base_lat IS NOT NULL THEN 'your pinned spot' END),
    'ask_base', d.base_location_id IS NULL AND d.base_lat IS NULL,
    'stands', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'area', s.area)), '[]'::jsonb) FROM transport_stand_options() s))
    INTO v
    FROM transport_drivers d
    LEFT JOIN locations bl ON bl.id = d.base_location_id
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN locations pl ON pl.id = t.pickup_location_id
    LEFT JOIN locations dl ON dl.id = COALESCE(t.dropoff_location_id, p.location_id)
    LEFT JOIN vendors v2 ON v2.id = t.vendor_id
   WHERE d.id = o.driver_id;
  RETURN v;
END $f$;

-- ── Ranking with the base and the vendor ─────────────────────────────────
DROP FUNCTION IF EXISTS public.dispatch_candidates(uuid, text);
CREATE FUNCTION public.dispatch_candidates(p_job uuid, p_class text DEFAULT NULL)
 RETURNS TABLE(driver_id uuid, name text, phone text, plate text, vehicle_class text, payout_method text, trips integer, last_trip date,
   price_ratio numeric, driver_estimate numeric, rating numeric, ratings integer, offers integer, accepted integer, declined integer,
   busy boolean, already_offered boolean, base_name text, base_km numeric, vendor_trips integer, vendor_regular boolean,
   score numeric, tier text)
 LANGUAGE sql STABLE SET search_path TO 'public'
AS $f$
  WITH j AS (
    SELECT t.*, COALESCE(p_class, transport_job_class(t)) AS cls, COALESCE(t.vendor_id, sb.vendor_id) AS vid,
           COALESCE(pl.latitude, vl.latitude) AS plat, COALESCE(pl.longitude, vl.longitude) AS plng
      FROM transportation_requests t
      LEFT JOIN sourcing_bundles sb ON sb.id = t.sourcing_bundle_id
      LEFT JOIN locations pl ON pl.id = t.pickup_location_id
      LEFT JOIN vendors vv ON vv.id = COALESCE(t.vendor_id, sb.vendor_id)
      LEFT JOIN locations vl ON vl.id = vv.location_id
     WHERE t.id = p_job),
  e AS (SELECT transport_trip_estimate(NULL, j.pickup_location_id, COALESCE(j.dropoff_location_id, (SELECT location_id FROM projects WHERE id = j.project_id))) AS est FROM j),
  r AS (SELECT (x->>'driver_id')::uuid AS id, (x->>'ratio')::numeric AS ratio, (x->>'estimate')::numeric AS est
          FROM e, jsonb_array_elements(e.est->'drivers') x),
  rt AS (SELECT hired_driver_id AS id, avg(driver_rating) AS avg, count(*) AS n FROM transportation_requests
          WHERE driver_rating IS NOT NULL AND hired_driver_id IS NOT NULL GROUP BY 1),
  off AS (SELECT o.driver_id AS id, count(*) AS n, count(*) FILTER (WHERE o.status = 'accepted') AS acc,
                 count(*) FILTER (WHERE o.status = 'declined') AS dec FROM transport_offers o GROUP BY 1),
  c AS (
    SELECT d.id, d.full_name, d.phone, d.plate_number, d.vehicle_class, d.payout_method, d.trips::int AS trips, d.last_trip::date AS last_trip,
           r.ratio, r.est, round(rt.avg, 1) AS rating, COALESCE(rt.n, 0)::int AS ratings, rt.avg AS avg_rating,
           COALESCE(off.n, 0)::int AS offers, COALESCE(off.acc, 0)::int AS acc, COALESCE(off.dec, 0)::int AS dec,
           EXISTS (SELECT 1 FROM transportation_requests b WHERE b.hired_driver_id = d.id AND b.job_status IN ('assigned', 'in_progress') AND b.id <> p_job) AS busy,
           EXISTS (SELECT 1 FROM transport_offers o WHERE o.job_id = p_job AND o.driver_id = d.id) AS offered,
           COALESCE(d.base_name, CASE WHEN d.base_lat IS NOT NULL THEN 'own spot' END) AS base_name,
           CASE WHEN d.base_lat IS NOT NULL AND j.plat IS NOT NULL THEN att_distance_m(d.base_lat, d.base_lng, j.plat, j.plng) / 1000.0 END AS base_km,
           COALESCE(vr.trips, 0)::int AS vendor_trips, COALESCE(vr.is_regular, false) AS vendor_regular
      FROM v_transport_drivers d CROSS JOIN j
      LEFT JOIN r ON r.id = d.id LEFT JOIN rt ON rt.id = d.id LEFT JOIN off ON off.id = d.id
      LEFT JOIN v_driver_vendor_regulars vr ON vr.driver_id = d.id AND vr.vendor_id = j.vid
     WHERE d.is_active AND NOT COALESCE(d.is_blocked, false)
       AND (j.cls IS NULL OR d.vehicle_class IS NULL OR d.vehicle_class = j.cls)),
  s AS (
    SELECT c.*,
           0.30 * COALESCE(c.avg_rating, 4) / 5
           + 0.25 * CASE WHEN c.ratio IS NULL THEN 0.6 ELSE LEAST(1, GREATEST(0, 1.5 - c.ratio)) END
           + 0.15 * CASE WHEN c.offers >= 2 THEN c.acc::numeric / c.offers ELSE 0.7 END
           + 0.10 * LEAST(1, COALESCE(c.trips, 0) / 10.0)
           + 0.15 * CASE WHEN c.base_km IS NULL THEN 0.4 WHEN c.base_km <= 2 THEN 1 WHEN c.base_km <= 5 THEN 0.75 WHEN c.base_km <= 10 THEN 0.45 ELSE 0.2 END
           + CASE WHEN c.phone IS NOT NULL THEN 0.05 ELSE 0 END
           + CASE WHEN c.vendor_regular THEN 0.12 ELSE 0 END AS raw
      FROM c)
  SELECT s.id, s.full_name, s.phone, s.plate_number, s.vehicle_class, s.payout_method, s.trips, s.last_trip,
         round(s.ratio, 2), round(s.est), s.rating, s.ratings, s.offers, s.acc, s.dec, s.busy, s.offered,
         s.base_name, round(s.base_km::numeric, 1), s.vendor_trips, s.vendor_regular,
         round(s.raw - CASE WHEN s.busy THEN 0.2 ELSE 0 END, 3),
         CASE WHEN s.raw >= 0.75 AND s.trips >= 3 THEN 'A' WHEN s.raw >= 0.6 THEN 'B' ELSE 'C' END
    FROM s
   WHERE can_manage_drivers()
   ORDER BY s.offered, s.raw - CASE WHEN s.busy THEN 0.2 ELSE 0 END DESC, s.trips DESC;
$f$;

-- ── Coverage: pickups and drivers around each stand ──────────────────────
CREATE OR REPLACE FUNCTION public.transport_stand_coverage(p_days integer DEFAULT 90)
 RETURNS TABLE(stand_id uuid, stand text, area text, kind text, pickups integer, avg_fare numeric, drivers integer, drivers_with_phone integer)
 LANGUAGE sql STABLE SET search_path TO 'public'
AS $f$
  WITH st AS (SELECT * FROM transport_stand_options()),
  p AS (
    SELECT t.id, t.amount, COALESCE(pl.latitude, vl.latitude) AS lat, COALESCE(pl.longitude, vl.longitude) AS lng
      FROM transportation_requests t
      LEFT JOIN locations pl ON pl.id = t.pickup_location_id
      LEFT JOIN sourcing_bundles sb ON sb.id = t.sourcing_bundle_id
      LEFT JOIN vendors vv ON vv.id = COALESCE(t.vendor_id, sb.vendor_id)
      LEFT JOIN locations vl ON vl.id = vv.location_id
     WHERE t.transport_mode = 'hired' AND t.job_status <> 'cancelled' AND t.created_at >= now() - make_interval(days => p_days)),
  pn AS (SELECT p.*, (SELECT st.id FROM st WHERE p.lat IS NOT NULL AND att_distance_m(p.lat, p.lng, st.lat, st.lng) <= 3000
                       ORDER BY att_distance_m(p.lat, p.lng, st.lat, st.lng) LIMIT 1) AS sid FROM p),
  dn AS (SELECT d.id, d.phone, (SELECT st.id FROM st WHERE att_distance_m(COALESCE(bl.latitude, d.base_lat), COALESCE(bl.longitude, d.base_lng), st.lat, st.lng) <= 3000
                                 ORDER BY att_distance_m(COALESCE(bl.latitude, d.base_lat), COALESCE(bl.longitude, d.base_lng), st.lat, st.lng) LIMIT 1) AS sid
           FROM transport_drivers d LEFT JOIN locations bl ON bl.id = d.base_location_id
          WHERE d.is_active AND NOT COALESCE(d.is_blocked, false) AND COALESCE(bl.latitude, d.base_lat) IS NOT NULL),
  out_rows AS (
    SELECT st.id AS stand_id, st.name AS stand, st.area, st.kind,
           (SELECT count(*) FROM pn WHERE pn.sid = st.id)::int AS pickups,
           (SELECT round(avg(pn.amount)) FROM pn WHERE pn.sid = st.id) AS avg_fare,
           (SELECT count(*) FROM dn WHERE dn.sid = st.id)::int AS drivers,
           (SELECT count(*) FROM dn WHERE dn.sid = st.id AND dn.phone IS NOT NULL)::int AS drivers_with_phone
      FROM st
    UNION ALL
    SELECT NULL, 'Elsewhere or no map point', NULL, NULL,
           (SELECT count(*) FROM pn WHERE pn.sid IS NULL)::int, (SELECT round(avg(pn.amount)) FROM pn WHERE pn.sid IS NULL),
           (SELECT count(*) FROM dn WHERE dn.sid IS NULL)::int, (SELECT count(*) FROM dn WHERE dn.sid IS NULL AND dn.phone IS NOT NULL)::int)
  SELECT * FROM out_rows WHERE can_manage_drivers() AND (pickups > 0 OR drivers > 0 OR stand_id IS NULL)
   ORDER BY stand_id IS NULL, pickups DESC, drivers DESC
$f$;

GRANT EXECUTE ON FUNCTION public.transport_stand_options() TO authenticated;
GRANT EXECUTE ON FUNCTION public.transport_nearest_stand(double precision, double precision, numeric) TO authenticated;
GRANT EXECUTE ON FUNCTION public.driver_set_base(uuid, uuid, double precision, double precision, numeric) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_set_driver_base(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_set_driver_regular(uuid, uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.driver_offer(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_candidates(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.transport_stand_coverage(integer) TO authenticated;
