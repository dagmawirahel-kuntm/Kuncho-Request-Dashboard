-- 619: rides on Ride Plus are asked for and approved here first.
--
-- Rides were paid to Hybrid Designs as lump sums, with nothing saying who rode,
-- where, or for which project. Now:
-- * Anyone asks (ride_ask): from, to, what for, and the project or an office
--   errand. Only admin approves for now. One switch (set_ride_desk_logistics)
--   hands the desk to logistics officers once they are set up.
-- * After approval the person requests it in the RIDE app and taps "Requested in
--   RIDE"; the desk lets it through on Ride Plus and ticks that here. If Ride
--   Plus ever opens a connection, only that step changes.
-- * Getting in and out is one tap each. The phone's place is read at the tap and
--   never in between. Then the fare. Until the fare is in, that person can't ask
--   for another ride. A ride paid in cash becomes a payment back to them.
-- * A ride seen on Ride Plus that nobody asked for here goes to its rider to say
--   what it was for.
-- * The monthly bill is matched line by line (ride_bill_*); what doesn't match is
--   explained by the rider, and it is sent for payment split by project.
-- Needs 618 (expense_category_named).

CREATE TABLE IF NOT EXISTS public.ride_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  desk_roles text[] NOT NULL DEFAULT '{admin}',
  provider_vendor_id uuid REFERENCES public.vendors(id),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.ride_settings (id, provider_vendor_id)
VALUES (true, (SELECT id FROM vendors WHERE vendor_name ILIKE 'Hybrid Designs%' ORDER BY created_at LIMIT 1)) ON CONFLICT DO NOTHING;

CREATE SEQUENCE IF NOT EXISTS public.ride_code_seq;
CREATE TABLE IF NOT EXISTS public.rides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT ('RD-' || lpad(nextval('ride_code_seq')::text, 4, '0')),
  rider_user_id uuid REFERENCES public.user_profiles(id),
  rider_staff_id uuid REFERENCES public.staff(id),
  rider_name text NOT NULL,
  rider_phone text,
  from_location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  from_name text, from_lat double precision, from_lng double precision,
  to_location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  to_name text, to_lat double precision, to_lng double precision,
  project_id uuid REFERENCES public.projects(id),
  office_errand boolean NOT NULL DEFAULT false,
  why text,
  needed_at timestamptz NOT NULL DEFAULT now(),
  usual_low numeric, usual_high numeric,
  status text NOT NULL DEFAULT 'asked' CHECK (status IN ('explain', 'asked', 'approved', 'refused', 'let_through', 'riding', 'arrived', 'done', 'cancelled')),
  -- Seen on Ride Plus before anyone asked for it here.
  unasked boolean NOT NULL DEFAULT false,
  asked_at timestamptz,
  decided_at timestamptz, decided_by uuid, decided_by_name text, decision_note text,
  requested_there_at timestamptz,
  let_through_at timestamptz, let_through_by uuid, let_through_by_name text,
  got_in_at timestamptz, in_lat double precision, in_lng double precision, in_place text,
  got_out_at timestamptz, out_lat double precision, out_lng double precision, out_place text,
  -- How far from where they said they were going, in metres.
  off_m integer,
  fare numeric CHECK (fare > 0), paid_by text CHECK (paid_by IN ('company', 'cash')),
  receipt_url text, receipt_name text, fare_note text, fare_at timestamptz,
  expense_id uuid REFERENCES public.expenses(id) ON DELETE SET NULL,
  cancel_reason text,
  reminded_on date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS rides_rider_idx ON public.rides(rider_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS rides_open_idx ON public.rides(status) WHERE status NOT IN ('done', 'cancelled', 'refused');
CREATE INDEX IF NOT EXISTS rides_project_idx ON public.rides(project_id);

CREATE TABLE IF NOT EXISTS public.ride_bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  label text NOT NULL,
  month date,
  vendor_id uuid REFERENCES public.vendors(id),
  file_url text, file_name text,
  billed_total numeric,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'sent')),
  sent_at timestamptz, sent_by uuid,
  created_by uuid DEFAULT auth.uid(), created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS public.ride_bill_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bill_id uuid NOT NULL REFERENCES public.ride_bills(id) ON DELETE CASCADE,
  line_no int NOT NULL,
  ref text, rider_name text, phone text, ride_at timestamptz, has_time boolean NOT NULL DEFAULT true,
  from_text text, to_text text,
  fare numeric NOT NULL CHECK (fare > 0),
  ride_id uuid REFERENCES public.rides(id) ON DELETE SET NULL,
  state text NOT NULL DEFAULT 'explain' CHECK (state IN ('matched', 'explain', 'explained', 'left_out')),
  reason text CHECK (reason IN ('not_asked', 'fare', 'place', 'billed_before')),
  rider_user_id uuid REFERENCES public.user_profiles(id),
  project_id uuid REFERENCES public.projects(id),
  office_errand boolean NOT NULL DEFAULT false,
  note text, asked_at timestamptz, answered_by_name text, answered_at timestamptz,
  expense_id uuid REFERENCES public.expenses(id) ON DELETE SET NULL,
  UNIQUE (bill_id, line_no)
);
CREATE UNIQUE INDEX IF NOT EXISTS ride_bill_lines_ride_once ON public.ride_bill_lines(ride_id) WHERE ride_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.can_run_rides() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text = ANY ((SELECT desk_roles FROM ride_settings)::text[]), false) OR COALESCE(get_user_role()::text = 'admin', false)
$$;
CREATE OR REPLACE FUNCTION public.can_see_ride_bills() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT can_run_rides() OR COALESCE(get_user_role()::text IN ('finance', 'executive'), false)
$$;
REVOKE ALL ON FUNCTION public.can_run_rides(), public.can_see_ride_bills() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_run_rides(), public.can_see_ride_bills() TO authenticated;

