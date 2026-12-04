-- 565: Hired trucks, booked like a ride app.
--
-- Until now logistics phoned a driver, agreed a price and recorded it; the
-- driver never confirmed anything and 83 of 136 trips in 90 days closed with
-- no proof of delivery. Now, for a trip that needs a hired truck:
--
--   1. Fare  — fixed from the trip estimator (413) for the vehicle size,
--      editable by dispatch.
--   2. Offer — dispatch picks up to five drivers (ranked: rating, price
--      against the going rate, how often they accept, experience) and sends
--      each a private link by SMS or Telegram. The first to accept gets the
--      trip; the others' offers close. A driver may ask once for a different
--      price: up to 20% more is accepted at once, more waits for dispatch.
--   3. Trip  — the accepted driver's link becomes his trip sheet (530) with
--      steps: arrived, loaded, on the way, arrived at drop-off — each with
--      the phone's location when it allows.
--   4. Handover — the requester gets a four-digit code (in Kuncho and on
--      Telegram). The driver types it when the goods are off the truck; that
--      closes the trip ("handover_code" proof) and puts the agreed fare on
--      the cashier's pay-out list. Six wrong tries lock the code.
--   5. Rating — the requester rates the trip 1–5; it feeds the ranking.
-- Drivers still don't log in. Logistics can always confirm by phone as before.

-- ── Columns ──────────────────────────────────────────────────────────────
ALTER TABLE transportation_requests
  ADD COLUMN IF NOT EXISTS quoted_fare numeric CHECK (quoted_fare IS NULL OR quoted_fare >= 0),
  ADD COLUMN IF NOT EXISTS handover_code text CHECK (handover_code IS NULL OR handover_code ~ '^[0-9]{4}$'),
  ADD COLUMN IF NOT EXISTS handover_tries integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS driver_rating smallint CHECK (driver_rating IS NULL OR driver_rating BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rating_note text,
  ADD COLUMN IF NOT EXISTS rated_by uuid,
  ADD COLUMN IF NOT EXISTS rated_at timestamptz;

CREATE TABLE IF NOT EXISTS transport_offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES transportation_requests(id) ON DELETE CASCADE,
  driver_id uuid NOT NULL REFERENCES transport_drivers(id) ON DELETE CASCADE,
  token uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  round integer NOT NULL DEFAULT 1,
  fare numeric NOT NULL CHECK (fare > 0),
  counter_fare numeric CHECK (counter_fare IS NULL OR counter_fare > 0),
  status text NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'accepted', 'declined', 'countered', 'lost', 'refused')),
  sent_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  seen_at timestamptz,
  responded_at timestamptz,
  created_by uuid DEFAULT auth.uid(),
  UNIQUE (job_id, driver_id)
);
CREATE INDEX IF NOT EXISTS idx_transport_offers_job ON transport_offers (job_id);
CREATE INDEX IF NOT EXISTS idx_transport_offers_driver ON transport_offers (driver_id);
ALTER TABLE transport_offers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS offers_read ON transport_offers;
CREATE POLICY offers_read ON transport_offers FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM transportation_requests r WHERE r.id = job_id));
GRANT SELECT ON transport_offers TO authenticated;

-- The trip's steps, told by the driver, with where he was.
ALTER TABLE transport_job_events
  ADD COLUMN IF NOT EXISTS lat double precision,
  ADD COLUMN IF NOT EXISTS lng double precision,
  ADD COLUMN IF NOT EXISTS accuracy_m numeric,
  ADD COLUMN IF NOT EXISTS driver_id uuid REFERENCES transport_drivers(id) ON DELETE SET NULL;
ALTER TABLE transport_job_events DROP CONSTRAINT IF EXISTS transport_job_events_kind_check;
ALTER TABLE transport_job_events ADD CONSTRAINT transport_job_events_kind_check CHECK (kind IN (
  'called', 'picked_up', 'delivered', 'sheet_sent', 'note',
  'offered', 'accepted', 'declined', 'countered', 'arrived_pickup', 'loaded', 'on_the_way', 'arrived_dropoff', 'handover', 'rated'));

