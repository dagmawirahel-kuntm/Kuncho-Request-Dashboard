-- 638: Vehicles we rent.
--
-- The Dodai electric bike is rented but sat in the fleet like our own, with
-- no rent recorded, so it looked free to run. A rental keeps who owns it, the
-- rent, how often it is paid and until when. Each time rent is due, a payment
-- request goes to finance by itself (three days ahead when paid at the start
-- of a period, on the last day when paid at the end). One period, one
-- request. Rent counts in the vehicle's monthly cost, spread over the days
-- it covers. It sits in Vehicles & Fuel, which overhead sharing (592)
-- already spreads over the projects.

CREATE TABLE IF NOT EXISTS public.vehicle_rentals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  owner_vendor_id uuid REFERENCES public.vendors(id),
  owner_staff_id uuid REFERENCES public.staff(id),
  owner_name text,
  owner_account text,
  rate_etb numeric NOT NULL CHECK (rate_etb > 0),
  rate_per text NOT NULL CHECK (rate_per IN ('day', 'week', 'month')),
  pay_every text NOT NULL CHECK (pay_every IN ('1 week', '2 weeks', '1 month', '3 months', '6 months', '1 year')),
  pay_when text NOT NULL DEFAULT 'start' CHECK (pay_when IN ('start', 'end')),
  vat text NOT NULL DEFAULT 'none' CHECK (vat IN ('none', 'included', 'added')),
  starts_on date NOT NULL,
  paid_through date,                 -- already paid up to here before it was recorded
  anchor_on date NOT NULL,           -- the periods are counted from here
  ends_on date,
  returned_on date,
  return_note text,
  deposit_etb numeric CHECK (deposit_etb >= 0),
  deposit_back_on date,
  agreement_url text,
  agreement_name text,
  notes text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(owner_vendor_id, owner_staff_id, owner_name) = 1),
  CHECK (ends_on >= starts_on),
  CHECK (rate_per <> 'month' OR pay_every NOT IN ('1 week', '2 weeks'))
);
CREATE UNIQUE INDEX IF NOT EXISTS vehicle_rentals_one_open ON public.vehicle_rentals(vehicle_id) WHERE returned_on IS NULL;
CREATE INDEX IF NOT EXISTS vehicle_rentals_vehicle_idx ON public.vehicle_rentals(vehicle_id);

CREATE TABLE IF NOT EXISTS public.vehicle_rent_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rental_id uuid NOT NULL REFERENCES public.vehicle_rentals(id) ON DELETE CASCADE,
  from_on date NOT NULL,
  to_on date NOT NULL,
  full_to date NOT NULL,             -- where the period would end if the rental didn't stop in it
  amount numeric NOT NULL,
  expense_id uuid REFERENCES public.expenses(id) ON DELETE SET NULL,
  skipped_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rental_id, from_on),
  CHECK (to_on >= from_on)
);
CREATE INDEX IF NOT EXISTS vehicle_rent_periods_expense_idx ON public.vehicle_rent_periods(expense_id);
ALTER TABLE public.vehicle_rentals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_rent_periods ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.vehicle_rentals, public.vehicle_rent_periods FROM anon, authenticated;

INSERT INTO public.notification_kinds (kind, grp, label, description, default_priority, sort_order)
SELECT 'transport.rental', 'Transport', 'Rented vehicles', 'A rental is about to end, or a deposit has not come back', 'normal',
       coalesce((SELECT max(sort_order) FROM notification_kinds WHERE grp = 'Transport'), 0) + 1
 WHERE NOT EXISTS (SELECT 1 FROM notification_kinds WHERE kind = 'transport.rental');

-- ── The arithmetic ───────────────────────────────────────────────────
-- A part of a month is its share of the days; a VAT to add is 15%.
CREATE OR REPLACE FUNCTION public.vehicle_rent_amount(r vehicle_rentals, p_from date, p_to date, p_full_to date) RETURNS numeric
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT round((CASE r.rate_per
      WHEN 'day' THEN r.rate_etb * (p_to - p_from + 1)
      WHEN 'week' THEN r.rate_etb * (p_to - p_from + 1) / 7
      ELSE r.rate_etb * (extract(year FROM r.pay_every::interval) * 12 + extract(month FROM r.pay_every::interval))::numeric * (p_to - p_from + 1) / (p_full_to - p_from + 1) END)
    * CASE WHEN r.vat = 'added' THEN 1.15 ELSE 1 END, 2)
