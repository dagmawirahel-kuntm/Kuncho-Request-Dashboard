-- 567: Drivers' stands from the trips they've already done.
--
-- No driver had a stand after 566. Their pickups say a lot: Abel Yeshitila
-- loaded 14 of 14 trips at Merkato, Henok Bekele 7 of 9 at Urael. A driver
-- whose pickups are mostly near one stand (at least 2 of them, and at least
-- half his trips) gets that stand as his base, marked "from his trips".
-- It never overrides what the driver said or logistics set, and it is
-- worked out again each time one of his trips is done.

ALTER TABLE transport_drivers DROP CONSTRAINT IF EXISTS transport_drivers_base_source_check;
ALTER TABLE transport_drivers ADD CONSTRAINT transport_drivers_base_source_check
  CHECK (base_source IS NULL OR base_source IN ('driver', 'logistics', 'history'));

-- The stand most of his pickups were near (within 3 km), if it's clear.
CREATE OR REPLACE FUNCTION public.transport_driver_history_stand(p_driver uuid)
 RETURNS TABLE(stand_id uuid, near integer, trips integer)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $f$
  WITH st AS (SELECT * FROM transport_stand_options()),
  p AS (
    SELECT COALESCE(pl.latitude, vl.latitude) AS lat, COALESCE(pl.longitude, vl.longitude) AS lng
      FROM transportation_requests t
      LEFT JOIN locations pl ON pl.id = t.pickup_location_id
      LEFT JOIN sourcing_bundles sb ON sb.id = t.sourcing_bundle_id
      LEFT JOIN vendors vv ON vv.id = COALESCE(t.vendor_id, sb.vendor_id)
      LEFT JOIN locations vl ON vl.id = vv.location_id
     WHERE t.hired_driver_id = p_driver AND t.job_status <> 'cancelled'),
  pn AS (SELECT (SELECT st.id FROM st WHERE p.lat IS NOT NULL AND att_distance_m(p.lat, p.lng, st.lat, st.lng) <= 3000
                  ORDER BY att_distance_m(p.lat, p.lng, st.lat, st.lng) LIMIT 1) AS sid FROM p),
  best AS (SELECT sid, count(*)::int AS n FROM pn WHERE sid IS NOT NULL GROUP BY sid ORDER BY count(*) DESC LIMIT 1)
  SELECT best.sid, best.n, (SELECT count(*)::int FROM pn)
    FROM best
   WHERE best.n >= 2 AND best.n::numeric / NULLIF((SELECT count(*) FROM pn), 0) >= 0.5
$f$;

-- Set it on one driver, unless he or logistics already said where he waits.
CREATE OR REPLACE FUNCTION public.transport_infer_driver_base(p_driver uuid)
 RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE v_stand uuid;
BEGIN
  IF EXISTS (SELECT 1 FROM transport_drivers WHERE id = p_driver AND base_source IN ('driver', 'logistics')) THEN RETURN NULL; END IF;
  SELECT stand_id INTO v_stand FROM transport_driver_history_stand(p_driver);
  UPDATE transport_drivers
     SET base_location_id = v_stand, base_lat = NULL, base_lng = NULL,
         base_source = CASE WHEN v_stand IS NULL THEN NULL ELSE 'history' END,
         base_set_at = CASE WHEN v_stand IS NULL THEN NULL WHEN base_location_id IS DISTINCT FROM v_stand THEN now() ELSE base_set_at END,
         home_area = COALESCE(NULLIF(btrim(home_area), ''), (SELECT location_name FROM locations WHERE id = v_stand))
   WHERE id = p_driver AND (base_source IS NULL OR base_source = 'history')
     AND (base_location_id IS DISTINCT FROM v_stand OR (v_stand IS NULL AND base_source IS NOT NULL));
  RETURN v_stand;
END $f$;
REVOKE EXECUTE ON FUNCTION public.transport_infer_driver_base(uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.transport_driver_history_stand(uuid) FROM PUBLIC, anon, authenticated;

-- Worked out again when a hired trip is done.
CREATE OR REPLACE FUNCTION public.trg_driver_base_from_trip()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
BEGIN
  IF NEW.hired_driver_id IS NOT NULL AND NEW.job_status = 'completed' AND OLD.job_status IS DISTINCT FROM 'completed' THEN
    PERFORM transport_infer_driver_base(NEW.hired_driver_id);
  END IF;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS driver_base_from_trip ON transportation_requests;
CREATE TRIGGER driver_base_from_trip AFTER UPDATE OF job_status ON transportation_requests
  FOR EACH ROW EXECUTE FUNCTION trg_driver_base_from_trip();

-- Now, for the drivers we have.
SELECT transport_infer_driver_base(id) FROM transport_drivers WHERE is_active;
