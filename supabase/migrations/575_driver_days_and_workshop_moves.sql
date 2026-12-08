-- 575: hired trucks the way buyers and the operations manager really use them.
--
-- Buyers: a paid order is ready to collect, the buyer calls a driver, and the
-- driver often carries every pickup that day. So:
--   * A driver's day (transport_driver_days): the buyer names the driver once
--     at the first collection, with no fare; every later collection that day
--     joins the same day.
--   * The evening close prices the day the way drivers charge: pickups close
--     together are one trip, each further area an agreed extra
--     (transport_driver_day_areas), next to the usual price from past trips;
--     well above it is flagged, never blocked. Each order's trip carries its
--     share; one payment request per trip, grouped in one batch payment, so
--     finance pays the driver once and each project carries its part.
--   * A reminder at 18:00 for a day not closed (and again next morning).
--   * The driver picker ranks drivers for the moment: the buyer's own usual
--     drivers, the vendor's regulars, drivers based nearby.
-- Operations manager (workshop moves):
--   * Our vehicles free that day are shown; hiring anyway keeps a reason.
--   * Round trips and waiting time; the return booked as a linked trip.
-- Vehicle log: where each vehicle was last seen (fleet_last_seen).
-- E-bikes: a trip ended without its battery takes the next reading as its
-- end, when the battery wasn't charged in between.
SET search_path TO public;

-- ── Tables ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.transport_driver_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text UNIQUE,
  day date NOT NULL,
  driver_id uuid NOT NULL REFERENCES transport_drivers(id),
  buyer_id uuid NOT NULL REFERENCES user_profiles(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  total numeric,
  note text,
  batch_payment_id uuid REFERENCES batch_payments(id),
  closed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (day, driver_id, buyer_id)
);
COMMENT ON TABLE public.transport_driver_days IS 'A hired driver who carried a buyer''s collections on one day, priced and paid once at the evening close (575).';

CREATE TABLE IF NOT EXISTS public.transport_driver_day_areas (
  day_id uuid NOT NULL REFERENCES transport_driver_days(id) ON DELETE CASCADE,
  seq int NOT NULL,
  area_name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('first', 'extra')),
  amount numeric NOT NULL CHECK (amount >= 0),
  usual numeric,
  flagged boolean NOT NULL DEFAULT false,
  note text,
  lat double precision,
  lng double precision,
  PRIMARY KEY (day_id, seq)
);
COMMENT ON TABLE public.transport_driver_day_areas IS 'How a driver''s day was priced: the first area is the trip, each further area an agreed extra (575).';

ALTER TABLE public.transportation_requests
  ADD COLUMN IF NOT EXISTS driver_day_id uuid REFERENCES transport_driver_days(id),
  ADD COLUMN IF NOT EXISTS day_area_seq int,
  ADD COLUMN IF NOT EXISTS round_trip boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS waiting_hours numeric CHECK (waiting_hours IS NULL OR waiting_hours >= 0),
  ADD COLUMN IF NOT EXISTS waiting_amount numeric CHECK (waiting_amount IS NULL OR waiting_amount >= 0),
  ADD COLUMN IF NOT EXISTS return_of_id uuid REFERENCES transportation_requests(id),
  ADD COLUMN IF NOT EXISTS hire_reason text;
CREATE INDEX IF NOT EXISTS transportation_requests_driver_day_idx ON public.transportation_requests (driver_day_id) WHERE driver_day_id IS NOT NULL;

ALTER TABLE public.transport_driver_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.transport_driver_day_areas ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS driver_days_read ON public.transport_driver_days;
CREATE POLICY driver_days_read ON public.transport_driver_days FOR SELECT TO authenticated
  USING (buyer_id = auth.uid() OR can_manage_drivers());
DROP POLICY IF EXISTS driver_day_areas_read ON public.transport_driver_day_areas;
CREATE POLICY driver_day_areas_read ON public.transport_driver_day_areas FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM transport_driver_days d WHERE d.id = day_id AND (d.buyer_id = auth.uid() OR can_manage_drivers())));
GRANT SELECT ON public.transport_driver_days, public.transport_driver_day_areas TO authenticated;

-- ── Usual prices near a spot ────────────────────────────────────────────
-- A first trip: the median hired fare of pickups within 1.5 km over the last
-- year (three or more), else of all purchase pickups. An extra area: the
-- median extra agreed near there before, else half the trip.
CREATE OR REPLACE FUNCTION public.driver_area_usual(p_lat double precision, p_lng double precision)
RETURNS TABLE(first_usual numeric, extra_usual numeric, basis text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH near AS (
    SELECT j.amount FROM v_transport_jobs_clean j JOIN locations l ON l.id = j.pickup_id
     WHERE p_lat IS NOT NULL AND j.transport_mode = 'hired' AND j.amount > 0 AND j.job_date >= CURRENT_DATE - 365
       AND l.latitude IS NOT NULL AND att_distance_m(p_lat, p_lng, l.latitude, l.longitude) <= 1500
  ), allp AS (
    SELECT j.amount FROM v_transport_jobs_clean j
     WHERE j.job_type = 'purchase_pickup' AND j.transport_mode = 'hired' AND j.amount > 0 AND j.job_date >= CURRENT_DATE - 365
  ), ex AS (
    SELECT a.amount FROM transport_driver_day_areas a
     WHERE p_lat IS NOT NULL AND a.kind = 'extra' AND a.amount > 0 AND a.lat IS NOT NULL
       AND att_distance_m(p_lat, p_lng, a.lat, a.lng) <= 1500
  ), f AS (
    SELECT CASE WHEN (SELECT count(*) FROM near) >= 3 THEN (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY amount) FROM near)::numeric
                ELSE (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY amount) FROM allp)::numeric END AS v,
           CASE WHEN (SELECT count(*) FROM near) >= 3 THEN format('%s past pickups nearby', (SELECT count(*) FROM near))
                ELSE 'all purchase pickups (few nearby)' END AS b
  )
  SELECT round(f.v / 50) * 50,
         COALESCE(CASE WHEN (SELECT count(*) FROM ex) >= 2 THEN round((SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY amount) FROM ex)::numeric / 50) * 50 END,
                  round(f.v * 0.5 / 50) * 50),
         f.b
    FROM f;