$$;

-- The periods still to be asked for: all that are due, then the next one.
CREATE OR REPLACE FUNCTION public.vehicle_rent_plan(r vehicle_rentals)
RETURNS TABLE (from_on date, to_on date, full_to date, amount numeric, raise_on date, due boolean)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH k AS (
    SELECT (r.anchor_on + n * r.pay_every::interval)::date AS f, (r.anchor_on + (n + 1) * r.pay_every::interval)::date - 1 AS t
      FROM generate_series(0, 1000) n
  ), s AS (
    SELECT k.f, least(k.t, r.ends_on, r.returned_on) AS t, k.t AS full_t
      FROM k
     WHERE k.f > coalesce((SELECT max(p.to_on) FROM vehicle_rent_periods p WHERE p.rental_id = r.id), r.anchor_on - 1)
       AND k.f <= least(coalesce(r.ends_on, 'infinity'::date), coalesce(r.returned_on, 'infinity'::date))
  ), d AS (
    SELECT s.*, CASE r.pay_when WHEN 'start' THEN s.f - 3 ELSE s.t END AS ask FROM s
  ), n AS (
    SELECT d.*, count(*) FILTER (WHERE d.ask > addis_today()) OVER (ORDER BY d.f) AS later FROM d
  )
  SELECT n.f, n.t, n.full_t, vehicle_rent_amount(r, n.f, n.t, n.full_t), n.ask, n.ask <= addis_today() FROM n WHERE n.later <= 1 ORDER BY n.f
$$;