-- The vehicle size a job needs: as set, or from the load size.
CREATE OR REPLACE FUNCTION public.transport_job_class(t transportation_requests)
 RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT COALESCE(t.hired_vehicle_class, CASE t.cargo_size_estimate WHEN 'light' THEN 'lada' WHEN 'medium' THEN 'toyota_carryon' WHEN 'heavy' THEN 'isuzu' END)
$f$;

-- ── The fare ─────────────────────────────────────────────────────────────
-- Runs as the caller, as the estimator does.
CREATE OR REPLACE FUNCTION public.dispatch_quote(p_job uuid, p_class text DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path TO 'public'
AS $f$
DECLARE t transportation_requests; e jsonb; o jsonb; v_class text;
BEGIN
  SELECT * INTO t FROM transportation_requests WHERE id = p_job;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
  v_class := COALESCE(p_class, transport_job_class(t));
  e := transport_trip_estimate(NULL, t.pickup_location_id, COALESCE(t.dropoff_location_id, (SELECT location_id FROM projects WHERE id = t.project_id)));
  SELECT x INTO o FROM jsonb_array_elements(e->'options') x WHERE x->>'option' = v_class LIMIT 1;
  RETURN jsonb_build_object('class', v_class, 'km', e->'km', 'estimate', o->'estimate', 'low', o->'low', 'high', o->'high',
    'confidence', o->'confidence', 'jobs', o->'jobs', 'quoted', t.quoted_fare,
    'options', (SELECT jsonb_agg(jsonb_build_object('option', x->>'option', 'estimate', x->'estimate')) FROM jsonb_array_elements(e->'options') x));
END $f$;

-- ── Who to offer it to ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.dispatch_candidates(p_job uuid, p_class text DEFAULT NULL)
 RETURNS TABLE(driver_id uuid, name text, phone text, plate text, vehicle_class text, payout_method text, trips integer, last_trip date,
   price_ratio numeric, driver_estimate numeric, rating numeric, ratings integer, offers integer, accepted integer, declined integer,
   busy boolean, already_offered boolean, score numeric, tier text)
 LANGUAGE sql STABLE SET search_path TO 'public'
AS $f$
  WITH j AS (SELECT t.*, COALESCE(p_class, transport_job_class(t)) AS cls FROM transportation_requests t WHERE t.id = p_job),
  e AS (SELECT transport_trip_estimate(NULL, j.pickup_location_id, COALESCE(j.dropoff_location_id, (SELECT location_id FROM projects WHERE id = j.project_id))) AS est FROM j),
  r AS (SELECT (x->>'driver_id')::uuid AS id, (x->>'ratio')::numeric AS ratio, (x->>'estimate')::numeric AS est
          FROM e, jsonb_array_elements(e.est->'drivers') x),
  rt AS (SELECT hired_driver_id AS id, avg(driver_rating) AS avg, count(*) AS n FROM transportation_requests
          WHERE driver_rating IS NOT NULL AND hired_driver_id IS NOT NULL GROUP BY 1),
  off AS (SELECT o.driver_id AS id, count(*) AS n, count(*) FILTER (WHERE o.status = 'accepted') AS acc,
                 count(*) FILTER (WHERE o.status = 'declined') AS dec FROM transport_offers o GROUP BY 1),
  c AS (
    SELECT d.id, d.full_name, d.phone, d.plate_number, d.vehicle_class, d.payout_method, d.trips::int AS trips, d.last_trip::date AS last_trip,
           r.ratio, r.est, round(rt.avg, 1) AS rating, COALESCE(rt.n, 0)::int AS ratings,
           COALESCE(off.n, 0)::int AS offers, COALESCE(off.acc, 0)::int AS acc, COALESCE(off.dec, 0)::int AS dec,
           EXISTS (SELECT 1 FROM transportation_requests b WHERE b.hired_driver_id = d.id AND b.job_status IN ('assigned', 'in_progress') AND b.id <> p_job) AS busy,
           EXISTS (SELECT 1 FROM transport_offers o WHERE o.job_id = p_job AND o.driver_id = d.id) AS offered,
           0.35 * COALESCE(rt.avg, 4) / 5
           + 0.30 * CASE WHEN r.ratio IS NULL THEN 0.6 ELSE LEAST(1, GREATEST(0, 1.5 - r.ratio)) END
           + 0.20 * CASE WHEN COALESCE(off.n, 0) >= 2 THEN off.acc::numeric / off.n ELSE 0.7 END
           + 0.15 * LEAST(1, COALESCE(d.trips, 0) / 10.0)
           + CASE WHEN d.phone IS NOT NULL THEN 0.05 ELSE 0 END AS raw
      FROM v_transport_drivers d CROSS JOIN j
      LEFT JOIN r ON r.id = d.id LEFT JOIN rt ON rt.id = d.id LEFT JOIN off ON off.id = d.id
     WHERE d.is_active AND NOT COALESCE(d.is_blocked, false)
       AND (j.cls IS NULL OR d.vehicle_class IS NULL OR d.vehicle_class = j.cls))
  SELECT c.id, c.full_name, c.phone, c.plate_number, c.vehicle_class, c.payout_method, c.trips, c.last_trip,
         round(c.ratio, 2), round(c.est), c.rating, c.ratings, c.offers, c.acc, c.dec, c.busy, c.offered,
         round(c.raw - CASE WHEN c.busy THEN 0.2 ELSE 0 END, 3),
         CASE WHEN c.raw >= 0.75 AND c.trips >= 3 THEN 'A' WHEN c.raw >= 0.6 THEN 'B' ELSE 'C' END
    FROM c
   WHERE can_manage_drivers()
   ORDER BY c.offered, c.raw - CASE WHEN c.busy THEN 0.2 ELSE 0 END DESC, c.trips DESC;
$f$;

-- ── Send the offers ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.dispatch_send_offers(p_job uuid, p_fare numeric, p_drivers uuid[], p_class text DEFAULT NULL)
 RETURNS TABLE(offer_id uuid, driver_id uuid, name text, phone text, token uuid)
 LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
#variable_conflict use_column
DECLARE t transportation_requests; v_round int;
BEGIN
  t := dispatch_job_open(p_job);
  IF t.hired_driver_id IS NOT NULL THEN RAISE EXCEPTION 'This trip already has a driver'; END IF;
  IF t.transport_mode = 'own_fleet' AND t.vehicle_id IS NOT NULL THEN RAISE EXCEPTION 'This trip is on our own vehicle'; END IF;
  IF p_fare IS NULL OR p_fare <= 0 THEN RAISE EXCEPTION 'Set the fare'; END IF;
  IF COALESCE(cardinality(p_drivers), 0) = 0 OR cardinality(p_drivers) > 5 THEN RAISE EXCEPTION 'Offer it to one to five drivers at a time'; END IF;
  IF EXISTS (SELECT 1 FROM transport_drivers d WHERE d.id = ANY(p_drivers) AND (COALESCE(d.is_blocked, false) OR NOT d.is_active)) THEN
    RAISE EXCEPTION 'One of these drivers is blocked or inactive';
  END IF;
  SELECT COALESCE(max(o.round), 0) + 1 INTO v_round FROM transport_offers o WHERE o.job_id = p_job;
  UPDATE transportation_requests
     SET quoted_fare = p_fare, transport_mode = 'hired',
         hired_vehicle_class = COALESCE(p_class, hired_vehicle_class, transport_job_class(t))
   WHERE id = p_job;
  INSERT INTO transport_offers (job_id, driver_id, round, fare)
  SELECT p_job, x, v_round, p_fare FROM unnest(p_drivers) x
  ON CONFLICT (job_id, driver_id) DO UPDATE SET fare = EXCLUDED.fare, round = EXCLUDED.round, status = 'offered',
     sent_at = now(), expires_at = now() + interval '10 minutes', responded_at = NULL, counter_fare = NULL
   WHERE transport_offers.status IN ('declined', 'lost', 'refused', 'offered');
  INSERT INTO transport_job_events (job_id, kind, note)
  VALUES (p_job, 'offered', format('Round %s, %s ETB: %s', v_round, p_fare,
    (SELECT string_agg(d.full_name, ', ') FROM transport_drivers d WHERE d.id = ANY(p_drivers))));
  RETURN QUERY SELECT o.id, o.driver_id, d.full_name, d.phone, o.token
    FROM transport_offers o JOIN transport_drivers d ON d.id = o.driver_id
   WHERE o.job_id = p_job AND o.driver_id = ANY(p_drivers);
END $f$;

-- ── Giving the trip to a driver ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.transport_offer_award(p_offer uuid, p_fare numeric)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE o transport_offers; t transportation_requests; d transport_drivers;
BEGIN
  SELECT * INTO o FROM transport_offers WHERE id = p_offer FOR UPDATE;
  SELECT * INTO t FROM transportation_requests WHERE id = o.job_id FOR UPDATE;
  SELECT * INTO d FROM transport_drivers WHERE id = o.driver_id;
  IF t.job_status IN ('cancelled', 'completed') OR (t.hired_driver_id IS NOT NULL AND t.hired_driver_id <> o.driver_id) THEN
    UPDATE transport_offers SET status = 'lost' WHERE id = o.id AND status IN ('offered', 'countered');
    RETURN jsonb_build_object('result', 'taken');
  END IF;
  UPDATE transportation_requests
     SET hired_driver_id = o.driver_id, amount = p_fare, quoted_fare = COALESCE(quoted_fare, o.fare), transport_mode = 'hired',
         hired_vehicle_class = COALESCE(hired_vehicle_class, d.vehicle_class),
         job_status = CASE WHEN job_status = 'requested' THEN 'assigned' ELSE job_status END,
         sheet_token = COALESCE(sheet_token, gen_random_uuid()), sheet_sent_at = COALESCE(sheet_sent_at, now()),
         handover_code = COALESCE(handover_code, lpad(floor(random() * 10000)::int::text, 4, '0')), handover_tries = 0
   WHERE id = t.id
   RETURNING * INTO t;
  UPDATE transport_offers SET status = 'accepted', responded_at = now(),
         counter_fare = CASE WHEN p_fare <> fare THEN p_fare ELSE counter_fare END
   WHERE id = o.id;
  UPDATE transport_offers SET status = 'lost' WHERE job_id = o.job_id AND id <> o.id AND status IN ('offered', 'countered');
  INSERT INTO transport_job_events (job_id, kind, note, driver_id)
  VALUES (t.id, 'accepted', format('%s took it for %s ETB', d.full_name, p_fare), d.id);
  IF t.requested_by_id IS NOT NULL THEN
    PERFORM notify(ARRAY[t.requested_by_id], 'trip.update', 'Truck arranged — handover code ' || t.handover_code,
      concat_ws(' · ', d.full_name, d.plate_number, p_fare || ' ETB') || '. Give the code to the driver only when the goods are off the truck.',
      '/transportation/' || t.id || '/edit', 'transportation_request', t.id, NULL, 'trip.award:' || t.id, '{}'::jsonb, true);
  END IF;
  RETURN jsonb_build_object('result', 'accepted', 'trip_token', t.sheet_token);
END $f$;
REVOKE EXECUTE ON FUNCTION public.transport_offer_award(uuid, numeric) FROM PUBLIC, anon, authenticated;

-- ── The driver's offer link (no sign-in) ─────────────────────────────────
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
                         FROM v_bundle_line_receipts r WHERE r.bundle_id = t.sourcing_bundle_id AND r.outstanding > 0), '[]'::jsonb))
    INTO v
    FROM transport_drivers d
    LEFT JOIN projects p ON p.id = t.project_id
    LEFT JOIN locations pl ON pl.id = t.pickup_location_id
    LEFT JOIN locations dl ON dl.id = COALESCE(t.dropoff_location_id, p.location_id)
    LEFT JOIN vendors v2 ON v2.id = t.vendor_id
   WHERE d.id = o.driver_id;
  RETURN v;