$f$;
REVOKE ALL ON FUNCTION public.driver_area_usual(double precision, double precision) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_area_usual(double precision, double precision) TO authenticated;

-- ── The buyer's day with a driver ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.driver_day_open(p_driver uuid, p_day date DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_day date := COALESCE(p_day, bot_today()); v_id uuid; v_code text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF NOT (can_receive_goods() OR can_manage_drivers()) THEN RAISE EXCEPTION 'Only buyers and logistics keep a driver''s day'; END IF;
  IF NOT EXISTS (SELECT 1 FROM transport_drivers WHERE id = p_driver) THEN RAISE EXCEPTION 'That driver is not on the list'; END IF;
  SELECT id INTO v_id FROM transport_driver_days WHERE day = v_day AND driver_id = p_driver AND buyer_id = auth.uid();
  IF v_id IS NOT NULL THEN
    IF (SELECT status FROM transport_driver_days WHERE id = v_id) = 'closed' THEN
      RAISE EXCEPTION 'Your day with this driver is already closed — type the fare for this trip instead';
    END IF;
    RETURN v_id;
  END IF;
  v_code := 'DD-' || to_char(v_day, 'YYMMDD') || '-' ||
            lpad(((SELECT count(*) FROM transport_driver_days WHERE day = v_day) + 1)::text, 2, '0');
  INSERT INTO transport_driver_days (code, day, driver_id, buyer_id) VALUES (v_code, v_day, p_driver, auth.uid())
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;
REVOKE ALL ON FUNCTION public.driver_day_open(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_day_open(uuid, date) TO authenticated;

-- Drivers ranked for this pickup: the buyer's own usual drivers, then the
-- vendor's regulars, then drivers based within 3 km. Busy: on another
-- buyer's open day today.
CREATE OR REPLACE FUNCTION public.driver_day_candidates(p_vendor uuid DEFAULT NULL)
RETURNS TABLE(driver_id uuid, name text, phone text, plate text, payout_method text, why text, mine int, vendor_trips int,
              near_m int, usual numeric, today_with text, today_mine boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH v AS (
    SELECT l.latitude AS lat, l.longitude AS lng FROM vendors x JOIN locations l ON l.id = x.location_id WHERE x.id = p_vendor
  ), t AS (
    SELECT r.hired_driver_id AS did,
           count(*) FILTER (WHERE r.requested_by_id = auth.uid() AND r.created_at >= now() - interval '120 days') AS mine,
           count(*) FILTER (WHERE p_vendor IS NOT NULL AND r.vendor_id = p_vendor) AS ven,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY r.amount) FILTER (WHERE r.amount > 0 AND r.created_at >= now() - interval '365 days') AS med
      FROM transportation_requests r
     WHERE r.hired_driver_id IS NOT NULL AND r.job_status <> 'cancelled' AND r.transport_mode = 'hired'
     GROUP BY r.hired_driver_id
  ), d AS (
    SELECT d.*, COALESCE(t.mine, 0)::int AS mine, COALESCE(t.ven, 0)::int AS ven, t.med,
           CASE WHEN d.base_lat IS NOT NULL AND (SELECT lat FROM v) IS NOT NULL
                THEN att_distance_m((SELECT lat FROM v), (SELECT lng FROM v), d.base_lat, d.base_lng) END AS near_m
      FROM transport_drivers d LEFT JOIN t ON t.did = d.id
     WHERE COALESCE(d.is_active, true) AND NOT COALESCE(d.is_blocked, false)
  )
  SELECT d.id, btrim(d.full_name), d.phone, d.plate_number, d.payout_method,
         CASE WHEN d.mine > 0 THEN format('Your driver · %s trip%s with you', d.mine, CASE WHEN d.mine = 1 THEN '' ELSE 's' END)
              WHEN d.ven > 0 THEN format('Carries for this vendor · %s trip%s', d.ven, CASE WHEN d.ven = 1 THEN '' ELSE 's' END)
              WHEN d.near_m <= 3000 THEN format('Based %s km away', round(d.near_m / 1000.0, 1)) END,
         d.mine, d.ven, round(d.near_m)::int, round(d.med::numeric / 50) * 50,
         (SELECT btrim(u.full_name) FROM transport_driver_days dd JOIN user_profiles u ON u.id = dd.buyer_id
           WHERE dd.driver_id = d.id AND dd.day = bot_today() AND dd.status = 'open' AND dd.buyer_id <> auth.uid() LIMIT 1),
         EXISTS (SELECT 1 FROM transport_driver_days dd WHERE dd.driver_id = d.id AND dd.day = bot_today() AND dd.status = 'open' AND dd.buyer_id = auth.uid())
    FROM d
   WHERE auth.uid() IS NOT NULL AND (d.mine > 0 OR d.ven > 0 OR d.near_m <= 3000
          OR EXISTS (SELECT 1 FROM transport_driver_days dd WHERE dd.driver_id = d.id AND dd.day = bot_today() AND dd.buyer_id = auth.uid()))
   ORDER BY 12 DESC, (d.mine * 3 + d.ven * 2 + CASE WHEN d.near_m <= 3000 THEN 1 ELSE 0 END) DESC, d.near_m NULLS LAST, d.full_name
   LIMIT 8;
$f$;
REVOKE ALL ON FUNCTION public.driver_day_candidates(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_day_candidates(uuid) TO authenticated;

-- The buyer's days with drivers for a date, with their stops and the usual
-- prices near each stop.
CREATE OR REPLACE FUNCTION public.driver_days_for(p_day date DEFAULT NULL)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT COALESCE(jsonb_agg(x ORDER BY x->>'status' DESC, x->>'code'), '[]'::jsonb) FROM (
    SELECT jsonb_build_object(
      'id', d.id, 'code', d.code, 'day', d.day, 'status', d.status, 'total', d.total, 'closed_at', d.closed_at,
      'batch_payment_id', d.batch_payment_id,
      'driver', jsonb_build_object('id', dr.id, 'name', btrim(dr.full_name), 'phone', dr.phone, 'plate', dr.plate_number, 'payout_method', dr.payout_method),
      'stops', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'trip_id', r.id, 'name', r.request_name, 'bundle_code', sb.bundle_code, 'vendor', COALESCE(btrim(vn.vendor_name), r.vendor_name),
          'project', btrim(p.project_name), 'lat', vl.latitude, 'lng', vl.longitude,
          'place', COALESCE(NULLIF(btrim(vl.area), ''), vl.location_name), 'amount', r.amount, 'seq', r.day_area_seq,
          'expense_id', r.expense_id, 'at', r.created_at,
          'first_usual', u.first_usual, 'extra_usual', u.extra_usual, 'basis', u.basis) ORDER BY r.created_at)
          FROM transportation_requests r
          LEFT JOIN sourcing_bundles sb ON sb.id = r.sourcing_bundle_id
          LEFT JOIN vendors vn ON vn.id = r.vendor_id
          LEFT JOIN locations vl ON vl.id = COALESCE(vn.location_id, r.pickup_location_id)
          LEFT JOIN projects p ON p.id = r.project_id
          LEFT JOIN LATERAL driver_area_usual(vl.latitude, vl.longitude) u ON true
         WHERE r.driver_day_id = d.id AND r.job_status <> 'cancelled'), '[]'::jsonb),
      'areas', COALESCE((SELECT jsonb_agg(to_jsonb(a) - 'day_id' ORDER BY a.seq) FROM transport_driver_day_areas a WHERE a.day_id = d.id), '[]'::jsonb)
    ) AS x
      FROM transport_driver_days d JOIN transport_drivers dr ON dr.id = d.driver_id
     WHERE d.buyer_id = auth.uid() AND (d.day = COALESCE(p_day, bot_today()) OR (p_day IS NULL AND d.status = 'open'))
  ) z;