-- ── The payment requests ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.vehicle_rent_text(p_vehicle uuid, p_from date, p_to date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT 'Rent of ' || v.name || ', ' || to_char(p_from, 'FMDD Mon YYYY') || CASE WHEN p_to > p_from THEN ' to ' || to_char(p_to, 'FMDD Mon YYYY') ELSE '' END FROM vehicles v WHERE v.id = p_vehicle
$$;

CREATE OR REPLACE FUNCTION public.vehicle_rent_ask(p_period uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r vehicle_rentals%ROWTYPE; p vehicle_rent_periods%ROWTYPE; v_id uuid;
BEGIN
  SELECT * INTO p FROM vehicle_rent_periods WHERE id = p_period;
  SELECT * INTO r FROM vehicle_rentals WHERE id = p.rental_id;
  INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, category_id, vehicle_id, vendor_id, paid_to_staff_id, vendors_name,
                        vendors_bank_account, purchaser_user_id, requested, vat_included, plain_reason, notes)
  VALUES ('general', vehicle_rent_text(r.vehicle_id, p.from_on, p.to_on), p.amount, CASE r.pay_when WHEN 'start' THEN p.from_on ELSE p.to_on END,
          (SELECT id FROM projects WHERE is_internal AND btrim(project_name) = 'Vehicles & Fuel' ORDER BY created_at LIMIT 1), expense_category_named('Equipment Rental'),
          r.vehicle_id, r.owner_vendor_id, r.owner_staff_id, r.owner_name, r.owner_account, r.created_by, true, r.vat <> 'none', 'Vehicle rent',
          'Made by itself from the rental: ETB ' || to_char(r.rate_etb, 'FM999,999,990.##') || ' a ' || r.rate_per
            || CASE r.vat WHEN 'added' THEN ' plus 15% VAT' WHEN 'included' THEN ', VAT included' ELSE '' END || ', ' || (p.to_on - p.from_on + 1) || ' days.')
  RETURNING id INTO v_id;
  UPDATE vehicle_rent_periods SET expense_id = v_id WHERE id = p.id;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION public.vehicle_rent_raise(p_rental uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r vehicle_rentals%ROWTYPE; x record; v_id uuid; n int := 0;
BEGIN
  SELECT * INTO r FROM vehicle_rentals WHERE id = p_rental FOR UPDATE;
  IF NOT FOUND THEN RETURN 0; END IF;
  FOR x IN SELECT * FROM vehicle_rent_plan(r) WHERE due LOOP
    INSERT INTO vehicle_rent_periods (rental_id, from_on, to_on, full_to, amount) VALUES (r.id, x.from_on, x.to_on, x.full_to, x.amount)
    ON CONFLICT (rental_id, from_on) DO NOTHING RETURNING id INTO v_id;
    IF v_id IS NOT NULL THEN PERFORM vehicle_rent_ask(v_id); n := n + 1; END IF;
  END LOOP;
  RETURN n;
END $$;

-- It stops on p_last: what finance hasn't approved is cut to the days used.
CREATE OR REPLACE FUNCTION public.vehicle_rent_trim(p_rental uuid, p_last date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r vehicle_rentals%ROWTYPE; p vehicle_rent_periods%ROWTYPE; e expenses%ROWTYPE; v_amount numeric;
BEGIN
  SELECT * INTO r FROM vehicle_rentals WHERE id = p_rental;
  FOR p IN SELECT * FROM vehicle_rent_periods WHERE rental_id = p_rental AND to_on > p_last LOOP
    SELECT * INTO e FROM expenses WHERE id = p.expense_id;
    CONTINUE WHEN maint_pay_state(e) IN ('approved', 'sent', 'paid');
    IF p.from_on > p_last THEN
      UPDATE expenses SET is_archived = true, notes = concat_ws(E'\n', notes, 'Not owed: the rental stopped on ' || to_char(p_last, 'FMDD Mon YYYY')) WHERE id = p.expense_id;
      DELETE FROM vehicle_rent_periods WHERE id = p.id;
    ELSE
      v_amount := vehicle_rent_amount(r, p.from_on, p_last, p.full_to);
      UPDATE vehicle_rent_periods SET to_on = p_last, amount = v_amount WHERE id = p.id;
      UPDATE expenses SET amount_etb = v_amount, item_service_description = vehicle_rent_text(r.vehicle_id, p.from_on, p_last),
             date = least(date, p_last), notes = concat_ws(E'\n', notes, 'Cut to ' || (p_last - p.from_on + 1) || ' days: the rental stopped on ' || to_char(p_last, 'FMDD Mon YYYY')) WHERE id = p.expense_id;
    END IF;
  END LOOP;
END $$;

-- ── What people do ───────────────────────────────────────────────────
-- The rental as it would be saved. p: id or vehicle_id, owner {vendor_id, staff_id, payee_name}, account, rate, per, every, when, vat,
-- starts_on, paid_through, ends_on, deposit, agreement {url, name}, notes
CREATE OR REPLACE FUNCTION public.vehicle_rental_read(p jsonb) RETURNS vehicle_rentals
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r vehicle_rentals%ROWTYPE; v_last vehicle_rent_periods%ROWTYPE; v_every text;
BEGIN
  IF NOT can_manage_fleet() THEN RAISE EXCEPTION 'The fleet''s managers and finance keep the rentals'; END IF;
  IF NULLIF(p->>'id', '') IS NOT NULL THEN
    SELECT * INTO r FROM vehicle_rentals WHERE id = (p->>'id')::uuid;
    IF NOT FOUND THEN RAISE EXCEPTION 'Rental not found'; END IF;
    IF r.returned_on IS NOT NULL THEN RAISE EXCEPTION 'It has gone back, so this rental is closed'; END IF;
    SELECT * INTO v_last FROM vehicle_rent_periods WHERE rental_id = r.id ORDER BY from_on DESC LIMIT 1;
  ELSE
    r.vehicle_id := NULLIF(p->>'vehicle_id', '')::uuid;
  END IF;
  v_every := r.pay_every;
  r.owner_vendor_id := NULLIF(p->'owner'->>'vendor_id', '')::uuid;
  r.owner_staff_id := CASE WHEN r.owner_vendor_id IS NULL THEN NULLIF(p->'owner'->>'staff_id', '')::uuid END;
  r.owner_name := CASE WHEN r.owner_vendor_id IS NULL AND r.owner_staff_id IS NULL THEN NULLIF(btrim(p->'owner'->>'payee_name'), '') END;
  r.owner_account := NULLIF(btrim(p->>'account'), '');
  r.rate_etb := round(NULLIF(p->>'rate', '')::numeric, 2); r.rate_per := p->>'per'; r.pay_every := p->>'every';
  r.pay_when := coalesce(p->>'when', 'start'); r.vat := coalesce(p->>'vat', 'none');
  r.ends_on := NULLIF(p->>'ends_on', '')::date; r.deposit_etb := NULLIF(p->>'deposit', '')::numeric;
  r.agreement_url := NULLIF(p->'agreement'->>'url', ''); r.agreement_name := NULLIF(p->'agreement'->>'name', ''); r.notes := NULLIF(btrim(p->>'notes'), '');
  IF coalesce(r.rate_etb, 0) <= 0 THEN RAISE EXCEPTION 'Enter the rent'; END IF;
  IF v_last.id IS NULL THEN
    r.starts_on := NULLIF(p->>'starts_on', '')::date; r.paid_through := NULLIF(p->>'paid_through', '')::date;
    IF r.starts_on IS NULL THEN RAISE EXCEPTION 'Enter the day the rental started'; END IF;
    IF r.paid_through < r.starts_on THEN RAISE EXCEPTION 'It can''t be paid up to a day before it started'; END IF;
    r.anchor_on := coalesce(r.paid_through + 1, r.starts_on);
  ELSIF r.pay_every <> v_every OR v_last.to_on < v_last.full_to THEN
    r.anchor_on := v_last.to_on + 1;    -- the periods go on from the last one asked for
  END IF;
  IF r.ends_on < r.starts_on THEN RAISE EXCEPTION 'It can''t end before it started'; END IF;
  IF r.rate_per = 'month' AND r.pay_every IN ('1 week', '2 weeks') THEN RAISE EXCEPTION 'A monthly rent is paid every month or longer'; END IF;
  RETURN r;
END $$;

-- What saving would ask for now, and what comes next.
CREATE OR REPLACE FUNCTION public.vehicle_rental_preview(p jsonb) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('now', coalesce(jsonb_agg(jsonb_build_object('from', x.from_on, 'to', x.to_on, 'amount', x.amount) ORDER BY x.from_on) FILTER (WHERE x.due), '[]'::jsonb),
           'next', (jsonb_agg(jsonb_build_object('from', x.from_on, 'to', x.to_on, 'amount', x.amount, 'ask_on', x.raise_on)) FILTER (WHERE NOT x.due))->0)
    FROM vehicle_rent_plan(vehicle_rental_read(p)) x
$$;

CREATE OR REPLACE FUNCTION public.vehicle_rental_save(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r vehicle_rentals%ROWTYPE; v vehicles%ROWTYPE; n int;
BEGIN
  PERFORM 1 FROM vehicle_rentals WHERE id = NULLIF(p->>'id', '')::uuid FOR UPDATE;
  r := vehicle_rental_read(p);
  SELECT * INTO v FROM vehicles WHERE id = r.vehicle_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Vehicle not found'; END IF;
  IF num_nonnulls(r.owner_vendor_id, r.owner_staff_id, r.owner_name) <> 1 THEN RAISE EXCEPTION 'Say who the rent is paid to'; END IF;
  IF r.id IS NULL THEN
    IF v.fixed_asset_id IS NOT NULL THEN RAISE EXCEPTION '% is on our fixed asset register, so it is ours, not rented', v.name; END IF;
    IF EXISTS (SELECT 1 FROM vehicle_rentals WHERE vehicle_id = v.id AND returned_on IS NULL) THEN RAISE EXCEPTION '% already has a rental', v.name; END IF;
    r.id := gen_random_uuid(); r.created_by := auth.uid(); r.created_at := now(); r.updated_at := now();
    INSERT INTO vehicle_rentals SELECT r.*;
    IF NOT v.active THEN UPDATE vehicles SET active = true, status = 'available' WHERE id = v.id; END IF;
  ELSE
    UPDATE vehicle_rentals SET owner_vendor_id = r.owner_vendor_id, owner_staff_id = r.owner_staff_id, owner_name = r.owner_name, owner_account = r.owner_account,
           rate_etb = r.rate_etb, rate_per = r.rate_per, pay_every = r.pay_every, pay_when = r.pay_when, vat = r.vat, starts_on = r.starts_on, paid_through = r.paid_through,
           anchor_on = r.anchor_on, ends_on = r.ends_on, deposit_etb = r.deposit_etb, agreement_url = r.agreement_url, agreement_name = r.agreement_name, notes = r.notes,
           updated_at = now() WHERE id = r.id;
    IF r.ends_on IS NOT NULL THEN PERFORM vehicle_rent_trim(r.id, r.ends_on); END IF;
  END IF;
  n := vehicle_rent_raise(r.id);
  RETURN jsonb_build_object('id', r.id, 'asked', n);
END $$;

-- One period, before finance approves it. p: skip (why it isn't owed) or amount, staff_id (who paid it already), receipt {url, name}
CREATE OR REPLACE FUNCTION public.vehicle_rent_change(p_period uuid, p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d vehicle_rent_periods%ROWTYPE; r vehicle_rentals%ROWTYPE; e expenses%ROWTYPE; v_state text; v_skip text := NULLIF(btrim(p->>'skip'), '');
  v_amount numeric := round(NULLIF(p->>'amount', '')::numeric, 2); v_staff uuid := NULLIF(p->>'staff_id', '')::uuid;
BEGIN
  IF NOT can_manage_fleet() THEN RAISE EXCEPTION 'The fleet''s managers and finance keep the rentals'; END IF;
  SELECT * INTO d FROM vehicle_rent_periods WHERE id = p_period FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rent period not found'; END IF;
  SELECT * INTO r FROM vehicle_rentals WHERE id = d.rental_id;
  SELECT * INTO e FROM expenses WHERE id = d.expense_id FOR UPDATE;
  v_state := maint_pay_state(e);
  IF v_state IN ('approved', 'sent', 'paid') THEN RAISE EXCEPTION 'Finance has already approved this one. Ask them to change it'; END IF;
  IF v_skip IS NOT NULL THEN
    UPDATE expenses SET is_archived = true, notes = concat_ws(E'\n', notes, 'Not owed: ' || v_skip) WHERE id = e.id;
    UPDATE vehicle_rent_periods SET skipped_reason = v_skip WHERE id = d.id;
    RETURN;
  END IF;
  IF v_amount <= 0 THEN RAISE EXCEPTION 'Enter the amount, or say why it isn''t owed'; END IF;
  UPDATE vehicle_rent_periods SET skipped_reason = NULL, amount = coalesce(v_amount, amount) WHERE id = d.id;
  -- Taken off, or removed by finance: ask again.
  IF v_state IS NULL THEN e.id := vehicle_rent_ask(d.id); END IF;
  UPDATE expenses SET amount_etb = coalesce(v_amount, amount_etb),
         vendor_id = CASE WHEN v_staff IS NULL THEN r.owner_vendor_id END, paid_to_staff_id = coalesce(v_staff, r.owner_staff_id),
         vendors_name = CASE WHEN v_staff IS NULL THEN r.owner_name END, vendors_bank_account = CASE WHEN v_staff IS NULL THEN r.owner_account END,
         receipt_url = coalesce(NULLIF(p->'receipt'->>'url', ''), receipt_url), receipt_name = coalesce(NULLIF(p->'receipt'->>'name', ''), receipt_name),
         approval_status = 'pending' WHERE id = e.id;
END $$;

CREATE OR REPLACE FUNCTION public.vehicle_rental_return(p_rental uuid, p_on date, p_note text, p_deposit_back boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r vehicle_rentals%ROWTYPE;
BEGIN
  IF NOT can_manage_fleet() THEN RAISE EXCEPTION 'The fleet''s managers and finance keep the rentals'; END IF;
  SELECT * INTO r FROM vehicle_rentals WHERE id = p_rental AND returned_on IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Rental not found, or already given back'; END IF;
  IF p_on IS NULL OR p_on < r.starts_on OR p_on > addis_today() THEN RAISE EXCEPTION 'The day it went back must be between the day the rental started and today'; END IF;
  IF EXISTS (SELECT 1 FROM transportation_requests WHERE vehicle_id = r.vehicle_id AND job_status IN ('assigned', 'in_progress')) THEN
    RAISE EXCEPTION 'It still has a transport job open: finish the job or give it another vehicle first';
  END IF;
  -- Kept past the agreed end: those days are owed too.
  UPDATE vehicle_rentals SET returned_on = p_on, ends_on = CASE WHEN ends_on < p_on THEN p_on ELSE ends_on END,
         anchor_on = coalesce((SELECT max(to_on) + 1 FROM vehicle_rent_periods WHERE rental_id = r.id HAVING bool_or(to_on = r.ends_on AND to_on < full_to)), anchor_on),
         return_note = NULLIF(btrim(p_note), ''), deposit_back_on = CASE WHEN p_deposit_back AND deposit_etb > 0 THEN p_on END, updated_at = now() WHERE id = r.id;
  PERFORM vehicle_rent_trim(r.id, p_on);
  PERFORM vehicle_rent_raise(r.id);
  UPDATE vehicles SET active = false, status = 'offline' WHERE id = r.vehicle_id;
END $$;

CREATE OR REPLACE FUNCTION public.vehicle_rental_deposit_back(p_rental uuid, p_on date) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_manage_fleet() THEN RAISE EXCEPTION 'The fleet''s managers and finance keep the rentals'; END IF;
  IF p_on IS NULL OR p_on > addis_today() THEN RAISE EXCEPTION 'Enter the day the deposit came back'; END IF;
  UPDATE vehicle_rentals SET deposit_back_on = p_on, updated_at = now() WHERE id = p_rental AND deposit_etb > 0;
END $$;

-- Written down by mistake. Once finance approved any rent it is given back instead.
CREATE OR REPLACE FUNCTION public.vehicle_rental_remove(p_rental uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_manage_fleet() THEN RAISE EXCEPTION 'The fleet''s managers and finance keep the rentals'; END IF;
  PERFORM 1 FROM vehicle_rentals WHERE id = p_rental FOR UPDATE;
  IF EXISTS (SELECT 1 FROM vehicle_rent_periods p JOIN expenses e ON e.id = p.expense_id WHERE p.rental_id = p_rental AND maint_pay_state(e) IN ('approved', 'sent', 'paid')) THEN
    RAISE EXCEPTION 'Finance has approved rent on it, so it can''t be removed. Record that it went back instead';
  END IF;
  UPDATE expenses SET is_archived = true, notes = concat_ws(E'\n', notes, 'The rental was removed') WHERE id IN (SELECT expense_id FROM vehicle_rent_periods WHERE rental_id = p_rental);
  DELETE FROM vehicle_rentals WHERE id = p_rental;
END $$;

-- ── Reading ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.vehicle_rentals_list(p_vehicle uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'vehicle_id', r.vehicle_id, 'vehicle', v.name,
           'owner', coalesce(d.vendor_name, s.employee_name, r.owner_name), 'owner_vendor_id', r.owner_vendor_id, 'owner_staff_id', r.owner_staff_id, 'owner_name', r.owner_name,
           'phone', d.phone_contact, 'account', r.owner_account, 'rate', r.rate_etb, 'per', r.rate_per, 'every', r.pay_every, 'when', r.pay_when, 'vat', r.vat,
           'starts_on', r.starts_on, 'paid_through', r.paid_through, 'ends_on', r.ends_on, 'returned_on', r.returned_on, 'return_note', r.return_note,
           'deposit', r.deposit_etb, 'deposit_back_on', r.deposit_back_on, 'agreement_url', r.agreement_url, 'agreement_name', r.agreement_name, 'notes', r.notes,
           'next', (SELECT jsonb_build_object('from', x.from_on, 'to', x.to_on, 'amount', x.amount, 'ask_on', x.raise_on) FROM vehicle_rent_plan(r) x ORDER BY x.from_on LIMIT 1),
           'paid_after_return', (SELECT round(sum(e.amount_etb * (p.to_on - greatest(r.returned_on, p.from_on - 1)) / (p.to_on - p.from_on + 1)), 2)
                                   FROM vehicle_rent_periods p JOIN expenses e ON e.id = p.expense_id
                                  WHERE p.rental_id = r.id AND p.to_on > r.returned_on AND maint_pay_state(e) IN ('approved', 'sent', 'paid')),
           'periods', (SELECT coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'from', p.from_on, 'to', p.to_on, 'amount', coalesce(e.amount_etb, p.amount),
                                'skipped', p.skipped_reason, 'expense_id', CASE WHEN maint_pay_state(e) IS NOT NULL THEN e.id END, 'code', e.expense_code, 'state', maint_pay_state(e),
                                'reason', e.rejection_reason, 'paid_back_to', CASE WHEN e.paid_to_staff_id IS DISTINCT FROM r.owner_staff_id THEN q.employee_name END) ORDER BY p.from_on DESC), '[]'::jsonb)
                         FROM vehicle_rent_periods p LEFT JOIN expenses e ON e.id = p.expense_id LEFT JOIN staff q ON q.id = e.paid_to_staff_id WHERE p.rental_id = r.id))
           ORDER BY r.returned_on IS NOT NULL, r.starts_on DESC), '[]'::jsonb)
    FROM vehicle_rentals r JOIN vehicles v ON v.id = r.vehicle_id LEFT JOIN vendors d ON d.id = r.owner_vendor_id LEFT JOIN staff s ON s.id = r.owner_staff_id
   WHERE can_manage_fleet() AND (p_vehicle IS NULL OR r.vehicle_id = p_vehicle)
$$;

-- On the payment: the rental it is for.
CREATE OR REPLACE FUNCTION public.vehicle_rent_source(p_expense uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_build_object('vehicle_id', v.id, 'vehicle', v.name, 'owner', coalesce(d.vendor_name, s.employee_name, r.owner_name), 'account', r.owner_account,
           'from', p.from_on, 'to', p.to_on, 'rate', r.rate_etb, 'per', r.rate_per, 'vat', r.vat, 'agreement_url', r.agreement_url, 'returned_on', r.returned_on,
           'before', (SELECT jsonb_build_object('n', count(*), 'total', coalesce(sum(e.amount_etb), 0)) FROM vehicle_rent_periods o JOIN expenses e ON e.id = o.expense_id
                       WHERE o.rental_id = r.id AND o.id <> p.id AND maint_pay_state(e) = 'paid'))
    FROM vehicle_rent_periods p JOIN vehicle_rentals r ON r.id = p.rental_id JOIN vehicles v ON v.id = r.vehicle_id
    LEFT JOIN vendors d ON d.id = r.owner_vendor_id LEFT JOIN staff s ON s.id = r.owner_staff_id
   WHERE p.expense_id = p_expense AND can_manage_fleet()
$$;

-- Rent by month, each payment spread over the days it covers.
CREATE OR REPLACE FUNCTION public.vehicle_rent_months() RETURNS TABLE (vehicle_id uuid, month date, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT r.vehicle_id, m::date, round(sum(e.amount_etb * (least(p.to_on, (m + interval '1 month')::date - 1) - greatest(p.from_on, m::date) + 1) / (p.to_on - p.from_on + 1)), 2)
    FROM vehicle_rent_periods p JOIN vehicle_rentals r ON r.id = p.rental_id JOIN expenses e ON e.id = p.expense_id
   CROSS JOIN LATERAL generate_series(date_trunc('month', p.from_on::timestamp), date_trunc('month', least(p.to_on, addis_today())::timestamp), interval '1 month') m
   WHERE can_manage_fleet() AND coalesce(maint_pay_state(e), 'rejected') <> 'rejected'
   GROUP BY 1, 2
$$;

CREATE OR REPLACE VIEW public.v_vehicle_month_costs WITH (security_invoker = true) AS
WITH c AS (
  SELECT vehicle_id, date_trunc('month', date::timestamptz)::date AS month, amount_etb AS fuel_etb, fuel_liters, 0::numeric AS repairs_etb, 0::numeric AS penalties_etb,
         0::numeric AS papers_etb, 0 AS trips, 0::numeric AS rent_etb
    FROM expenses WHERE expense_type = 'fuel' AND vehicle_id IS NOT NULL AND COALESCE(approval_status::text, '') <> 'rejected'
  UNION ALL
  SELECT vehicle_id, date_trunc('month', COALESCE(completed_at, created_at))::date, 0, 0, COALESCE(actual_cost, 0), 0, 0, 0, 0
    FROM vehicle_maintenance_requests WHERE status = 'completed'
  UNION ALL
  SELECT vehicle_id, date_trunc('month', penalty_date::timestamptz)::date, 0, 0, 0, amount, 0, 0, 0 FROM vehicle_penalties
  UNION ALL
  SELECT vehicle_id, date_trunc('month', COALESCE(issued_on, created_at::date)::timestamptz)::date, 0, 0, 0, 0, COALESCE(cost_etb, 0), 0, 0
    FROM vehicle_documents WHERE vehicle_id IS NOT NULL AND cost_etb > 0
  UNION ALL
  SELECT vehicle_id, date_trunc('month', COALESCE(completed_at, created_at))::date, 0, 0, 0, 0, 0, 1, 0
    FROM transportation_requests WHERE vehicle_id IS NOT NULL AND job_status = 'completed'
  UNION ALL
  SELECT vehicle_id, month, 0, 0, 0, 0, 0, 0, amount FROM vehicle_rent_months()
)
SELECT vehicle_id, month, sum(fuel_etb) AS fuel_etb, sum(fuel_liters) AS fuel_liters, sum(repairs_etb) AS repairs_etb, sum(penalties_etb) AS penalties_etb,
       sum(papers_etb) AS papers_etb, sum(fuel_etb + repairs_etb + penalties_etb + papers_etb + rent_etb) AS total_etb, sum(trips)::integer AS trips, sum(rent_etb) AS rent_etb
  FROM c GROUP BY vehicle_id, month;

-- ── Every morning ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.vehicle_rent_daily() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; n int := 0; v_users uuid[]; v_days int;
BEGIN
  SELECT coalesce(array_agg(id), '{}') INTO v_users FROM user_profiles WHERE account_status = 'active' AND (role::text = 'logistics_officer' OR is_logistics_officer);
  FOR r IN SELECT x.*, v.name AS vehicle FROM vehicle_rentals x JOIN vehicles v ON v.id = x.vehicle_id LOOP
    BEGIN
      n := n + vehicle_rent_raise(r.id);
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'rent of % not asked for: %', r.vehicle, SQLERRM;
    END;
    IF r.returned_on IS NULL AND r.ends_on IS NOT NULL THEN
      v_days := r.ends_on - addis_today();
      IF v_days IN (14, 3, 0) OR (v_days < 0 AND v_days % 7 = 0) THEN
        PERFORM notify(ARRAY(SELECT DISTINCT u FROM unnest(v_users || r.created_by) u WHERE u IS NOT NULL), 'transport.rental',
          CASE WHEN v_days > 0 THEN 'The rental of ' || r.vehicle || ' ends in ' || v_days || ' days' WHEN v_days = 0 THEN 'The rental of ' || r.vehicle || ' ends today'
               ELSE 'The rental of ' || r.vehicle || ' ended ' || -v_days || ' days ago' END,
          'Give it back, or change the end date to keep it. No rent is asked for after the end date.', '/logistics/vehicles/' || r.vehicle_id, 'vehicle', r.vehicle_id, 'normal',
          'rental.end:' || r.id || ':' || r.ends_on || ':' || v_days, '{}'::jsonb, false);
      END IF;
    ELSIF r.returned_on IS NOT NULL AND r.deposit_etb > 0 AND r.deposit_back_on IS NULL AND addis_today() > r.returned_on AND (addis_today() - r.returned_on) % 7 = 0 THEN
      PERFORM notify(ARRAY(SELECT DISTINCT u FROM unnest(v_users || r.created_by) u WHERE u IS NOT NULL), 'transport.rental',
        'The deposit for ' || r.vehicle || ' has not come back', 'ETB ' || to_char(r.deposit_etb, 'FM999,999,990') || ', given back on ' || to_char(r.returned_on, 'FMDD Mon'),
        '/logistics/vehicles/' || r.vehicle_id, 'vehicle', r.vehicle_id, 'normal', 'rental.deposit:' || r.id || ':' || addis_today(), '{}'::jsonb, false);
    END IF;
  END LOOP;
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION public.vehicle_rent_amount(vehicle_rentals, date, date, date), public.vehicle_rent_plan(vehicle_rentals), public.vehicle_rent_text(uuid, date, date),
  public.vehicle_rent_ask(uuid), public.vehicle_rent_raise(uuid), public.vehicle_rent_trim(uuid, date), public.vehicle_rental_read(jsonb), public.vehicle_rent_daily() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.vehicle_rental_preview(jsonb), public.vehicle_rental_save(jsonb), public.vehicle_rent_change(uuid, jsonb), public.vehicle_rental_return(uuid, date, text, boolean),
  public.vehicle_rental_deposit_back(uuid, date), public.vehicle_rental_remove(uuid), public.vehicle_rentals_list(uuid), public.vehicle_rent_source(uuid), public.vehicle_rent_months() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.vehicle_rental_preview(jsonb), public.vehicle_rental_save(jsonb), public.vehicle_rent_change(uuid, jsonb), public.vehicle_rental_return(uuid, date, text, boolean),
  public.vehicle_rental_deposit_back(uuid, date), public.vehicle_rental_remove(uuid), public.vehicle_rentals_list(uuid), public.vehicle_rent_source(uuid), public.vehicle_rent_months() TO authenticated;

SELECT cron.schedule('kuncho-vehicle-rent', '37 3 * * *', 'SELECT public.vehicle_rent_daily()');