END $f$;

CREATE OR REPLACE FUNCTION public.driver_offer_respond(p_token uuid, p_answer text, p_counter numeric DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE o transport_offers; t transportation_requests;
BEGIN
  SELECT * INTO o FROM transport_offers WHERE token = p_token FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This offer link is not valid'; END IF;
  SELECT * INTO t FROM transportation_requests WHERE id = o.job_id FOR UPDATE;
  IF t.hired_driver_id = o.driver_id THEN RETURN jsonb_build_object('result', 'accepted', 'trip_token', t.sheet_token); END IF;
  IF t.job_status IN ('cancelled', 'completed') OR t.hired_driver_id IS NOT NULL THEN
    UPDATE transport_offers SET status = 'lost' WHERE id = o.id AND status IN ('offered', 'countered');
    RETURN jsonb_build_object('result', 'taken');
  END IF;
  IF o.status NOT IN ('offered', 'countered') THEN RETURN jsonb_build_object('result', o.status); END IF;

  IF p_answer = 'decline' THEN
    UPDATE transport_offers SET status = 'declined', responded_at = now() WHERE id = o.id;
    INSERT INTO transport_job_events (job_id, kind, note, driver_id)
    VALUES (t.id, 'declined', (SELECT full_name FROM transport_drivers WHERE id = o.driver_id) || ' said no', o.driver_id);
    RETURN jsonb_build_object('result', 'declined');
  ELSIF p_answer = 'counter' THEN
    IF o.counter_fare IS NOT NULL OR o.status = 'countered' THEN RAISE EXCEPTION 'You can ask for a different price once'; END IF;
    IF p_counter IS NULL OR p_counter <= 0 THEN RAISE EXCEPTION 'Enter your price'; END IF;
    IF p_counter <= o.fare * 1.2 THEN RETURN transport_offer_award(o.id, round(p_counter)); END IF;
    UPDATE transport_offers SET status = 'countered', counter_fare = round(p_counter), responded_at = now() WHERE id = o.id;
    INSERT INTO transport_job_events (job_id, kind, note, driver_id)
    VALUES (t.id, 'countered', format('%s asks %s ETB (offered %s)', (SELECT full_name FROM transport_drivers WHERE id = o.driver_id), round(p_counter), o.fare), o.driver_id);
    RETURN jsonb_build_object('result', 'countered');
  ELSIF p_answer = 'accept' THEN
    IF o.status = 'countered' THEN RETURN jsonb_build_object('result', 'countered'); END IF;
    RETURN transport_offer_award(o.id, o.fare);
  END IF;
  RAISE EXCEPTION 'Unknown answer';
END $f$;

-- Dispatch answers a price asked for above 20% more.
CREATE OR REPLACE FUNCTION public.dispatch_counter_decide(p_offer uuid, p_accept boolean)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE o transport_offers;
BEGIN
  IF NOT can_manage_drivers() THEN RAISE EXCEPTION 'Only logistics, procurement or management run the dispatch board'; END IF;
  SELECT * INTO o FROM transport_offers WHERE id = p_offer FOR UPDATE;
  IF NOT FOUND OR o.status <> 'countered' THEN RAISE EXCEPTION 'There is no price to answer'; END IF;
  IF p_accept THEN RETURN transport_offer_award(o.id, o.counter_fare); END IF;
  UPDATE transport_offers SET status = 'refused' WHERE id = o.id;
  INSERT INTO transport_job_events (job_id, kind, note) VALUES (o.job_id, 'note', format('Asked price %s ETB refused', o.counter_fare));
  RETURN jsonb_build_object('result', 'refused');
END $f$;

-- ── The trip link: steps and the handover code ───────────────────────────
CREATE OR REPLACE FUNCTION public.driver_trip_step(p_token uuid, p_step text, p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL, p_accuracy numeric DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE t transportation_requests;
BEGIN
  SELECT * INTO t FROM transportation_requests WHERE sheet_token = p_token FOR UPDATE;
  IF NOT FOUND OR t.job_status NOT IN ('assigned', 'in_progress') OR t.hired_driver_id IS NULL THEN
    RAISE EXCEPTION 'This trip is not open any more';
  END IF;
  IF p_step NOT IN ('arrived_pickup', 'loaded', 'on_the_way', 'arrived_dropoff') THEN RAISE EXCEPTION 'Unknown step'; END IF;
  IF NOT EXISTS (SELECT 1 FROM transport_job_events WHERE job_id = t.id AND kind = p_step) THEN
    INSERT INTO transport_job_events (job_id, kind, lat, lng, accuracy_m, driver_id) VALUES (t.id, p_step, p_lat, p_lng, p_accuracy, t.hired_driver_id);
    IF p_step IN ('loaded', 'on_the_way', 'arrived_dropoff') AND t.job_status = 'assigned' THEN
      UPDATE transportation_requests SET job_status = 'in_progress' WHERE id = t.id;
    END IF;
  END IF;
  RETURN jsonb_build_object('ok', true);
END $f$;

CREATE OR REPLACE FUNCTION public.driver_trip_handover(p_token uuid, p_code text, p_lat double precision DEFAULT NULL,
  p_lng double precision DEFAULT NULL, p_accuracy numeric DEFAULT NULL)
 RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE t transportation_requests;
BEGIN
  SELECT * INTO t FROM transportation_requests WHERE sheet_token = p_token FOR UPDATE;
  IF NOT FOUND OR t.job_status NOT IN ('assigned', 'in_progress') OR t.hired_driver_id IS NULL OR t.handover_code IS NULL THEN
    RAISE EXCEPTION 'This trip is not open any more';
  END IF;
  IF t.handover_tries >= 6 THEN RETURN jsonb_build_object('ok', false, 'locked', true); END IF;
  IF btrim(COALESCE(p_code, '')) <> t.handover_code THEN
    UPDATE transportation_requests SET handover_tries = handover_tries + 1 WHERE id = t.id;
    RETURN jsonb_build_object('ok', false, 'left', 5 - t.handover_tries);
  END IF;
  INSERT INTO transport_job_events (job_id, kind, lat, lng, accuracy_m, driver_id) VALUES (t.id, 'handover', p_lat, p_lng, p_accuracy, t.hired_driver_id);
  PERFORM set_config('kuncho.delivery_proof', 'handover_code', true);
  UPDATE transportation_requests SET job_status = 'completed' WHERE id = t.id;
  RETURN jsonb_build_object('ok', true, 'fare', t.amount);
END $f$;

-- The trip sheet (530) now also carries the fare, how he's paid, and the steps.
DO $m$
DECLARE v_old text := pg_get_functiondef('public.driver_trip_sheet(uuid)'::regprocedure); v_new text;
BEGIN
  v_new := replace(v_old,
    '''office'', jsonb_build_object(''name'', COALESCE(su.full_name, ru.full_name),',
    '''hired'', t.hired_driver_id IS NOT NULL,
    ''fare'', CASE WHEN t.hired_driver_id IS NOT NULL THEN t.amount END,
    ''payout'', CASE WHEN d.id IS NOT NULL THEN trip_payout_label(d.payout_method, d.bank_name, d.account_number, d.account_name) END,
    ''needs_code'', t.hired_driver_id IS NOT NULL AND t.handover_code IS NOT NULL AND t.job_status IN (''assigned'', ''in_progress''),
    ''code_locked'', t.handover_tries >= 6,
    ''steps'', COALESCE((SELECT jsonb_object_agg(ev.kind, ev.created_at) FROM transport_job_events ev
                         WHERE ev.job_id = t.id AND ev.kind IN (''arrived_pickup'', ''loaded'', ''on_the_way'', ''arrived_dropoff'', ''handover'')), ''{}''::jsonb),
    ''office'', jsonb_build_object(''name'', COALESCE(su.full_name, ru.full_name),');
  IF v_new = v_old THEN RAISE EXCEPTION 'driver_trip_sheet: anchor not found'; END IF;
  EXECUTE v_new;
END $m$;

-- ── Rating ───────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.transport_rate_trip(p_job uuid, p_stars integer, p_note text DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE t transportation_requests;
BEGIN
  SELECT * INTO t FROM transportation_requests WHERE id = p_job FOR UPDATE;
  IF NOT FOUND OR t.job_status <> 'completed' OR t.hired_driver_id IS NULL THEN RAISE EXCEPTION 'Only a delivered hired trip can be rated'; END IF;
  IF NOT (t.requested_by_id = auth.uid() OR (t.requested_by_staff_id IS NOT NULL AND t.requested_by_staff_id = current_staff_id())
          OR can_manage_drivers() OR (t.project_id IS NOT NULL AND manages_project(t.project_id))) THEN
    RAISE EXCEPTION 'Only whoever asked for the trip, its site manager or logistics can rate it';
  END IF;
  IF p_stars IS NULL OR p_stars NOT BETWEEN 1 AND 5 THEN RAISE EXCEPTION 'Rate it 1 to 5'; END IF;
  UPDATE transportation_requests SET driver_rating = p_stars, rating_note = NULLIF(btrim(p_note), ''), rated_by = auth.uid(), rated_at = now() WHERE id = p_job;
  INSERT INTO transport_job_events (job_id, kind, note) VALUES (p_job, 'rated', p_stars || '★' || COALESCE(' — ' || NULLIF(btrim(p_note), ''), ''));
END $f$;

-- ── The board shows the fare, the code and the size ──────────────────────
DO $m$
DECLARE v text := pg_get_viewdef('public.v_dispatch_board'::regclass, true); v_new text;
BEGIN
  v_new := regexp_replace(v, 'bu\.full_name AS buyer_name', 'bu.full_name AS buyer_name, t.quoted_fare, t.handover_code, transport_job_class(t.*) AS vehicle_class, t.driver_rating, t.created_via');
  IF v_new = v THEN RAISE EXCEPTION 'v_dispatch_board: anchor not found'; END IF;
  EXECUTE 'CREATE OR REPLACE VIEW public.v_dispatch_board WITH (security_invoker = true) AS ' || rtrim(v_new, '; ');
END $m$;

-- ── Whoever asked on Telegram gets the code with "your truck is arranged" ─
DO $m$
DECLARE v_old text := pg_get_functiondef('public.trg_bot_trip_moved()'::regprocedure); v_new text;
BEGIN
  v_new := replace(v_old, 'ELSE bot_trip_card_text(NEW) END',
    'ELSE bot_trip_card_text(NEW) || COALESCE(E''\n🔑 Handover code: <b>'' || NEW.handover_code || ''</b> — give it to the driver only when the goods are off the truck'', '''') END');
  IF v_new = v_old THEN RAISE EXCEPTION 'trg_bot_trip_moved: anchor not found'; END IF;
  EXECUTE v_new;
END $m$;

GRANT EXECUTE ON FUNCTION public.transport_job_class(transportation_requests) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_quote(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_candidates(uuid, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_send_offers(uuid, numeric, uuid[], text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.dispatch_counter_decide(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION public.transport_rate_trip(uuid, integer, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.driver_offer(uuid) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_offer_respond(uuid, text, numeric) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_trip_step(uuid, text, double precision, double precision, numeric) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.driver_trip_handover(uuid, text, double precision, double precision, numeric) TO anon, authenticated;