$f$;
REVOKE ALL ON FUNCTION public.driver_days_for(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_days_for(date) TO authenticated;

-- Today's collections by this buyer with no truck recorded — the evening
-- close offers them to the day's driver.
CREATE OR REPLACE FUNCTION public.driver_day_unrecorded(p_day date DEFAULT NULL)
RETURNS TABLE(grn_id uuid, bundle_id uuid, bundle_code text, vendor text, project text, received_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT g.id, sb.id, sb.bundle_code, COALESCE(btrim(v.vendor_name), sb.vendor_name),
         (SELECT btrim(p.project_name) FROM sourcing_bundle_items i JOIN order_items oi ON oi.id = i.order_item_id JOIN orders o ON o.id = oi.order_id
            JOIN projects p ON p.id = o.project_id WHERE i.bundle_id = sb.id GROUP BY p.project_name ORDER BY count(*) DESC LIMIT 1),
         g.received_at
    FROM goods_received_notes g
    JOIN sourcing_bundles sb ON sb.id = g.sourcing_bundle_id
    LEFT JOIN vendors v ON v.id = sb.vendor_id
   WHERE g.received_by = auth.uid()
     AND (g.received_at AT TIME ZONE 'Africa/Addis_Ababa')::date = COALESCE(p_day, bot_today())
     AND g.transportation_request_id IS NULL
     AND COALESCE(g.notes, '') !~ 'Came on (the vendor''s|our) truck'
     AND NOT EXISTS (SELECT 1 FROM transportation_requests t WHERE t.sourcing_bundle_id = sb.id AND t.job_status <> 'cancelled'
                      AND (t.created_at AT TIME ZONE 'Africa/Addis_Ababa')::date = COALESCE(p_day, bot_today()))
   ORDER BY g.received_at;
$f$;
REVOKE ALL ON FUNCTION public.driver_day_unrecorded(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_day_unrecorded(date) TO authenticated;

-- A collection recorded without a truck, carried by the day's driver.
CREATE OR REPLACE FUNCTION public.driver_day_add_collection(p_day uuid, p_grn uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE d transport_driver_days; g goods_received_notes; b sourcing_bundles; v vendors; v_project uuid; v_job uuid;
BEGIN
  SELECT * INTO d FROM transport_driver_days WHERE id = p_day FOR UPDATE;
  IF d.id IS NULL OR d.buyer_id <> auth.uid() THEN RAISE EXCEPTION 'This driver''s day isn''t yours'; END IF;
  IF d.status <> 'open' THEN RAISE EXCEPTION 'This day is already closed'; END IF;
  SELECT * INTO g FROM goods_received_notes WHERE id = p_grn FOR UPDATE;
  IF g.id IS NULL OR g.received_by <> auth.uid() THEN RAISE EXCEPTION 'That collection isn''t yours'; END IF;
  IF g.transportation_request_id IS NOT NULL THEN RAISE EXCEPTION 'That collection already has its truck'; END IF;
  SELECT * INTO b FROM sourcing_bundles WHERE id = g.sourcing_bundle_id;
  SELECT * INTO v FROM vendors WHERE id = b.vendor_id;
  v_project := (SELECT o.project_id FROM sourcing_bundle_items i JOIN order_items oi ON oi.id = i.order_item_id JOIN orders o ON o.id = oi.order_id
                 WHERE i.bundle_id = b.id AND o.project_id IS NOT NULL GROUP BY o.project_id ORDER BY count(*) DESC LIMIT 1);
  INSERT INTO transportation_requests (request_name, job_type, transport_mode, job_status, priority, project_id, sourcing_bundle_id,
    vendor_id, vendor_name, pickup_location_id, pickup_location_text, dropoff_location_text, requested_date, expected_delivery_date,
    hired_driver_id, requested_by_id, created_via, requested, driver_day_id)
  VALUES ('Collect ' || b.bundle_code || COALESCE(' from ' || COALESCE(v.vendor_name, b.vendor_name), ''),
    'purchase_pickup', 'hired', 'assigned', 'normal', v_project, b.id,
    b.vendor_id, COALESCE(v.vendor_name, b.vendor_name), v.location_id, COALESCE(v.vendor_name, b.vendor_name),
    (SELECT btrim(project_name) FROM projects WHERE id = v_project), d.day, d.day,
    d.driver_id, auth.uid(), 'collection', true, d.id)
  RETURNING id INTO v_job;
  UPDATE goods_received_notes SET transportation_request_id = v_job, hired_driver_id = d.driver_id,
         driver_name = (SELECT full_name FROM transport_drivers WHERE id = d.driver_id)
   WHERE id = g.id;
  RETURN v_job;
END $f$;
REVOKE ALL ON FUNCTION public.driver_day_add_collection(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_day_add_collection(uuid, uuid) TO authenticated;

-- A trip on the day that wasn't the driver's after all.
CREATE OR REPLACE FUNCTION public.driver_day_remove_trip(p_trip uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE t transportation_requests; d transport_driver_days;
BEGIN
  SELECT * INTO t FROM transportation_requests WHERE id = p_trip FOR UPDATE;
  SELECT * INTO d FROM transport_driver_days WHERE id = t.driver_day_id;
  IF d.id IS NULL OR d.buyer_id <> auth.uid() THEN RAISE EXCEPTION 'This trip isn''t on your driver''s day'; END IF;
  IF d.status <> 'open' THEN RAISE EXCEPTION 'This day is already closed'; END IF;
  UPDATE goods_received_notes SET transportation_request_id = NULL, hired_driver_id = NULL, driver_name = NULL WHERE transportation_request_id = t.id;
  UPDATE transportation_requests SET job_status = 'cancelled', driver_day_id = NULL,
         notes = concat_ws(E'\n', notes, 'Taken off ' || d.code || ': not carried by this driver') WHERE id = t.id;
END $f$;
REVOKE ALL ON FUNCTION public.driver_day_remove_trip(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_day_remove_trip(uuid) TO authenticated;

-- The evening close. p_areas: [{seq, area_name, kind: first|extra, amount, note, lat, lng, trips: [trip ids]}]
CREATE OR REPLACE FUNCTION public.driver_day_close(p_day uuid, p_areas jsonb, p_note text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  d transport_driver_days; dr transport_drivers; a jsonb; v_seq int; v_trips uuid[]; v_amount numeric; v_usual numeric;
  v_first int := 0; v_total numeric := 0; v_share numeric; v_left numeric; v_n int; i int; t transportation_requests;
  v_exp uuid; v_exps uuid[] := '{}'; v_batch uuid; v_flagged int := 0; v_all uuid[]; v_listed uuid[] := '{}';
  v_note text; v_lat double precision; v_lng double precision; v_kind text;
BEGIN
  SELECT * INTO d FROM transport_driver_days WHERE id = p_day FOR UPDATE;
  IF d.id IS NULL OR NOT (d.buyer_id = auth.uid() OR get_user_role()::text = 'admin') THEN RAISE EXCEPTION 'This driver''s day isn''t yours'; END IF;
  IF d.status <> 'open' THEN RAISE EXCEPTION 'This day is already closed'; END IF;
  SELECT * INTO dr FROM transport_drivers WHERE id = d.driver_id;
  SELECT array_agg(id) INTO v_all FROM transportation_requests WHERE driver_day_id = d.id AND job_status <> 'cancelled';
  IF v_all IS NULL THEN RAISE EXCEPTION 'No pickups on this day yet'; END IF;
  IF jsonb_typeof(p_areas) IS DISTINCT FROM 'array' OR jsonb_array_length(p_areas) = 0 THEN RAISE EXCEPTION 'Price the day first'; END IF;

  DELETE FROM transport_driver_day_areas WHERE day_id = d.id;
  v_seq := 0;
  FOR a IN SELECT * FROM jsonb_array_elements(p_areas) LOOP
    v_seq := v_seq + 1;
    v_kind := CASE WHEN a->>'kind' = 'first' THEN 'first' ELSE 'extra' END;
    IF v_kind = 'first' THEN v_first := v_first + 1; END IF;
    v_amount := NULLIF(a->>'amount', '')::numeric;
    IF v_amount IS NULL OR v_amount < 0 THEN RAISE EXCEPTION 'Enter the price for %', COALESCE(a->>'area_name', 'each area'); END IF;
    SELECT array_agg(x::uuid) INTO v_trips FROM jsonb_array_elements_text(COALESCE(a->'trips', '[]'::jsonb)) x;
    IF v_trips IS NULL THEN RAISE EXCEPTION '% has no pickups', COALESCE(a->>'area_name', 'An area'); END IF;
    IF EXISTS (SELECT 1 FROM unnest(v_trips) x WHERE x <> ALL (v_all)) THEN RAISE EXCEPTION 'A pickup in % isn''t on this day', a->>'area_name'; END IF;
    IF v_listed && v_trips THEN RAISE EXCEPTION 'A pickup is in two areas'; END IF;
    v_listed := v_listed || v_trips;
    v_lat := NULLIF(a->>'lat', '')::double precision; v_lng := NULLIF(a->>'lng', '')::double precision;
    SELECT CASE WHEN v_kind = 'first' THEN u.first_usual ELSE u.extra_usual END INTO v_usual FROM driver_area_usual(v_lat, v_lng) u;
    INSERT INTO transport_driver_day_areas (day_id, seq, area_name, kind, amount, usual, flagged, note, lat, lng)
    VALUES (d.id, v_seq, left(COALESCE(NULLIF(btrim(a->>'area_name'), ''), 'Area ' || v_seq), 120), v_kind, v_amount, v_usual,
            v_usual IS NOT NULL AND v_usual > 0 AND v_amount > v_usual * 1.3, NULLIF(btrim(a->>'note'), ''), v_lat, v_lng);
    IF v_usual IS NOT NULL AND v_usual > 0 AND v_amount > v_usual * 1.3 THEN v_flagged := v_flagged + 1; END IF;
    v_total := v_total + v_amount;
    -- Each pickup in the area carries an even share; the last takes the rounding.
    v_n := array_length(v_trips, 1); v_left := v_amount;
    FOR i IN 1..v_n LOOP
      v_share := CASE WHEN i = v_n THEN v_left ELSE round(v_amount / v_n, 2) END;
      v_left := v_left - v_share;
      UPDATE transportation_requests SET amount = v_share, day_area_seq = v_seq WHERE id = v_trips[i];
    END LOOP;
  END LOOP;
  IF v_first <> 1 THEN RAISE EXCEPTION 'Mark one area as the trip itself; the others are extras'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(v_all) x WHERE x <> ALL (v_listed)) THEN RAISE EXCEPTION 'Put every pickup in an area (or take it off the day)'; END IF;
  IF v_total <= 0 THEN RAISE EXCEPTION 'Enter what the driver is paid'; END IF;

  v_note := concat_ws(' · ', 'Driver''s day ' || d.code, NULLIF(btrim(p_note), ''),
                      CASE WHEN v_flagged > 0 THEN format('%s area%s above the usual price', v_flagged, CASE WHEN v_flagged = 1 THEN '' ELSE 's' END) END);
  FOR t IN SELECT * FROM transportation_requests WHERE id = ANY (v_listed) ORDER BY created_at LOOP
    UPDATE transportation_requests
       SET job_status = CASE WHEN job_status IN ('requested', 'assigned', 'in_progress') THEN 'completed' ELSE job_status END
     WHERE id = t.id;
    IF t.expense_id IS NULL AND COALESCE(t.amount, 0) > 0 THEN
      INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, is_overhead,
        vendors_name, vendors_bank_account, payment_method, notes,
        purchaser_user_id, approval_status, requested, payment_status, partially_paid, contacted, verify_wht,
        is_new_item, is_allocated, receipt_delivered, delivery_status)
      VALUES ('transportation', 'Transport: ' || COALESCE(t.request_name, 'trip'), t.amount, d.day, t.project_id, t.project_id IS NULL,
        btrim(dr.full_name),
        CASE WHEN dr.payout_method = 'cash' THEN NULL ELSE NULLIF(concat_ws(' ', CASE WHEN dr.payout_method = 'telebirr' THEN 'telebirr' ELSE dr.bank_name END, dr.account_number), '') END,
        CASE WHEN dr.payout_method = 'cash' THEN 'cash' END, v_note,
        auth.uid(), 'pending', true, false, false, false, false, false, false, false, '{}')
      RETURNING id INTO v_exp;
      UPDATE transportation_requests SET expense_id = v_exp WHERE id = t.id;
      v_exps := v_exps || v_exp;
    END IF;
  END LOOP;

  -- One payment to the driver for the day.
  IF array_length(v_exps, 1) > 1 THEN
    INSERT INTO batch_payments (payment_code, notes)
    VALUES (d.code, format('%s · %s · %s pickups', btrim(dr.full_name), to_char(d.day, 'DD Mon YYYY'), array_length(v_exps, 1)))
    RETURNING id INTO v_batch;
    INSERT INTO batch_payment_expenses (batch_payment_id, expense_id) SELECT v_batch, unnest(v_exps);
  END IF;

  UPDATE transport_driver_days SET status = 'closed', total = v_total, closed_at = now(), batch_payment_id = v_batch,
         note = NULLIF(btrim(p_note), '') WHERE id = d.id;
  RETURN jsonb_build_object('code', d.code, 'total', v_total, 'requests', COALESCE(array_length(v_exps, 1), 0),
                            'batch_payment_id', v_batch, 'flagged', v_flagged);
END $f$;
REVOKE ALL ON FUNCTION public.driver_day_close(uuid, jsonb, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.driver_day_close(uuid, jsonb, text) TO authenticated;

-- 18:00 and 08:00: a day with pickups not closed reminds its buyer.
CREATE OR REPLACE FUNCTION public.driver_day_reminders()
RETURNS int LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_n int;
BEGIN
  INSERT INTO notifications (user_id, kind, title, body, link, entity_type, entity_id, dedupe_key)
  SELECT d.buyer_id, 'transport.day_close',
         CASE WHEN d.day < bot_today() THEN 'A driver''s day is still open' ELSE 'Close today''s driver' END,
         format('%s carried %s pickup%s%s — price the day so he can be paid', btrim(dr.full_name), n.c, CASE WHEN n.c = 1 THEN '' ELSE 's' END,
                CASE WHEN d.day < bot_today() THEN ' on ' || to_char(d.day, 'Dy DD Mon') ELSE ' today' END),
         '/transportation/my-day', 'transport_driver_day', d.id,
         'dd-' || d.id || '-' || to_char(now() AT TIME ZONE 'Africa/Addis_Ababa', 'YYYYMMDDHH24')
    FROM transport_driver_days d
    JOIN transport_drivers dr ON dr.id = d.driver_id
    JOIN LATERAL (SELECT count(*) AS c FROM transportation_requests r WHERE r.driver_day_id = d.id AND r.job_status <> 'cancelled') n ON n.c > 0
   WHERE d.status = 'open' AND d.day <= bot_today()
  ON CONFLICT DO NOTHING;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $f$;
REVOKE ALL ON FUNCTION public.driver_day_reminders() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('kuncho-driver-day-evening', 'kuncho-driver-day-morning');
  PERFORM cron.schedule('kuncho-driver-day-evening', '0 15 * * *', 'SELECT public.driver_day_reminders()');
  PERFORM cron.schedule('kuncho-driver-day-morning', '5 5 * * *', 'SELECT public.driver_day_reminders()');
END $$;

-- ── Collection: a hired truck with no fare joins the buyer's day ─────────
DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.record_collection(uuid,jsonb,jsonb,text,text,text,text,uuid,text,text,numeric)'::regprocedure);
  IF position('driver_day_open' IN d) = 0 THEN
    IF position($s$IF COALESCE(p_fare, 0) <= 0 THEN RAISE EXCEPTION 'Enter the fare agreed with the driver'; END IF;$s$ IN d) = 0
       OR position(E'      p_driver, p_fare, auth.uid(), ''collection'', true)\n    RETURNING * INTO v_job;\n' IN d) = 0 THEN
      RAISE EXCEPTION 'record_collection: not shaped as expected';
    END IF;
    d := replace(d, $s$IF COALESCE(p_fare, 0) <= 0 THEN RAISE EXCEPTION 'Enter the fare agreed with the driver'; END IF;$s$,
      $s$IF p_fare IS NOT NULL AND p_fare <= 0 THEN RAISE EXCEPTION 'Enter the fare agreed with the driver, or leave it for the evening close'; END IF;$s$);
    d := replace(d, E'      p_driver, p_fare, auth.uid(), ''collection'', true)\n    RETURNING * INTO v_job;\n',
      E'      p_driver, p_fare, auth.uid(), ''collection'', true)\n    RETURNING * INTO v_job;\n'
      || E'    -- 575: no fare = the driver''s day, priced at the evening close.\n'
      || E'    IF p_fare IS NULL THEN\n'
      || E'      UPDATE transportation_requests SET driver_day_id = driver_day_open(p_driver, bot_today()) WHERE id = v_job.id RETURNING * INTO v_job;\n'
      || E'    END IF;\n');
    EXECUTE d;
  END IF;
END $$;

-- ── Workshop moves ───────────────────────────────────────────────────────
-- Our vehicles on a day: free, or what they're already booked for.
CREATE OR REPLACE FUNCTION public.fleet_free_on(p_date date, p_except uuid DEFAULT NULL)
RETURNS TABLE(vehicle_id uuid, name text, status text, energy_type text, free boolean, busy_with text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT v.id, v.name, v.status, v.energy_type,
         v.status NOT IN ('maintenance', 'offline') AND b.name IS NULL,
         CASE WHEN v.status IN ('maintenance', 'offline') THEN CASE v.status WHEN 'maintenance' THEN 'in repair' ELSE 'offline' END ELSE b.name END
    FROM vehicles v
    LEFT JOIN LATERAL (
      SELECT string_agg(COALESCE(r.request_name, 'a trip'), ', ' ORDER BY r.created_at) AS name
        FROM transportation_requests r
       WHERE r.vehicle_id = v.id AND r.id IS DISTINCT FROM p_except
         AND r.job_status IN ('requested', 'assigned', 'in_progress')
         AND COALESCE(r.requested_date, (r.created_at AT TIME ZONE 'Africa/Addis_Ababa')::date) = p_date) b ON true
   WHERE auth.uid() IS NOT NULL AND v.active
   ORDER BY 5 DESC, v.name;
$f$;
REVOKE ALL ON FUNCTION public.fleet_free_on(date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fleet_free_on(date, uuid) TO authenticated;

-- The usual round-trip price on a route: past round trips, else twice one way.
CREATE OR REPLACE FUNCTION public.transport_round_trip_usual(p_pickup uuid, p_dropoff uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH j AS (
    SELECT r.amount, r.round_trip FROM transportation_requests r
     WHERE r.transport_mode = 'hired' AND r.amount > 0 AND r.job_status <> 'cancelled' AND r.created_at >= now() - interval '365 days'
       AND ((r.pickup_location_id = p_pickup AND r.dropoff_location_id = p_dropoff) OR (r.pickup_location_id = p_dropoff AND r.dropoff_location_id = p_pickup))
  )
  SELECT jsonb_build_object(
    'round_trips', (SELECT count(*) FROM j WHERE round_trip),
    'one_ways', (SELECT count(*) FROM j WHERE NOT round_trip),
    'usual', CASE WHEN (SELECT count(*) FROM j WHERE round_trip) >= 2
                  THEN round((SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY amount) FROM j WHERE round_trip)::numeric / 50) * 50
                  WHEN (SELECT count(*) FROM j WHERE NOT round_trip) >= 1
                  THEN round((SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY amount) FROM j WHERE NOT round_trip)::numeric * 2 / 50) * 50 END,
    'basis', CASE WHEN (SELECT count(*) FROM j WHERE round_trip) >= 2 THEN 'past round trips on this route'
                  WHEN (SELECT count(*) FROM j WHERE NOT round_trip) >= 1 THEN 'twice the usual one-way price, until there are round trips to learn from' END)
   WHERE auth.uid() IS NOT NULL;
$f$;
REVOKE ALL ON FUNCTION public.transport_round_trip_usual(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transport_round_trip_usual(uuid, uuid) TO authenticated;

-- Book the way back: a new trip the other way, linked to this one.
CREATE OR REPLACE FUNCTION public.transport_book_return(p_job uuid, p_date date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE j transportation_requests; v_id uuid;
BEGIN
  SELECT * INTO j FROM transportation_requests WHERE id = p_job;
  IF j.id IS NULL THEN RAISE EXCEPTION 'Trip not found'; END IF;
  IF NOT (can_manage_drivers() OR fleet_can_see_all() OR j.requested_by_id = auth.uid()) THEN RAISE EXCEPTION 'Only whoever booked it or logistics can book the return'; END IF;
  IF p_date IS NULL OR p_date < j.requested_date THEN RAISE EXCEPTION 'The return comes on or after the trip'; END IF;
  IF EXISTS (SELECT 1 FROM transportation_requests WHERE return_of_id = j.id AND job_status <> 'cancelled') THEN
    RAISE EXCEPTION 'The return is already booked';
  END IF;
  INSERT INTO transportation_requests (request_name, job_type, transport_mode, job_status, priority, project_id,
    pickup_location_id, pickup_location_text, dropoff_location_id, dropoff_location_text, requested_date, expected_delivery_date,
    hired_vehicle_class, cargo_size_estimate, requested_by_id, created_via, requested, return_of_id, notes)
  VALUES ('Return: ' || COALESCE(j.request_name, 'trip'), j.job_type, j.transport_mode, 'requested', j.priority, j.project_id,
    j.dropoff_location_id, j.dropoff_location_text, j.pickup_location_id, j.pickup_location_text, p_date, p_date,
    j.hired_vehicle_class, j.cargo_size_estimate, auth.uid(), 'app', true, j.id, 'The way back for ' || COALESCE(j.request_name, 'a trip'))
  RETURNING id INTO v_id;
  RETURN v_id;
END $f$;
REVOKE ALL ON FUNCTION public.transport_book_return(uuid, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.transport_book_return(uuid, date) TO authenticated;

-- ── Vehicle log: where each vehicle was last seen ────────────────────────
CREATE OR REPLACE FUNCTION public.fleet_last_seen()
RETURNS TABLE(vehicle_id uuid, vehicle text, driver text, status text, energy_type text, at timestamptz, lat double precision, lng double precision,
              place text, on_trip boolean, trip_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT v.id, v.name, btrim(st.employee_name), v.status, v.energy_type, p.at, p.latitude, p.longitude,
         COALESCE(l.location_name, 'Near ' || p.area_name, CASE WHEN p.kind = 'start' THEN r.pickup_location_text ELSE r.dropoff_location_text END),
         p.kind = 'start' AND r.job_status = 'in_progress', r.request_name
    FROM vehicles v
    LEFT JOIN staff st ON st.id = v.assigned_driver_id
    LEFT JOIN LATERAL (SELECT t.* FROM transport_trip_points t WHERE t.vehicle_id = v.id AND t.latitude IS NOT NULL ORDER BY t.at DESC LIMIT 1) p ON true
    LEFT JOIN locations l ON l.id = p.place_id
    LEFT JOIN transportation_requests r ON r.id = p.request_id
   WHERE auth.uid() IS NOT NULL AND v.active AND (fleet_can_see_all() OR v.assigned_driver_id = current_staff_id())
   ORDER BY v.name;
$f$;
REVOKE ALL ON FUNCTION public.fleet_last_seen() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fleet_last_seen() TO authenticated;

-- ── E-bikes: a missing end battery from the next reading ─────────────────
-- The vehicle log's end battery: as given, else the vehicle's next reading
-- after the trip when it's no higher than the start (so no charge came in
-- between). fleet_reconcile reads the log, so battery on trips and km per
-- charge count these too.
CREATE OR REPLACE FUNCTION public.fleet_vehicle_log(p_from date, p_to date)
 RETURNS TABLE(request_id uuid, vehicle_id uuid, vehicle text, driver text, name text, purpose text, job_type text, status text, via text, project_name text, started_at timestamp with time zone, ended_at timestamp with time zone, start_place text, start_lat double precision, start_lng double precision, start_odometer numeric, end_place text, end_lat double precision, end_lng double precision, end_odometer numeric, km numeric, line_km numeric, located boolean, energy_type text, start_charge numeric, end_charge numeric)
 LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $function$
  SELECT r.id, r.vehicle_id, v.name, btrim(st.employee_name), r.request_name, r.trip_purpose, r.job_type, r.job_status,
         CASE WHEN r.created_via = 'trip_log' THEN 'driver' ELSE 'requested' END, btrim(p.project_name),
         COALESCE(s.at, r.started_at), COALESCE(e.at, r.completed_at),
         COALESCE(sl.location_name, r.pickup_location_text, 'Near ' || s.area_name), s.latitude, s.longitude, s.odometer_km,
         COALESCE(el.location_name, r.dropoff_location_text, 'Near ' || e.area_name), e.latitude, e.longitude, e.odometer_km,
         e.odometer_km - s.odometer_km,
         CASE WHEN s.latitude IS NOT NULL AND e.latitude IS NOT NULL THEN round(att_distance_m(s.latitude, s.longitude, e.latitude, e.longitude) / 1000.0, 1) END,
         s.request_id IS NOT NULL,
         v.energy_type, s.charge_percent,
         COALESCE(e.charge_percent, CASE WHEN nx.pct <= s.charge_percent THEN nx.pct END)
    FROM transportation_requests r
    JOIN vehicles v ON v.id = r.vehicle_id
    LEFT JOIN staff st ON st.id = r.assigned_staff_id
    LEFT JOIN projects p ON p.id = r.project_id
    LEFT JOIN transport_trip_points s ON s.request_id = r.id AND s.kind = 'start'
    LEFT JOIN transport_trip_points e ON e.request_id = r.id AND e.kind = 'end'
    LEFT JOIN locations sl ON sl.id = s.place_id
    LEFT JOIN locations el ON el.id = e.place_id
    LEFT JOIN LATERAL (
      SELECT l.charge_percent AS pct FROM vehicle_energy_log l
       WHERE v.energy_type = 'electric' AND e.charge_percent IS NULL AND s.charge_percent IS NOT NULL AND r.job_status = 'completed'
         AND l.vehicle_id = r.vehicle_id AND l.energy_type = 'electric' AND l.charge_percent IS NOT NULL
         AND l.transportation_request_id IS DISTINCT FROM r.id
         AND l.reading_at > COALESCE(e.at, s.at)
       ORDER BY l.reading_at, l.created_at LIMIT 1) nx ON true
   WHERE auth.uid() IS NOT NULL AND r.transport_mode = 'own_fleet' AND r.job_status <> 'cancelled'
     AND (COALESCE(s.at, r.started_at, r.completed_at, r.created_at) AT TIME ZONE 'Africa/Addis_Ababa')::date BETWEEN p_from AND p_to
     AND (fleet_can_see_all() OR v.assigned_driver_id = current_staff_id() OR r.assigned_staff_id = current_staff_id())
   ORDER BY v.name, COALESCE(s.at, r.started_at, r.completed_at, r.created_at);
$function$;

-- Which trips' end battery came from the next reading, so the log can say so.
CREATE OR REPLACE FUNCTION public.fleet_battery_ends_estimated(p_from date, p_to date)
RETURNS TABLE(request_id uuid) LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT lg.request_id FROM fleet_vehicle_log(p_from, p_to) lg
   WHERE lg.energy_type = 'electric' AND lg.end_charge IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM transport_trip_points e WHERE e.request_id = lg.request_id AND e.kind = 'end' AND e.charge_percent IS NOT NULL);
$f$;
REVOKE ALL ON FUNCTION public.fleet_battery_ends_estimated(date, date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fleet_battery_ends_estimated(date, date) TO authenticated;