ALTER TABLE public.ride_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_bills ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ride_bill_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY ride_settings_read ON public.ride_settings FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL);
CREATE POLICY rides_read ON public.rides FOR SELECT TO authenticated
  USING (rider_user_id = (SELECT auth.uid()) OR (SELECT can_see_ride_bills()) OR manages_project(project_id));
CREATE POLICY ride_bills_read ON public.ride_bills FOR SELECT TO authenticated USING ((SELECT can_see_ride_bills()));
CREATE POLICY ride_bill_lines_read ON public.ride_bill_lines FOR SELECT TO authenticated
  USING ((SELECT can_see_ride_bills()) OR rider_user_id = (SELECT auth.uid()));
REVOKE ALL ON public.ride_settings, public.rides, public.ride_bills, public.ride_bill_lines FROM anon, authenticated;
GRANT SELECT ON public.ride_settings, public.rides, public.ride_bills, public.ride_bill_lines TO authenticated;
REVOKE ALL ON SEQUENCE public.ride_code_seq FROM anon, authenticated;

INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order) VALUES
  ('ride.asked', 'Transport', 'A ride to approve', 'Someone asked for a ride and it waits for you.', 'high', 60),
  ('ride.there', 'Transport', 'A ride waiting on Ride Plus', 'An approved ride was requested in the RIDE app and waits to be let through.', 'high', 60),
  ('ride.answer', 'Transport', 'Your ride was approved or refused', NULL, 'high', 60),
  ('ride.fare', 'Transport', 'Fill in your ride''s fare', 'A ride you took has no fare yet.', 'normal', 60),
  ('ride.explain', 'Transport', 'Say what a ride was for', 'A ride in your name was never asked for here, or the bill differs.', 'high', 60)
ON CONFLICT (kind) DO NOTHING;

CREATE OR REPLACE FUNCTION public.ride_desk_users() RETURNS uuid[]
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT notify_role_users(array_append((SELECT desk_roles FROM ride_settings), 'admin'))
$$;
REVOKE ALL ON FUNCTION public.ride_desk_users() FROM PUBLIC, anon, authenticated;

-- The switch: logistics officers run the desk too, once they are set up.
CREATE OR REPLACE FUNCTION public.set_ride_desk_logistics(p_on boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF COALESCE(get_user_role()::text, '') <> 'admin' THEN RAISE EXCEPTION 'Only admin changes who approves rides'; END IF;
  UPDATE ride_settings SET desk_roles = CASE WHEN p_on THEN '{admin,logistics_officer}'::text[] ELSE '{admin}'::text[] END, updated_by = auth.uid(), updated_at = now() WHERE id;
END $$;
REVOKE ALL ON FUNCTION public.set_ride_desk_logistics(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_ride_desk_logistics(boolean) TO authenticated;

-- ── Before asking: the usual fare, and our own cars going that way ───
CREATE OR REPLACE FUNCTION public.ride_hints(p_from uuid DEFAULT NULL, p_from_lat double precision DEFAULT NULL, p_from_lng double precision DEFAULT NULL,
  p_to uuid DEFAULT NULL, p_project uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE f_lat double precision; f_lng double precision; t_lat double precision; t_lng double precision; v_low numeric; v_high numeric; v_n int; v_km numeric; v_perkm numeric;
BEGIN
  IF get_user_role() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  SELECT latitude, longitude INTO f_lat, f_lng FROM locations WHERE id = p_from;
  f_lat := COALESCE(f_lat, p_from_lat); f_lng := COALESCE(f_lng, p_from_lng);
  SELECT latitude, longitude INTO t_lat, t_lng FROM locations WHERE id = p_to;
  IF f_lat IS NOT NULL AND t_lat IS NOT NULL THEN
    v_km := haversine_km(f_lat, f_lng, t_lat, t_lng);
    -- Rides either way between about the same two places.
    SELECT min(x.fare), max(x.fare), count(*) INTO v_low, v_high, v_n FROM (
      SELECT r.fare FROM rides r
       WHERE r.status = 'done' AND r.fare IS NOT NULL AND r.from_lat IS NOT NULL AND r.to_lat IS NOT NULL
         AND ((haversine_km(r.from_lat, r.from_lng, f_lat, f_lng) < 1.2 AND haversine_km(r.to_lat, r.to_lng, t_lat, t_lng) < 1.2)
           OR (haversine_km(r.from_lat, r.from_lng, t_lat, t_lng) < 1.2 AND haversine_km(r.to_lat, r.to_lng, f_lat, f_lng) < 1.2))
       ORDER BY r.fare_at DESC LIMIT 10) x;
    IF v_n = 0 AND v_km > 1 THEN
      -- None yet: what our rides cost for each km, once there are enough of them.
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY r.fare / haversine_km(r.from_lat, r.from_lng, r.to_lat, r.to_lng)) INTO v_perkm
        FROM rides r WHERE r.status = 'done' AND r.fare IS NOT NULL AND haversine_km(r.from_lat, r.from_lng, r.to_lat, r.to_lng) > 1 HAVING count(*) >= 5;
      IF v_perkm IS NOT NULL THEN v_low := round(v_perkm * v_km * 0.8, -1); v_high := round(v_perkm * v_km * 1.2, -1); END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('low', v_low, 'high', v_high, 'rides', COALESCE(v_n, 0), 'km', v_km,
    'ours', COALESCE((SELECT jsonb_agg(z) FROM (
      SELECT t.id, COALESCE(t.request_name, 'A trip') AS name, t.job_status AS status, v.name AS vehicle, COALESCE(s.employee_name, t.driver_name) AS driver,
             COALESCE(l.location_name, t.dropoff_location_text) AS going_to
        FROM transportation_requests t LEFT JOIN vehicles v ON v.id = t.vehicle_id LEFT JOIN staff s ON s.id = t.assigned_staff_id LEFT JOIN locations l ON l.id = t.dropoff_location_id
       WHERE t.transport_mode = 'own_fleet' AND t.job_status IN ('assigned', 'in_progress') AND t.requested_date BETWEEN addis_today() - 1 AND addis_today()
         AND (t.dropoff_location_id = p_to OR (p_project IS NOT NULL AND t.project_id = p_project AND l.kind = 'site')
              OR (t_lat IS NOT NULL AND haversine_km(l.latitude, l.longitude, t_lat, t_lng) < 1.5))
       ORDER BY t.created_at DESC LIMIT 3) z), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.ride_hints(uuid, double precision, double precision, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ride_hints(uuid, double precision, double precision, uuid, uuid) TO authenticated;

-- ── Asking and deciding ──────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ride_ask(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_me uuid := auth.uid(); v_staff uuid := current_staff_id(); v_owed text; f locations%ROWTYPE; t locations%ROWTYPE; r rides%ROWTYPE;
  v_from text := NULLIF(btrim(p->>'from_name'), ''); v_to text := NULLIF(btrim(p->>'to_name'), ''); v_why text := NULLIF(btrim(p->>'why'), '');
  v_project uuid := NULLIF(p->>'project_id', '')::uuid; v_office boolean := COALESCE((p->>'office_errand')::boolean, false);
  v_phone text := NULLIF(regexp_replace(COALESCE(p->>'phone', ''), '[^0-9+]', '', 'g'), ''); v_desk boolean := can_run_rides(); h jsonb; v_closed text;
  v_name text := COALESCE((SELECT employee_name FROM staff WHERE id = v_staff), notify_user_name(v_me));
BEGIN
  IF get_user_role() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  SELECT code INTO v_owed FROM rides WHERE rider_user_id = v_me AND status IN ('explain', 'let_through', 'riding', 'arrived') ORDER BY created_at LIMIT 1;
  IF v_owed IS NOT NULL THEN RAISE EXCEPTION 'Finish % first: say what it cost, or that you didn''t take it', v_owed; END IF;
  SELECT * INTO f FROM locations WHERE id = NULLIF(p->>'from_id', '')::uuid;
  SELECT * INTO t FROM locations WHERE id = NULLIF(p->>'to_id', '')::uuid;
  IF COALESCE(f.location_name, v_from) IS NULL THEN RAISE EXCEPTION 'Where from?'; END IF;
  IF COALESCE(t.location_name, v_to) IS NULL THEN RAISE EXCEPTION 'Where to?'; END IF;
  IF f.id IS NOT NULL AND f.id = t.id THEN RAISE EXCEPTION 'From and to are the same place'; END IF;
  IF v_why IS NULL OR length(v_why) < 4 THEN RAISE EXCEPTION 'Say what the ride is for'; END IF;
  IF v_project IS NULL AND NOT v_office THEN RAISE EXCEPTION 'Pick the project, or an office errand'; END IF;
  v_closed := project_costing_closed_name(v_project);
  IF v_closed IS NOT NULL THEN RAISE EXCEPTION '%', costing_closed_refusal(v_closed, 'a ride'); END IF;
  h := ride_hints(f.id, (p->>'from_lat')::double precision, (p->>'from_lng')::double precision, t.id, v_project);

  INSERT INTO rides (rider_user_id, rider_staff_id, rider_name, rider_phone, from_location_id, from_name, from_lat, from_lng, to_location_id, to_name, to_lat, to_lng,
                     project_id, office_errand, why, needed_at, usual_low, usual_high, status, asked_at, decided_at, decided_by, decided_by_name, decision_note)
  VALUES (v_me, v_staff, COALESCE(v_name, 'Someone'), COALESCE(v_phone, (SELECT phone_number FROM staff WHERE id = v_staff)),
          f.id, COALESCE(f.location_name, v_from), COALESCE(f.latitude, (p->>'from_lat')::double precision), COALESCE(f.longitude, (p->>'from_lng')::double precision),
          t.id, COALESCE(t.location_name, v_to), t.latitude, t.longitude,
          CASE WHEN NOT v_office THEN v_project END, v_office, v_why, COALESCE(NULLIF(p->>'needed_at', '')::timestamptz, now()), (h->>'low')::numeric, (h->>'high')::numeric,
          CASE WHEN v_desk THEN 'approved' ELSE 'asked' END, now(),
          CASE WHEN v_desk THEN now() END, CASE WHEN v_desk THEN v_me END, CASE WHEN v_desk THEN v_name END, CASE WHEN v_desk THEN 'Asked for by the ride desk' END)
  RETURNING * INTO r;
  IF NOT v_desk THEN
    PERFORM notify(ride_desk_users(), 'ride.asked', 'A ride to approve',
      concat_ws(' · ', r.rider_name, r.from_name || ' to ' || r.to_name, notify_short(r.why, 80), COALESCE((SELECT btrim(project_name) FROM projects WHERE id = r.project_id), 'Office errand')),
      '/rides/desk?ride=' || r.id, 'ride', r.id, NULL, 'ride.asked:' || r.id);
  END IF;
  RETURN jsonb_build_object('id', r.id, 'code', r.code, 'status', r.status);
END $$;

CREATE OR REPLACE FUNCTION public.ride_decide(p_ride uuid, p_ok boolean, p_note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE; v_note text := NULLIF(btrim(p_note), '');
BEGIN
  IF NOT can_run_rides() THEN RAISE EXCEPTION 'Rides are approved by admin'; END IF;
  SELECT * INTO r FROM rides WHERE id = p_ride FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Ride not found'; END IF;
  IF p_ok AND r.status <> 'asked' THEN RAISE EXCEPTION '% is not waiting for approval', r.code; END IF;
  IF NOT p_ok AND r.status NOT IN ('asked', 'approved') THEN RAISE EXCEPTION '% can''t be refused now', r.code; END IF;
  IF NOT p_ok AND v_note IS NULL THEN RAISE EXCEPTION 'Say why it is refused'; END IF;
  -- One that already happened (seen on Ride Plus first) goes straight to its fare.
  UPDATE rides SET status = CASE WHEN NOT p_ok THEN 'refused' WHEN unasked THEN 'arrived' ELSE 'approved' END,
         decided_at = now(), decided_by = auth.uid(), decided_by_name = notify_user_name(auth.uid()), decision_note = v_note, updated_at = now()
   WHERE id = p_ride;
  PERFORM notify(ARRAY[r.rider_user_id], 'ride.answer', CASE WHEN p_ok THEN 'Your ride is approved' ELSE 'Your ride was refused' END,
    CASE WHEN NOT p_ok THEN r.from_name || ' to ' || r.to_name || ': ' || v_note
         WHEN r.unasked THEN r.code || ': now fill in what it cost.'
         ELSE r.from_name || ' to ' || r.to_name || '. Now request it in the RIDE app, then tap "Requested in RIDE" here.' END,
    '/rides/' || r.id, 'ride', r.id, NULL, 'ride.answer:' || r.id || ':' || p_ok);
END $$;

CREATE OR REPLACE FUNCTION public.ride_requested_there(p_ride uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE;
BEGIN
  SELECT * INTO r FROM rides WHERE id = p_ride FOR UPDATE;
  IF r.id IS NULL OR r.rider_user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'This is not your ride'; END IF;
  IF r.status = 'asked' THEN RAISE EXCEPTION 'Wait for it to be approved first'; END IF;
  IF r.status <> 'approved' THEN RETURN; END IF;
  UPDATE rides SET requested_there_at = COALESCE(requested_there_at, now()), updated_at = now() WHERE id = p_ride;
  PERFORM notify(ride_desk_users(), 'ride.there', 'Let this ride through on Ride Plus',
    concat_ws(' · ', r.rider_name, r.rider_phone, r.from_name || ' to ' || r.to_name, r.code), '/rides/desk?ride=' || r.id, 'ride', r.id, NULL, 'ride.there:' || r.id, '{}'::jsonb, true);
END $$;

CREATE OR REPLACE FUNCTION public.ride_let_through(p_ride uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE;
BEGIN
  IF NOT can_run_rides() THEN RAISE EXCEPTION 'The ride desk does this'; END IF;
  SELECT * INTO r FROM rides WHERE id = p_ride FOR UPDATE;
  IF r.status = 'asked' THEN RAISE EXCEPTION 'Approve it here first'; END IF;
  IF r.status <> 'approved' THEN RAISE EXCEPTION '% is past that step', r.code; END IF;
  UPDATE rides SET status = 'let_through', let_through_at = now(), let_through_by = auth.uid(), let_through_by_name = notify_user_name(auth.uid()), updated_at = now() WHERE id = p_ride;
  PERFORM notify(ARRAY[r.rider_user_id], 'ride.answer', 'Your ride is on its way',
    'Let through on Ride Plus. Tap "I got in" when you do.', '/rides/' || r.id, 'ride', r.id, NULL, 'ride.through:' || r.id);
END $$;

-- ── The ride itself ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ride_tap(p_ride uuid, p_what text, p_lat double precision DEFAULT NULL, p_lng double precision DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE; v_place text;
BEGIN
  SELECT * INTO r FROM rides WHERE id = p_ride FOR UPDATE;
  IF r.id IS NULL OR r.rider_user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'This is not your ride'; END IF;
  IF p_lat IS NOT NULL THEN SELECT place_name INTO v_place FROM fleet_place_at(p_lat, p_lng) WHERE distance_m <= 300; END IF;
  IF p_what = 'in' THEN
    IF r.status NOT IN ('approved', 'let_through') THEN RAISE EXCEPTION '% is not ready to start', r.code; END IF;
    UPDATE rides SET status = 'riding', got_in_at = now(), in_lat = p_lat, in_lng = p_lng, in_place = v_place,
           from_lat = COALESCE(from_lat, p_lat), from_lng = COALESCE(from_lng, p_lng), updated_at = now() WHERE id = p_ride;
  ELSIF p_what = 'out' THEN
    IF r.status <> 'riding' THEN RAISE EXCEPTION 'Tap "I got in" first'; END IF;
    UPDATE rides SET status = 'arrived', got_out_at = now(), out_lat = p_lat, out_lng = p_lng, out_place = v_place,
           off_m = CASE WHEN p_lat IS NOT NULL AND r.to_lat IS NOT NULL THEN att_distance_m(p_lat, p_lng, r.to_lat, r.to_lng) END,
           to_lat = COALESCE(to_lat, p_lat), to_lng = COALESCE(to_lng, p_lng), updated_at = now() WHERE id = p_ride;
  ELSE RAISE EXCEPTION 'Unknown tap'; END IF;
END $$;

CREATE OR REPLACE FUNCTION public.ride_finish(p_ride uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE; v_fare numeric := NULLIF(p->>'fare', '')::numeric; v_by text := p->>'paid_by'; v_exp uuid; v_code text; v_url text := NULLIF(p->>'receipt_url', '');
  v_note text := NULLIF(btrim(p->>'note'), '');
BEGIN
  SELECT * INTO r FROM rides WHERE id = p_ride FOR UPDATE;
  IF r.id IS NULL OR (r.rider_user_id IS DISTINCT FROM auth.uid() AND NOT can_run_rides()) THEN RAISE EXCEPTION 'This is not your ride'; END IF;
  IF r.status NOT IN ('approved', 'let_through', 'riding', 'arrived') THEN RAISE EXCEPTION '% can''t take a fare now', r.code; END IF;
  IF COALESCE(v_fare, 0) <= 0 THEN RAISE EXCEPTION 'What did the ride cost?'; END IF;
  IF v_by NOT IN ('company', 'cash') OR v_by IS NULL THEN RAISE EXCEPTION 'Who paid?'; END IF;
  IF v_by = 'cash' THEN
    IF v_url IS NULL AND v_note IS NULL THEN RAISE EXCEPTION 'Add the trip receipt, or say why there is none'; END IF;
    INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, category_id, paid_to_staff_id, vendors_name,
                          receipt_url, receipt_name, receipt_available, notes, purchaser_user_id, approval_status, payment_state)
    VALUES ('transportation', format('Ride %s: %s to %s · %s', r.code, r.from_name, r.to_name, r.rider_name), v_fare, addis_today(),
            COALESCE(r.project_id, bucket_for_expense_type('transportation')), expense_category_named('Transportation'), r.rider_staff_id,
            CASE WHEN r.rider_staff_id IS NULL THEN r.rider_name END, v_url, NULLIF(p->>'receipt_name', ''), CASE WHEN v_url IS NULL THEN 'No' ELSE 'Yes' END,
            concat_ws(E'\n', 'They paid the ride in cash and are paid back.', r.why, v_note), COALESCE(r.rider_user_id, auth.uid()), 'pending', 'unpaid')
    RETURNING id, expense_code INTO v_exp, v_code;
  END IF;
  UPDATE rides SET status = 'done', fare = v_fare, paid_by = v_by, receipt_url = v_url, receipt_name = NULLIF(p->>'receipt_name', ''), fare_note = v_note, fare_at = now(),
         got_out_at = COALESCE(got_out_at, now()), expense_id = v_exp, updated_at = now() WHERE id = p_ride;
  RETURN jsonb_build_object('expense_code', v_code);
END $$;

CREATE OR REPLACE FUNCTION public.ride_cancel(p_ride uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE;
BEGIN
  SELECT * INTO r FROM rides WHERE id = p_ride FOR UPDATE;
  IF r.id IS NULL OR (r.rider_user_id IS DISTINCT FROM auth.uid() AND NOT can_run_rides()) THEN RAISE EXCEPTION 'This is not your ride'; END IF;
  IF r.status IN ('done', 'cancelled', 'refused') THEN RAISE EXCEPTION '% is already closed', r.code; END IF;
  IF r.unasked AND NOT can_run_rides() THEN RAISE EXCEPTION 'This one was seen on Ride Plus. Say what it was for, or ask the ride desk to remove it'; END IF;
  IF NULLIF(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Say why it didn''t happen'; END IF;
  UPDATE rides SET status = 'cancelled', cancel_reason = btrim(p_reason), updated_at = now() WHERE id = p_ride;
END $$;

-- Seen on Ride Plus, never asked for here.
CREATE OR REPLACE FUNCTION public.ride_seen_there(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_user uuid := NULLIF(p->>'user_id', '')::uuid; v_staff uuid; v_name text; r rides%ROWTYPE;
BEGIN
  IF NOT can_run_rides() THEN RAISE EXCEPTION 'The ride desk does this'; END IF;
  SELECT u.full_name, s.id INTO v_name, v_staff FROM user_profiles u LEFT JOIN staff s ON s.user_id = u.id WHERE u.id = v_user LIMIT 1;
  IF v_name IS NULL THEN RAISE EXCEPTION 'Whose ride is it?'; END IF;
  INSERT INTO rides (rider_user_id, rider_staff_id, rider_name, rider_phone, from_name, to_name, needed_at, status, unasked)
  VALUES (v_user, v_staff, v_name, (SELECT phone_number FROM staff WHERE id = v_staff), NULLIF(btrim(p->>'from_name'), ''), NULLIF(btrim(p->>'to_name'), ''),
          COALESCE(NULLIF(p->>'at', '')::timestamptz, now()), 'explain', true)
  RETURNING * INTO r;
  PERFORM notify(ARRAY[v_user], 'ride.explain', 'You took a ride that wasn''t asked for here',
    'Say what it was for and which project. Next time ask here first, or it isn''t let through.', '/rides/' || r.id, 'ride', r.id, NULL, 'ride.explain:' || r.id, '{}'::jsonb, true);
  RETURN r.id;
END $$;

CREATE OR REPLACE FUNCTION public.ride_say_why(p_ride uuid, p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE; v_project uuid := NULLIF(p->>'project_id', '')::uuid; v_office boolean := COALESCE((p->>'office_errand')::boolean, false); v_why text := NULLIF(btrim(p->>'why'), '');
BEGIN
  SELECT * INTO r FROM rides WHERE id = p_ride FOR UPDATE;
  IF r.id IS NULL OR r.rider_user_id IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'This is not your ride'; END IF;
  IF r.status <> 'explain' THEN RAISE EXCEPTION '% was already answered', r.code; END IF;
  IF v_why IS NULL OR length(v_why) < 4 THEN RAISE EXCEPTION 'Say what the ride was for'; END IF;
  IF v_project IS NULL AND NOT v_office THEN RAISE EXCEPTION 'Pick the project, or an office errand'; END IF;
  UPDATE rides SET status = 'asked', asked_at = now(), why = v_why, project_id = CASE WHEN NOT v_office THEN v_project END, office_errand = v_office,
         from_name = COALESCE(from_name, NULLIF(btrim(p->>'from_name'), ''), 'Not said'), to_name = COALESCE(to_name, NULLIF(btrim(p->>'to_name'), ''), 'Not said'), updated_at = now()
   WHERE id = p_ride RETURNING * INTO r;
  PERFORM notify(ride_desk_users(), 'ride.asked', 'A ride explained, to approve', concat_ws(' · ', r.rider_name, r.from_name || ' to ' || r.to_name, notify_short(r.why, 80)),
    '/rides/desk?ride=' || r.id, 'ride', r.id, NULL, 'ride.asked:' || r.id);
END $$;

-- ── The monthly bill ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.ride_bill_match(p_bill uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE l ride_bill_lines%ROWTYPE; r rides%ROWTYPE; v_phone text; v_reason text; v_user uuid;
BEGIN
  IF NOT can_see_ride_bills() OR get_user_role()::text = 'executive' THEN RAISE EXCEPTION 'Finance or the ride desk matches the bill'; END IF;
  IF (SELECT status FROM ride_bills WHERE id = p_bill) IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'This bill was already sent'; END IF;
  FOR l IN SELECT * FROM ride_bill_lines WHERE bill_id = p_bill AND state = 'explain' AND ride_id IS NULL ORDER BY ride_at NULLS LAST, line_no LOOP
    -- The same trip on an earlier bill is not paid twice.
    IF EXISTS (SELECT 1 FROM ride_bill_lines o WHERE o.id <> l.id AND o.state <> 'left_out' AND (o.bill_id <> l.bill_id OR o.line_no < l.line_no)
                 AND ((l.ref IS NOT NULL AND o.ref = l.ref AND o.fare = l.fare AND o.ride_at = l.ride_at) OR (l.ref IS NULL AND l.has_time AND o.has_time AND o.ride_at = l.ride_at AND o.fare = l.fare AND COALESCE(o.phone, o.rider_name) = COALESCE(l.phone, l.rider_name)))) THEN
      UPDATE ride_bill_lines SET state = 'left_out', reason = 'billed_before' WHERE id = l.id;
      CONTINUE;
    END IF;
    v_phone := NULLIF(right(regexp_replace(COALESCE(l.phone, ''), '\D', '', 'g'), 9), '');
    v_user := NULL;
    SELECT x.* INTO r FROM rides x
     WHERE x.status NOT IN ('refused', 'cancelled', 'asked', 'explain') AND COALESCE(x.paid_by, 'company') = 'company'
       AND NOT EXISTS (SELECT 1 FROM ride_bill_lines o WHERE o.ride_id = x.id)
       AND (CASE WHEN v_phone IS NOT NULL AND x.rider_phone IS NOT NULL THEN right(regexp_replace(x.rider_phone, '\D', '', 'g'), 9) = v_phone
                 ELSE similarity(lower(COALESCE(l.rider_name, '')), lower(x.rider_name)) >= 0.45 END)
       AND CASE WHEN l.has_time THEN abs(extract(epoch FROM COALESCE(x.got_in_at, x.let_through_at, x.requested_there_at, x.needed_at) - l.ride_at)) <= 5400
                ELSE (COALESCE(x.got_in_at, x.needed_at) AT TIME ZONE 'Africa/Addis_Ababa')::date = (l.ride_at AT TIME ZONE 'Africa/Addis_Ababa')::date END
     ORDER BY CASE WHEN l.has_time THEN abs(extract(epoch FROM COALESCE(x.got_in_at, x.let_through_at, x.requested_there_at, x.needed_at) - l.ride_at)) ELSE abs(COALESCE(x.fare, l.fare) - l.fare) END
     LIMIT 1;
    IF NOT FOUND THEN
      SELECT s.user_id INTO v_user FROM staff s
       WHERE s.user_id IS NOT NULL AND ((v_phone IS NOT NULL AND right(regexp_replace(COALESCE(s.phone_number, ''), '\D', '', 'g'), 9) = v_phone)
                                        OR (l.rider_name IS NOT NULL AND similarity(lower(l.rider_name), lower(s.employee_name)) >= 0.6))
       ORDER BY (v_phone IS NOT NULL AND right(regexp_replace(COALESCE(s.phone_number, ''), '\D', '', 'g'), 9) = v_phone) DESC, similarity(lower(COALESCE(l.rider_name, '')), lower(s.employee_name)) DESC LIMIT 1;
      UPDATE ride_bill_lines SET reason = 'not_asked', rider_user_id = COALESCE(rider_user_id, v_user) WHERE id = l.id;
      CONTINUE;
    END IF;
    v_reason := CASE WHEN r.fare IS NOT NULL AND abs(r.fare - l.fare) > GREATEST(20, r.fare * 0.1) THEN 'fare' WHEN r.off_m > 1500 THEN 'place' END;
    UPDATE ride_bill_lines SET ride_id = r.id, rider_user_id = r.rider_user_id, project_id = r.project_id, office_errand = r.office_errand,
           state = CASE WHEN v_reason IS NULL THEN 'matched' ELSE 'explain' END, reason = v_reason WHERE id = l.id;
    -- The bill says what it cost when the rider never did.
    IF r.fare IS NULL THEN
      UPDATE rides SET fare = l.fare, paid_by = 'company', fare_at = now(), fare_note = 'From the Ride Plus bill', status = 'done', updated_at = now() WHERE id = r.id;
    END IF;
  END LOOP;
  RETURN (SELECT jsonb_build_object('matched', count(*) FILTER (WHERE state = 'matched'), 'explain', count(*) FILTER (WHERE state = 'explain'), 'left_out', count(*) FILTER (WHERE state = 'left_out'))
            FROM ride_bill_lines WHERE bill_id = p_bill);
END $$;

CREATE OR REPLACE FUNCTION public.ride_bill_add(p jsonb) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid := NULLIF(p->>'bill_id', '')::uuid; v_n int;
BEGIN
  IF NOT can_see_ride_bills() OR get_user_role()::text = 'executive' THEN RAISE EXCEPTION 'Finance or the ride desk adds the bill'; END IF;
  IF jsonb_array_length(COALESCE(p->'lines', '[]'::jsonb)) = 0 THEN RAISE EXCEPTION 'No rides were found in the statement'; END IF;
  IF v_id IS NULL THEN
    IF NULLIF(btrim(p->>'label'), '') IS NULL THEN RAISE EXCEPTION 'Which month is it for?'; END IF;
    INSERT INTO ride_bills (label, month, vendor_id, file_url, file_name, billed_total, created_by_name)
    VALUES (btrim(p->>'label'), NULLIF(p->>'month', '')::date, COALESCE(NULLIF(p->>'vendor_id', '')::uuid, (SELECT provider_vendor_id FROM ride_settings)),
            NULLIF(p->>'file_url', ''), NULLIF(p->>'file_name', ''), NULLIF(p->>'billed_total', '')::numeric, notify_user_name(auth.uid()))
    RETURNING id INTO v_id;
  ELSIF (SELECT status FROM ride_bills WHERE id = v_id) IS DISTINCT FROM 'open' THEN RAISE EXCEPTION 'This bill was already sent';
  END IF;
  SELECT COALESCE(max(line_no), 0) INTO v_n FROM ride_bill_lines WHERE bill_id = v_id;
  INSERT INTO ride_bill_lines (bill_id, line_no, ref, rider_name, phone, ride_at, has_time, from_text, to_text, fare)
  SELECT v_id, v_n + o::int, NULLIF(btrim(x->>'ref'), ''), NULLIF(btrim(x->>'rider_name'), ''), NULLIF(btrim(x->>'phone'), ''), NULLIF(x->>'ride_at', '')::timestamptz,
         COALESCE((x->>'has_time')::boolean, true), NULLIF(btrim(x->>'from_text'), ''), NULLIF(btrim(x->>'to_text'), ''), (x->>'fare')::numeric
    FROM jsonb_array_elements(p->'lines') WITH ORDINALITY t(x, o) WHERE COALESCE((x->>'fare')::numeric, 0) > 0;
  PERFORM ride_bill_match(v_id);
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.ride_line_ask(p_line uuid, p_user uuid DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE l ride_bill_lines%ROWTYPE; v_user uuid;
BEGIN
  IF NOT can_see_ride_bills() OR get_user_role()::text = 'executive' THEN RAISE EXCEPTION 'Finance or the ride desk asks'; END IF;
  SELECT * INTO l FROM ride_bill_lines WHERE id = p_line FOR UPDATE;
  IF l.state <> 'explain' THEN RAISE EXCEPTION 'This one needs no explaining'; END IF;
  v_user := COALESCE(p_user, l.rider_user_id);
  IF v_user IS NULL THEN RAISE EXCEPTION 'Say whose ride it was first'; END IF;
  UPDATE ride_bill_lines SET rider_user_id = v_user, asked_at = now() WHERE id = p_line;
  PERFORM notify(ARRAY[v_user], 'ride.explain', 'Say what this ride was for',
    concat_ws(' · ', to_char(l.ride_at AT TIME ZONE 'Africa/Addis_Ababa', 'DD Mon HH24:MI'), concat_ws(' to ', l.from_text, l.to_text), notify_etb(l.fare),
      CASE l.reason WHEN 'fare' THEN 'the bill differs from what you wrote' WHEN 'place' THEN 'it ended somewhere else' ELSE 'never asked for here' END),
    '/rides?line=' || l.id, 'ride_bill_line', l.id, NULL, 'ride.line:' || l.id || ':' || addis_today(), '{}'::jsonb, true);
END $$;

-- The rider, finance or the desk says what it was.
CREATE OR REPLACE FUNCTION public.ride_line_answer(p_line uuid, p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE l ride_bill_lines%ROWTYPE; v_project uuid := NULLIF(p->>'project_id', '')::uuid; v_office boolean := COALESCE((p->>'office_errand')::boolean, false); v_note text := NULLIF(btrim(p->>'note'), '');
  v_desk boolean := can_see_ride_bills() AND get_user_role()::text <> 'executive';
BEGIN
  SELECT * INTO l FROM ride_bill_lines WHERE id = p_line FOR UPDATE;
  IF l.id IS NULL OR (l.rider_user_id IS DISTINCT FROM auth.uid() AND NOT v_desk) THEN RAISE EXCEPTION 'This is not your ride'; END IF;
  IF (SELECT status FROM ride_bills WHERE id = l.bill_id) <> 'open' THEN RAISE EXCEPTION 'This bill was already sent'; END IF;
  IF COALESCE((p->>'leave_out')::boolean, false) THEN
    IF NOT v_desk THEN RAISE EXCEPTION 'Finance leaves lines out'; END IF;
    IF v_note IS NULL THEN RAISE EXCEPTION 'Say why it is not paid'; END IF;
    UPDATE ride_bill_lines SET state = 'left_out', note = v_note, answered_by_name = notify_user_name(auth.uid()), answered_at = now() WHERE id = p_line;
    RETURN;
  END IF;
  IF l.state NOT IN ('explain', 'left_out') THEN RAISE EXCEPTION 'This one needs no explaining'; END IF;
  IF v_note IS NULL OR length(v_note) < 4 THEN RAISE EXCEPTION 'Say what happened'; END IF;
  IF v_project IS NULL AND NOT v_office THEN RAISE EXCEPTION 'Pick the project, or an office errand'; END IF;
  UPDATE ride_bill_lines SET state = 'explained', project_id = CASE WHEN NOT v_office THEN v_project END, office_errand = v_office, note = v_note,
         answered_by_name = notify_user_name(auth.uid()), answered_at = now() WHERE id = p_line;
END $$;

-- One expense for each project on the bill, so each project carries its own rides.
CREATE OR REPLACE FUNCTION public.ride_bill_send(p_bill uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b ride_bills%ROWTYPE; g record; v_bucket uuid := bucket_for_expense_type('transportation'); v_id uuid; v_n int := 0; v_total numeric := 0;
BEGIN
  IF NOT can_see_ride_bills() OR get_user_role()::text = 'executive' THEN RAISE EXCEPTION 'Finance or the ride desk sends the bill'; END IF;
  SELECT * INTO b FROM ride_bills WHERE id = p_bill FOR UPDATE;
  IF b.id IS NULL THEN RAISE EXCEPTION 'Bill not found'; END IF;
  IF b.status <> 'open' THEN RAISE EXCEPTION 'This bill was already sent'; END IF;
  FOR g IN
    SELECT CASE WHEN l.state = 'explain' THEN v_bucket ELSE COALESCE(l.project_id, v_bucket) END AS project, l.state = 'explain' AS still_open, count(*) AS n, sum(l.fare) AS amount, array_agg(l.id) AS ids
      FROM ride_bill_lines l WHERE l.bill_id = p_bill AND l.state <> 'left_out' GROUP BY 1, 2 ORDER BY 2, 4 DESC
  LOOP
    INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, category_id, vendor_id, vendors_name, receipt_url, receipt_name, notes,
                          purchaser_user_id, approval_status, payment_state)
    VALUES ('transportation', format('Ride Plus %s: %s %s%s', b.label, g.n, CASE WHEN g.n = 1 THEN 'ride' ELSE 'rides' END, CASE WHEN g.still_open THEN ' still to explain' ELSE '' END), g.amount, addis_today(), g.project,
            expense_category_named('Transportation'), b.vendor_id, (SELECT vendor_name FROM vendors WHERE id = b.vendor_id), b.file_url, b.file_name,
            'From the matched Ride Plus bill, /rides/bills/' || p_bill, auth.uid(), 'pending', 'unpaid')
    RETURNING id INTO v_id;
    UPDATE ride_bill_lines SET expense_id = v_id WHERE id = ANY (g.ids);
    v_n := v_n + 1; v_total := v_total + g.amount;
  END LOOP;
  IF v_n = 0 THEN RAISE EXCEPTION 'There is nothing to pay on this bill'; END IF;
  UPDATE ride_bills SET status = 'sent', sent_at = now(), sent_by = auth.uid() WHERE id = p_bill;
  RETURN jsonb_build_object('expenses', v_n, 'total', v_total);
END $$;

CREATE OR REPLACE FUNCTION public.ride_people() RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT u.id, u.full_name FROM user_profiles u WHERE u.account_status = 'active' AND can_see_ride_bills() ORDER BY u.full_name
$$;

-- Every hour in the day: rides with no fare two hours on, and approvals nobody used.
CREATE OR REPLACE FUNCTION public.ride_nudge() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r rides%ROWTYPE;
BEGIN
  FOR r IN SELECT * FROM rides WHERE status IN ('let_through', 'riding', 'arrived') AND reminded_on IS DISTINCT FROM addis_today()
             AND COALESCE(got_out_at, got_in_at, let_through_at, decided_at) < now() - interval '2 hours' LOOP
    PERFORM notify(ARRAY[r.rider_user_id], 'ride.fare', 'What did your ride cost?', r.code || ' · ' || r.from_name || ' to ' || r.to_name || '. You can''t ask for the next one until it is filled in.',
      '/rides/' || r.id, 'ride', r.id, NULL, 'ride.fare:' || r.id || ':' || addis_today());
    UPDATE rides SET reminded_on = addis_today() WHERE id = r.id;
  END LOOP;
  UPDATE rides SET status = 'cancelled', cancel_reason = 'Approved but not taken within a day', updated_at = now()
   WHERE status = 'approved' AND GREATEST(needed_at, decided_at) < now() - interval '24 hours';
END $$;
REVOKE ALL ON FUNCTION public.ride_nudge() FROM PUBLIC, anon, authenticated;
SELECT cron.schedule('kuncho-ride-nudge', '29 5-17 * * *', 'SELECT public.ride_nudge()');

REVOKE ALL ON FUNCTION public.ride_ask(jsonb), public.ride_decide(uuid, boolean, text), public.ride_requested_there(uuid), public.ride_let_through(uuid),
  public.ride_tap(uuid, text, double precision, double precision), public.ride_finish(uuid, jsonb), public.ride_cancel(uuid, text), public.ride_seen_there(jsonb),
  public.ride_say_why(uuid, jsonb), public.ride_bill_match(uuid), public.ride_bill_add(jsonb), public.ride_line_ask(uuid, uuid), public.ride_line_answer(uuid, jsonb),
  public.ride_bill_send(uuid), public.ride_people() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.ride_ask(jsonb), public.ride_decide(uuid, boolean, text), public.ride_requested_there(uuid), public.ride_let_through(uuid),
  public.ride_tap(uuid, text, double precision, double precision), public.ride_finish(uuid, jsonb), public.ride_cancel(uuid, text), public.ride_seen_there(jsonb),
  public.ride_say_why(uuid, jsonb), public.ride_bill_match(uuid), public.ride_bill_add(jsonb), public.ride_line_ask(uuid, uuid), public.ride_line_answer(uuid, jsonb),
  public.ride_bill_send(uuid), public.ride_people() TO authenticated;
