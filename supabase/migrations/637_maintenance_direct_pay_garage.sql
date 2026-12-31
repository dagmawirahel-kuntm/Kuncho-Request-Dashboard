-- 637: Two ways to get a repair paid for without purchasing.
--
-- Many maintenance requests are a service (rewinding a motor, a turner's
-- hour) or one small part, and purchasing adds nothing to them. About 18 such
-- repairs went in as plain expenses this year, none saying which machine.
--   1. Pay directly: from a repair, a small service or part goes straight to
--      finance. Up to a limit for each repair; above it, purchasing.
--   2. The garage: tools and machines are sent out together, and the price the
--      garage gives becomes the payment request by itself. They come back one
--      by one, each closing its own repair.
-- Finance approves both like any other payment. Both count in the repair's cost.

-- ── The limit ────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.maint_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  direct_limit_etb numeric NOT NULL DEFAULT 5000 CHECK (direct_limit_etb >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  updated_by_name text
);
INSERT INTO public.maint_settings (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE public.maint_settings ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS maint_settings_read ON public.maint_settings;
CREATE POLICY maint_settings_read ON public.maint_settings FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL);
REVOKE ALL ON public.maint_settings FROM anon, authenticated;
GRANT SELECT ON public.maint_settings TO authenticated;

CREATE OR REPLACE FUNCTION public.set_maint_direct_limit(p_limit numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT coalesce(get_user_role()::text IN ('admin', 'executive', 'finance'), false) THEN RAISE EXCEPTION 'Finance sets this limit'; END IF;
  IF p_limit IS NULL OR p_limit < 0 THEN RAISE EXCEPTION 'Enter the limit, 0 to stop direct payments'; END IF;
  UPDATE maint_settings SET direct_limit_etb = round(p_limit, 2), updated_at = now(), updated_by = auth.uid(),
         updated_by_name = (SELECT full_name FROM user_profiles WHERE id = auth.uid()) WHERE id;
END $$;

-- ── What is kept ─────────────────────────────────────────────────────
-- Read through the functions below, which hide amounts from those who don't see job costs.
CREATE TABLE IF NOT EXISTS public.maint_direct_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.maint_jobs(id) ON DELETE CASCADE,
  expense_id uuid NOT NULL UNIQUE REFERENCES public.expenses(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('service', 'part')),
  what text NOT NULL,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS maint_direct_payments_job_idx ON public.maint_direct_payments(job_id);

CREATE SEQUENCE IF NOT EXISTS public.maint_garage_seq;
CREATE TABLE IF NOT EXISTS public.maint_garage_trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT ('GT-' || lpad(nextval('maint_garage_seq')::text, 4, '0')),
  vendor_id uuid REFERENCES public.vendors(id) ON DELETE SET NULL,
  garage_name text NOT NULL,
  sent_on date NOT NULL,
  due_back date,
  note text,
  sent_by uuid DEFAULT auth.uid(),
  cancelled_at timestamptz,
  cancel_reason text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS maint_garage_trips_vendor_idx ON public.maint_garage_trips(vendor_id);
CREATE TABLE IF NOT EXISTS public.maint_garage_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES public.maint_garage_trips(id) ON DELETE CASCADE,
  machine_id uuid NOT NULL REFERENCES public.maint_machines(id),
  job_id uuid NOT NULL REFERENCES public.maint_jobs(id),
  work text NOT NULL,
  price numeric CHECK (price >= 0),       -- null: the garage has not said yet; 0: no charge
  expense_id uuid REFERENCES public.expenses(id) ON DELETE SET NULL,
  back_on date,
  back_by uuid,
  fixed boolean,
  back_note text
);
CREATE INDEX IF NOT EXISTS maint_garage_items_trip_idx ON public.maint_garage_items(trip_id);
CREATE INDEX IF NOT EXISTS maint_garage_items_job_idx ON public.maint_garage_items(job_id);
CREATE INDEX IF NOT EXISTS maint_garage_items_expense_idx ON public.maint_garage_items(expense_id);
CREATE INDEX IF NOT EXISTS maint_garage_items_machine_idx ON public.maint_garage_items(machine_id);
ALTER TABLE public.maint_direct_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maint_garage_trips ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maint_garage_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.maint_direct_payments, public.maint_garage_trips, public.maint_garage_items FROM anon, authenticated;
REVOKE ALL ON SEQUENCE public.maint_garage_seq FROM anon, authenticated;

-- ── Helpers ──────────────────────────────────────────────────────────
-- Where a payment has got to; null when it no longer counts.
CREATE OR REPLACE FUNCTION public.maint_pay_state(e expenses) RETURNS text
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN e.id IS NULL OR coalesce(e.is_archived, false) OR e.payment_state = 'void' THEN NULL
              WHEN e.approval_status::text = 'rejected' THEN 'rejected'
              WHEN e.payment_state IN ('paid', 'advance') THEN 'paid'
              WHEN e.payment_state = 'sent' THEN 'sent'
              WHEN e.approval_status::text = 'finance_approved' THEN 'approved'
              WHEN e.approval_status::text = 'manager_approved' THEN 'approved'
              ELSE 'waiting' END
$$;

-- What is at a garage now: no prices, so everyone who sees the machine list sees it.
CREATE OR REPLACE FUNCTION public.maint_at_garage()
RETURNS TABLE (machine_id uuid, job_id uuid, trip_id uuid, garage text, sent_on date, due_back date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT i.machine_id, i.job_id, t.id, t.garage_name, t.sent_on, t.due_back
    FROM maint_garage_items i JOIN maint_garage_trips t ON t.id = i.trip_id
   WHERE i.back_on IS NULL AND t.cancelled_at IS NULL AND auth.uid() IS NOT NULL
$$;

-- What direct payments and garages cost each repair. A bill finance changed
-- is shared over its tools as they were priced.
CREATE OR REPLACE FUNCTION public.maint_paid_lines()
RETURNS TABLE (job_id uuid, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT d.job_id, e.amount_etb FROM maint_direct_payments d JOIN expenses e ON e.id = d.expense_id
   WHERE coalesce(maint_pay_state(e), 'rejected') <> 'rejected'
  UNION ALL
  SELECT i.job_id, round(i.price * e.amount_etb / sum(i.price) OVER (PARTITION BY i.expense_id), 2)
    FROM maint_garage_items i JOIN expenses e ON e.id = i.expense_id
   WHERE i.price > 0 AND coalesce(maint_pay_state(e), 'rejected') <> 'rejected'
$$;

-- One payment request to finance. p_mine: the person asking has paid, and is paid back.
CREATE OR REPLACE FUNCTION public.maint_make_expense(p_what text, p_amount numeric, p_project uuid, p_category text, p_vendor uuid, p_payee text,
  p_mine boolean, p_receipt jsonb, p_notes text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid; v_me uuid := current_staff_id();
BEGIN
  IF p_mine AND v_me IS NULL THEN RAISE EXCEPTION 'Your login isn''t linked to a staff record, so you can''t be paid back here. Ask HR to link it'; END IF;
  INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, category_id, vendor_id, vendors_name, paid_to_staff_id,
                        purchaser_user_id, requested, receipt_url, receipt_name, notes)
  VALUES ('general', p_what, round(p_amount, 2), addis_today(), p_project, expense_category_named(p_category),
          CASE WHEN NOT coalesce(p_mine, false) THEN p_vendor END, p_payee, CASE WHEN p_mine THEN v_me END,
          auth.uid(), true, NULLIF(p_receipt->>'url', ''), CASE WHEN NULLIF(p_receipt->>'url', '') IS NOT NULL THEN coalesce(NULLIF(p_receipt->>'name', ''), 'Receipt') END, p_notes)
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- ── 1. Pay directly ──────────────────────────────────────────────────
-- p: kind (service, part), what, amount, vendor_id, payee, paid_by_me, receipt {url, name}
CREATE OR REPLACE FUNCTION public.maint_pay_direct(p_job uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE j maint_jobs%ROWTYPE; v_machine text; v_limit numeric; v_used numeric; v_id uuid; v_code text;
  v_kind text := p->>'kind'; v_what text := NULLIF(btrim(p->>'what'), ''); v_amount numeric := round(NULLIF(p->>'amount', '')::numeric, 2);
  v_vendor uuid := NULLIF(p->>'vendor_id', '')::uuid; v_payee text := NULLIF(btrim(p->>'payee'), ''); v_mine boolean := coalesce((p->>'paid_by_me')::boolean, false);
BEGIN
  SELECT * INTO j FROM maint_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Maintenance job not found'; END IF;
  IF NOT maint_can_work(p_job) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people ask for a payment on this job'; END IF;
  IF j.status = 'cancelled' THEN RAISE EXCEPTION 'This job is cancelled: reopen it first'; END IF;
  IF v_kind IS NULL OR v_kind NOT IN ('service', 'part') THEN RAISE EXCEPTION 'Say whether it is a service or a part'; END IF;
  IF v_what IS NULL THEN RAISE EXCEPTION 'Say what is paid for'; END IF;
  IF coalesce(v_amount, 0) <= 0 THEN RAISE EXCEPTION 'Enter the amount'; END IF;
  -- The limit is for the repair, not each payment, so a big bill can't be cut into small ones.
  SELECT direct_limit_etb INTO v_limit FROM maint_settings;
  SELECT coalesce(sum(e.amount_etb), 0) INTO v_used FROM maint_direct_payments d JOIN expenses e ON e.id = d.expense_id
   WHERE d.job_id = p_job AND coalesce(maint_pay_state(e), 'rejected') <> 'rejected';
  IF v_used + v_amount > v_limit THEN
    RAISE EXCEPTION '%', CASE WHEN v_limit = 0 THEN 'Direct payments are switched off. Ask through purchasing'
      ELSE 'Direct payments go up to ETB ' || to_char(v_limit, 'FM999,999,990') || ' for one repair'
           || CASE WHEN v_used > 0 THEN ', and ETB ' || to_char(v_used, 'FM999,999,990') || ' is already asked for on this one' ELSE '' END
           || '. Ask through purchasing, or send it to a garage' END;
  END IF;
  IF v_vendor IS NOT NULL THEN SELECT vendor_name INTO v_payee FROM vendors WHERE id = v_vendor;
  ELSIF v_payee IS NOT NULL THEN SELECT id INTO v_vendor FROM vendors WHERE active AND lower(btrim(vendor_name)) = lower(v_payee) ORDER BY created_at LIMIT 1; END IF;
  IF v_payee IS NULL AND NOT v_mine THEN RAISE EXCEPTION 'Say who is paid'; END IF;
  SELECT code || ' ' || name INTO v_machine FROM maint_machines WHERE id = j.machine_id;

  v_id := maint_make_expense(left(CASE v_kind WHEN 'service' THEN 'Repair service: ' ELSE 'Repair part: ' END || v_what
            || ' (' || concat_ws(', ', coalesce(v_machine, j.title), j.code) || ')', 400),
          v_amount, coalesce(j.cost_project_id, maint_default_bucket()), CASE v_kind WHEN 'service' THEN 'Other Services' ELSE 'Workshop Overhead' END,
          v_vendor, v_payee, v_mine, p->'receipt', 'Asked for directly from maintenance job ' || j.code || ': ' || j.title);
  INSERT INTO maint_direct_payments (job_id, expense_id, kind, what) VALUES (p_job, v_id, v_kind, v_what);
  SELECT expense_code INTO v_code FROM expenses WHERE id = v_id;
  RETURN jsonb_build_object('id', v_id, 'code', v_code);
END $$;

-- Asked by mistake: taken back while finance has not approved it.
CREATE OR REPLACE FUNCTION public.maint_withdraw_payment(p_payment uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d maint_direct_payments%ROWTYPE; e expenses%ROWTYPE;
BEGIN
  SELECT * INTO d FROM maint_direct_payments WHERE id = p_payment;
  IF NOT FOUND THEN RAISE EXCEPTION 'Payment not found'; END IF;
  IF NOT (d.created_by = auth.uid() OR maint_is_manager()) THEN RAISE EXCEPTION 'Only who asked for it or a manager takes it back'; END IF;
  SELECT * INTO e FROM expenses WHERE id = d.expense_id FOR UPDATE;
  IF coalesce(maint_pay_state(e), '') NOT IN ('waiting', 'rejected') THEN RAISE EXCEPTION 'Finance has already approved it. Ask them to take it back'; END IF;
  UPDATE expenses SET is_archived = true, notes = concat_ws(E'\n', notes, 'Taken back before approval') WHERE id = e.id;
END $$;

CREATE OR REPLACE FUNCTION public.maint_job_payments(p_job uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'what', d.what, 'expense_id', e.id, 'code', e.expense_code,
           'amount', CASE WHEN can_see_job_costs() OR d.created_by = auth.uid() THEN e.amount_etb END,
           'payee', coalesce(s.employee_name, v.vendor_name, e.vendors_name), 'by_name', u.full_name, 'created_at', d.created_at,
           'state', maint_pay_state(e), 'reason', e.rejection_reason,
           'can_withdraw', maint_pay_state(e) IN ('waiting', 'rejected') AND (d.created_by = auth.uid() OR maint_is_manager())) ORDER BY d.created_at DESC), '[]'::jsonb)
    FROM maint_direct_payments d JOIN expenses e ON e.id = d.expense_id LEFT JOIN vendors v ON v.id = e.vendor_id
    LEFT JOIN staff s ON s.id = e.paid_to_staff_id LEFT JOIN user_profiles u ON u.id = d.created_by
   WHERE d.job_id = p_job AND maint_pay_state(e) IS NOT NULL AND auth.uid() IS NOT NULL
$$;

-- ── 2. The garage ────────────────────────────────────────────────────
-- Makes the payment request from the prices, or brings the one finance has
-- not approved yet up to date. Prices given after an approval make another.
CREATE OR REPLACE FUNCTION public.maint_garage_bill(p_trip uuid, p_mine boolean, p_receipt jsonb, p_resend boolean DEFAULT true) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE t maint_garage_trips%ROWTYPE; v_exp expenses%ROWTYPE; v_ids uuid[]; v_sum numeric; v_what text; v_notes text; v_project uuid; v_id uuid;
BEGIN
  SELECT * INTO t FROM maint_garage_trips WHERE id = p_trip;
  SELECT e.* INTO v_exp FROM expenses e WHERE e.id IN (SELECT expense_id FROM maint_garage_items WHERE trip_id = p_trip)
     AND maint_pay_state(e) IN ('waiting', 'rejected')
   ORDER BY e.created_at DESC LIMIT 1 FOR UPDATE;
  SELECT array_agg(i.id), sum(i.price) INTO v_ids, v_sum FROM maint_garage_items i LEFT JOIN expenses e ON e.id = i.expense_id
   WHERE i.trip_id = p_trip AND i.price > 0 AND (maint_pay_state(e) IS NULL OR e.id = v_exp.id);
  IF v_ids IS NULL THEN
    IF v_exp.id IS NOT NULL THEN
      UPDATE expenses SET is_archived = true, notes = concat_ws(E'\n', notes, 'The garage charged nothing') WHERE id = v_exp.id;
      UPDATE maint_garage_items SET expense_id = NULL WHERE expense_id = v_exp.id;
    END IF;
    RETURN NULL;
  END IF;
  SELECT 'Repair at ' || t.garage_name || ': ' || string_agg(m.code || ' ' || m.name || ' (' || i.work || ')', ', ' ORDER BY m.code),
         string_agg(m.code || ' ' || m.name || ', ' || j.code || ': ' || i.work || ' = ETB ' || to_char(i.price, 'FM999,999,990.00'), E'\n' ORDER BY m.code),
         -- One bill has one bucket: the repairs' own when they agree.
         CASE WHEN count(DISTINCT coalesce(j.cost_project_id, maint_default_bucket())) = 1 THEN min(coalesce(j.cost_project_id, maint_default_bucket())::text)::uuid ELSE maint_default_bucket() END
    INTO v_what, v_notes, v_project
    FROM maint_garage_items i JOIN maint_machines m ON m.id = i.machine_id JOIN maint_jobs j ON j.id = i.job_id WHERE i.id = ANY (v_ids);
  v_what := left(v_what, 380) || ' · ' || t.code;
  v_notes := 'Made from the garage''s price on ' || t.code || E'\n' || v_notes;
  IF v_exp.id IS NULL THEN
    v_id := maint_make_expense(v_what, v_sum, v_project, 'Other Services', t.vendor_id, t.garage_name, coalesce(p_mine, false), p_receipt, v_notes);
  ELSE
    v_id := v_exp.id;
    IF p_mine AND current_staff_id() IS NULL THEN RAISE EXCEPTION 'Your login isn''t linked to a staff record, so you can''t be paid back here. Ask HR to link it'; END IF;
    UPDATE expenses SET amount_etb = round(v_sum, 2), item_service_description = v_what, notes = v_notes,
           receipt_url = coalesce(NULLIF(p_receipt->>'url', ''), receipt_url), receipt_name = coalesce(NULLIF(p_receipt->>'name', ''), receipt_name),
           vendor_id = CASE WHEN p_mine THEN NULL WHEN p_mine IS NULL THEN vendor_id ELSE t.vendor_id END,
           paid_to_staff_id = CASE WHEN p_mine THEN current_staff_id() WHEN p_mine IS NULL THEN paid_to_staff_id END,
           -- A bill finance refused goes back to them only when something on it changed.
           approval_status = CASE WHEN p_resend OR amount_etb <> round(v_sum, 2) THEN 'pending' ELSE approval_status END WHERE id = v_id;
  END IF;
  UPDATE maint_garage_items SET expense_id = v_id WHERE id = ANY (v_ids);
  UPDATE maint_garage_items SET expense_id = NULL WHERE trip_id = p_trip AND expense_id = v_id AND NOT id = ANY (v_ids);
  RETURN v_id;
END $$;

-- A price can change until finance approves the bill it is on.
CREATE OR REPLACE FUNCTION public.maint_garage_set_price(p_item uuid, p_trip uuid, p_price numeric) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE i maint_garage_items%ROWTYPE; e expenses%ROWTYPE;
BEGIN
  SELECT * INTO i FROM maint_garage_items WHERE id = p_item AND trip_id = p_trip FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'That tool is not on this trip'; END IF;
  IF p_price < 0 THEN RAISE EXCEPTION 'A price can''t be negative'; END IF;
  IF p_price IS NOT DISTINCT FROM i.price OR p_price IS NULL THEN RETURN; END IF;
  SELECT * INTO e FROM expenses WHERE id = i.expense_id;
  IF coalesce(maint_pay_state(e), 'waiting') NOT IN ('waiting', 'rejected') THEN
    RAISE EXCEPTION 'Finance has already approved ETB % for this. Ask them to change it', to_char(e.amount_etb, 'FM999,999,990');
  END IF;
  UPDATE maint_garage_items SET price = round(p_price, 2) WHERE id = p_item;
END $$;

-- p: vendor_id or garage, sent_on, due_back, note, paid_by_me, receipt, items [{machine_id, job_id, work, price}]
CREATE OR REPLACE FUNCTION public.maint_garage_send(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_vendor uuid := NULLIF(p->>'vendor_id', '')::uuid; v_garage text := NULLIF(btrim(p->>'garage'), ''); v_sent date := coalesce(NULLIF(p->>'sent_on', '')::date, addis_today());
  v_due date := NULLIF(p->>'due_back', '')::date; v_trip uuid; v_code text; x jsonb; m maint_machines%ROWTYPE; j maint_jobs%ROWTYPE; v_job uuid; v_work text; v_exp uuid; v_item uuid;
BEGIN
  IF NOT maint_keeps_machines() THEN RAISE EXCEPTION 'The store, the technician or the workshop''s managers send things to a garage'; END IF;
  IF jsonb_typeof(p->'items') IS DISTINCT FROM 'array' OR jsonb_array_length(p->'items') = 0 THEN RAISE EXCEPTION 'Pick at least one tool or machine'; END IF;
  IF v_vendor IS NOT NULL THEN SELECT btrim(vendor_name) INTO v_garage FROM vendors WHERE id = v_vendor;
  ELSIF v_garage IS NOT NULL THEN SELECT id INTO v_vendor FROM vendors WHERE active AND lower(btrim(vendor_name)) = lower(v_garage) ORDER BY created_at LIMIT 1; END IF;
  IF v_garage IS NULL THEN RAISE EXCEPTION 'Say which garage'; END IF;
  IF v_sent > addis_today() THEN RAISE EXCEPTION 'The day it went can''t be in the future'; END IF;
  IF v_due < v_sent THEN RAISE EXCEPTION 'It can''t be back before it went'; END IF;
  INSERT INTO maint_garage_trips (vendor_id, garage_name, sent_on, due_back, note) VALUES (v_vendor, v_garage, v_sent, v_due, NULLIF(btrim(p->>'note'), ''))
  RETURNING id, code INTO v_trip, v_code;

  FOR x IN SELECT * FROM jsonb_array_elements(p->'items') LOOP
    SELECT * INTO m FROM maint_machines WHERE id = NULLIF(x->>'machine_id', '')::uuid FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Tool not found'; END IF;
    IF m.status = 'retired' THEN RAISE EXCEPTION '% % is retired', m.code, m.name; END IF;
    IF EXISTS (SELECT 1 FROM maint_garage_items i JOIN maint_garage_trips t ON t.id = i.trip_id WHERE i.machine_id = m.id AND i.back_on IS NULL AND t.cancelled_at IS NULL) THEN
      RAISE EXCEPTION '% % is already at a garage', m.code, m.name;
    END IF;
    v_work := NULLIF(btrim(x->>'work'), '');
    IF v_work IS NULL THEN RAISE EXCEPTION 'Say what is wrong with % %', m.code, m.name; END IF;
    -- Its repair: the one it was sent from, else the newest open one, else a new one.
    v_job := NULLIF(x->>'job_id', '')::uuid;
    IF v_job IS NOT NULL AND NOT EXISTS (SELECT 1 FROM maint_jobs WHERE id = v_job AND machine_id = m.id AND status NOT IN ('done', 'cancelled')) THEN
      RAISE EXCEPTION 'That repair is closed, or is not for % %', m.code, m.name;
    END IF;
    IF v_job IS NULL THEN
      SELECT id INTO v_job FROM maint_jobs WHERE machine_id = m.id AND status NOT IN ('done', 'cancelled') ORDER BY reported_at DESC LIMIT 1;
    END IF;
    IF v_job IS NULL THEN v_job := maint_report(v_work, m.trade, m.property_id, m.id); END IF;
    -- Whoever had it handed it in.
    UPDATE maint_tool_loans SET returned_at = now(), returned_by = auth.uid(), return_note = 'Went to the garage: ' || v_garage WHERE machine_id = m.id AND returned_at IS NULL;
    UPDATE maint_jobs SET status = 'on_hold', hold_reason = 'At the garage: ' || v_garage, started_at = coalesce(started_at, now()) WHERE id = v_job;
    INSERT INTO maint_garage_items (trip_id, machine_id, job_id, work) VALUES (v_trip, m.id, v_job, v_work) RETURNING id INTO v_item;
    PERFORM maint_garage_set_price(v_item, v_trip, NULLIF(x->>'price', '')::numeric);
  END LOOP;
  v_exp := maint_garage_bill(v_trip, coalesce((p->>'paid_by_me')::boolean, false), p->'receipt');
  RETURN jsonb_build_object('id', v_trip, 'code', v_code, 'expense_id', v_exp);
END $$;

-- The garage said its price. p_items: [{id, price}]
CREATE OR REPLACE FUNCTION public.maint_garage_price(p_trip uuid, p_items jsonb, p_mine boolean DEFAULT NULL, p_receipt jsonb DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x jsonb;
BEGIN
  IF NOT maint_keeps_machines() THEN RAISE EXCEPTION 'The store, the technician or the workshop''s managers enter the garage''s price'; END IF;
  PERFORM 1 FROM maint_garage_trips WHERE id = p_trip AND cancelled_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Garage trip not found'; END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    PERFORM maint_garage_set_price((x->>'id')::uuid, p_trip, NULLIF(x->>'price', '')::numeric);
  END LOOP;
  RETURN maint_garage_bill(p_trip, p_mine, p_receipt);
END $$;

-- They came back. p_items: [{id, fixed, condition, note, price}]
CREATE OR REPLACE FUNCTION public.maint_garage_back(p_trip uuid, p_items jsonb, p_on date DEFAULT NULL, p_mine boolean DEFAULT NULL, p_receipt jsonb DEFAULT NULL) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE t maint_garage_trips%ROWTYPE; i maint_garage_items%ROWTYPE; j maint_jobs%ROWTYPE; x jsonb; v_on date := coalesce(p_on, addis_today());
  v_fixed boolean; v_note text; v_name text; v_cond text; v_fix text;
BEGIN
  IF NOT maint_keeps_machines() THEN RAISE EXCEPTION 'The store, the technician or the workshop''s managers take things back from a garage'; END IF;
  SELECT * INTO t FROM maint_garage_trips WHERE id = p_trip AND cancelled_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Garage trip not found'; END IF;
  IF v_on > addis_today() OR v_on < t.sent_on THEN RAISE EXCEPTION 'The day it came back must be between the day it went and today'; END IF;
  IF jsonb_typeof(p_items) IS DISTINCT FROM 'array' OR jsonb_array_length(p_items) = 0 THEN RAISE EXCEPTION 'Pick what came back'; END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    PERFORM maint_garage_set_price((x->>'id')::uuid, p_trip, NULLIF(x->>'price', '')::numeric);
    SELECT * INTO i FROM maint_garage_items WHERE id = (x->>'id')::uuid;
    SELECT code || ' ' || name INTO v_name FROM maint_machines WHERE id = i.machine_id;
    IF i.back_on IS NOT NULL THEN RAISE EXCEPTION '% is already back', v_name; END IF;
    IF i.price IS NULL THEN RAISE EXCEPTION 'Say what the garage charged for %, 0 if nothing', v_name; END IF;
    v_fixed := (x->>'fixed')::boolean; v_note := NULLIF(btrim(x->>'note'), ''); v_cond := NULLIF(x->>'condition', '');
    IF v_fixed IS NULL THEN RAISE EXCEPTION 'Say whether % works now', v_name; END IF;
    IF NOT v_fixed AND v_note IS NULL THEN RAISE EXCEPTION 'Say what is still wrong with %', v_name; END IF;
    IF v_cond IS NOT NULL AND v_cond NOT IN ('new', 'good', 'fair', 'poor') THEN RAISE EXCEPTION 'Unknown condition'; END IF;
    UPDATE maint_garage_items SET back_on = v_on, back_by = auth.uid(), fixed = v_fixed, back_note = v_note WHERE id = i.id;
    UPDATE maint_machines SET condition = coalesce(v_cond, condition) WHERE id = i.machine_id;
    SELECT * INTO j FROM maint_jobs WHERE id = i.job_id FOR UPDATE;
    CONTINUE WHEN j.status IN ('done', 'cancelled');
    IF v_fixed THEN
      v_fix := 'Repaired at ' || t.garage_name || ': ' || i.work || coalesce('. ' || v_note, '');
      UPDATE maint_jobs SET status = 'done', done_at = now(), hold_reason = NULL, fix_note = v_fix,
             back_up_at = CASE WHEN stops_work THEN coalesce(back_up_at, now()) ELSE back_up_at END WHERE id = j.id;
      IF j.reported_by IS NOT NULL AND j.reported_by IS DISTINCT FROM auth.uid() THEN
        PERFORM notify(ARRAY[j.reported_by], 'maintenance.done', 'Fixed: ' || j.title, j.code || ' · ' || left(v_fix, 140) || ' — not right? Open it and say so.',
          '/maintenance/' || j.id, 'maint_job', j.id, 'normal', 'maint.done:' || j.id || ':' || now()::text, '{}'::jsonb, false);
      END IF;
    ELSE
      UPDATE maint_jobs SET status = 'in_progress', hold_reason = NULL,
             details = concat_ws(E'\n', details, 'Back from ' || t.garage_name || ' ' || to_char(v_on, 'DD Mon') || ', not fixed: ' || v_note) WHERE id = j.id;
    END IF;
  END LOOP;
  RETURN maint_garage_bill(p_trip, p_mine, p_receipt, p_mine IS NOT NULL OR p_receipt->>'url' IS NOT NULL);
END $$;

-- Never went, or written down by mistake.
CREATE OR REPLACE FUNCTION public.maint_garage_cancel(p_trip uuid, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT maint_keeps_machines() THEN RAISE EXCEPTION 'The store, the technician or the workshop''s managers cancel a garage trip'; END IF;
  IF NULLIF(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Say why it is cancelled'; END IF;
  PERFORM 1 FROM maint_garage_trips WHERE id = p_trip AND cancelled_at IS NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Garage trip not found'; END IF;
  IF EXISTS (SELECT 1 FROM maint_garage_items WHERE trip_id = p_trip AND back_on IS NOT NULL) THEN RAISE EXCEPTION 'Something already came back from this trip, so it can''t be cancelled'; END IF;
  IF EXISTS (SELECT 1 FROM maint_garage_items i JOIN expenses e ON e.id = i.expense_id WHERE i.trip_id = p_trip AND coalesce(maint_pay_state(e), 'waiting') NOT IN ('waiting', 'rejected')) THEN
    RAISE EXCEPTION 'Finance has already approved the payment for this trip. Ask them to take it back first';
  END IF;
  UPDATE expenses SET is_archived = true, notes = concat_ws(E'\n', notes, 'The garage trip was cancelled: ' || btrim(p_reason))
   WHERE id IN (SELECT expense_id FROM maint_garage_items WHERE trip_id = p_trip);
  UPDATE maint_jobs SET status = 'in_progress', hold_reason = NULL WHERE status = 'on_hold' AND id IN (SELECT job_id FROM maint_garage_items WHERE trip_id = p_trip);
  UPDATE maint_garage_trips SET cancelled_at = now(), cancel_reason = btrim(p_reason) WHERE id = p_trip;
END $$;

CREATE OR REPLACE FUNCTION public.maint_garage_list() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH ok AS (SELECT can_see_job_costs() OR maint_keeps_machines() AS money)
  SELECT coalesce(jsonb_agg(x.t ORDER BY x.sent_on DESC, x.code DESC), '[]'::jsonb) FROM (
    SELECT t.sent_on, t.code, jsonb_build_object('id', t.id, 'code', t.code, 'garage', t.garage_name, 'phone', v.phone_contact, 'sent_on', t.sent_on, 'due_back', t.due_back,
             'note', t.note, 'sent_by', u.full_name, 'items', (
               SELECT jsonb_agg(jsonb_build_object('id', i.id, 'machine_id', i.machine_id, 'code', m.code, 'name', m.name, 'job_id', i.job_id, 'job_code', j.code, 'work', i.work,
                        'priced', i.price IS NOT NULL, 'price', CASE WHEN ok.money THEN i.price END, 'back_on', i.back_on, 'fixed', i.fixed, 'back_note', i.back_note, 'condition', m.condition,
                        'expense_id', CASE WHEN maint_pay_state(e) IS NOT NULL THEN e.id END, 'expense_code', e.expense_code, 'pay_state', maint_pay_state(e), 'reason', e.rejection_reason,
                        'paid_back', e.paid_to_staff_id IS NOT NULL) ORDER BY m.code)
                 FROM maint_garage_items i JOIN maint_machines m ON m.id = i.machine_id JOIN maint_jobs j ON j.id = i.job_id LEFT JOIN expenses e ON e.id = i.expense_id
                WHERE i.trip_id = t.id)) AS t
      FROM maint_garage_trips t CROSS JOIN ok LEFT JOIN vendors v ON v.id = t.vendor_id LEFT JOIN user_profiles u ON u.id = t.sent_by
     WHERE t.cancelled_at IS NULL AND auth.uid() IS NOT NULL
     ORDER BY t.sent_on DESC, t.code DESC LIMIT 300) x
$$;

-- On the payment: which repairs it is for.
CREATE OR REPLACE FUNCTION public.maint_expense_source(p_expense uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT jsonb_agg(jsonb_build_object('job_id', j.id, 'job_code', j.code, 'title', j.title, 'machine', m.code || ' ' || m.name, 'what', x.what, 'price', x.price,
           'garage', x.garage, 'trip', x.trip, 'back_on', x.back_on, 'fixed', x.fixed, 'job_status', j.status) ORDER BY j.code)
    FROM (SELECT d.job_id, d.what, NULL::numeric AS price, NULL::text AS garage, NULL::text AS trip, NULL::date AS back_on, NULL::boolean AS fixed FROM maint_direct_payments d WHERE d.expense_id = p_expense
          UNION ALL
          SELECT i.job_id, i.work, i.price, t.garage_name, t.code, i.back_on, i.fixed FROM maint_garage_items i JOIN maint_garage_trips t ON t.id = i.trip_id WHERE i.expense_id = p_expense) x
    JOIN maint_jobs j ON j.id = x.job_id LEFT JOIN maint_machines m ON m.id = j.machine_id
   WHERE can_see_job_costs() OR EXISTS (SELECT 1 FROM expenses e WHERE e.id = p_expense AND e.purchaser_user_id = auth.uid())
      OR coalesce(get_user_role()::text = 'procurement_officer', false)
$$;

-- ── What was there already ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.maint_job_costs(p_job uuid DEFAULT NULL)
RETURNS TABLE (job_id uuid, labour numeric, materials numeric, total numeric, hours numeric, unpriced_hours numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH t AS (
    SELECT t.job_id, sum(t.hours) AS hours,
           sum(t.hours * staff_day_cost(t.staff_id) / 8) AS labour,
           sum(t.hours) FILTER (WHERE staff_day_cost(t.staff_id) IS NULL) AS unpriced
      FROM maint_job_time t WHERE p_job IS NULL OR t.job_id = p_job GROUP BY t.job_id
  ), m AS (
    SELECT x.job_id, sum(x.amount) AS materials FROM (
      SELECT a.job_id, a.amount FROM maint_job_materials a UNION ALL SELECT r.job_id, r.amount FROM maint_request_lines() r
      UNION ALL SELECT p.job_id, p.amount FROM maint_paid_lines() p) x
     WHERE p_job IS NULL OR x.job_id = p_job GROUP BY x.job_id
  )
  SELECT j.id, round(coalesce(t.labour, 0), 2), round(coalesce(m.materials, 0), 2),
         round(coalesce(t.labour, 0) + coalesce(m.materials, 0), 2), coalesce(t.hours, 0), coalesce(t.unpriced, 0)
    FROM maint_jobs j LEFT JOIN t ON t.job_id = j.id LEFT JOIN m ON m.job_id = j.id
   WHERE can_see_job_costs() AND (p_job IS NULL OR j.id = p_job)
$$;

DO $$
DECLARE d text; a text;
BEGIN
  -- A job can't be closed while its machine is at the garage, nor cancelled with money on it.
  d := pg_get_functiondef('public.maint_update(uuid,text,jsonb)'::regprocedure);
  a := '  CASE p_action' || E'\n' || '  WHEN ''assign'' THEN';
  IF position('maint_at_garage' IN d) = 0 THEN
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'maint_update has changed; patch it by hand'; END IF;
    EXECUTE replace(d, a, $p$  IF p_action IN ('done', 'cancel') AND EXISTS (SELECT 1 FROM maint_at_garage() g WHERE g.job_id = p_job) THEN
    RAISE EXCEPTION 'It is still at the garage: record it back first, and that closes the job';
  END IF;
  IF p_action = 'cancel' AND EXISTS (SELECT 1 FROM maint_paid_lines() l WHERE l.job_id = p_job) THEN
    RAISE EXCEPTION 'A payment was asked for on this job: take it back first, or close the job as fixed with a note';
  END IF;

$p$ || a);
  END IF;
  d := pg_get_functiondef('public.maint_give_tool(uuid,uuid,uuid,date,text)'::regprocedure);
  a := '  IF p_staff IS NULL OR NOT EXISTS';
  IF position('maint_at_garage' IN d) = 0 THEN
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'maint_give_tool has changed; patch it by hand'; END IF;
    EXECUTE replace(d, a, $p$  IF EXISTS (SELECT 1 FROM maint_at_garage() g WHERE g.machine_id = p_machine) THEN RAISE EXCEPTION 'It is at the garage: record it back first'; END IF;
$p$ || a);
  END IF;
  -- Late from the garage: whoever sent it hears each morning.
  d := pg_get_functiondef('public.maint_daily_nudge()'::regprocedure);
  a := '  SELECT count(*) INTO v_stuck';
  IF position('maint_garage_trips' IN d) = 0 THEN
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'maint_daily_nudge has changed; patch it by hand'; END IF;
    EXECUTE replace(d, a, $p$  FOR r IN
    SELECT t.sent_by, count(*) AS n, string_agg(DISTINCT t.garage_name, ', ') AS garages
      FROM maint_garage_items i JOIN maint_garage_trips t ON t.id = i.trip_id
     WHERE i.back_on IS NULL AND t.cancelled_at IS NULL AND t.due_back < addis_today() AND t.sent_by IS NOT NULL GROUP BY t.sent_by
  LOOP
    v_n := v_n + notify(ARRAY[r.sent_by], 'maintenance.daily', r.n || CASE WHEN r.n = 1 THEN ' tool is' ELSE ' tools are' END || ' late from the garage',
      r.garages || '. Call them, or record what came back', '/maintenance?tab=garage', NULL, NULL, 'normal', 'maint.garage:' || r.sent_by || ':' || v_day, '{}'::jsonb, true);
  END LOOP;

$p$ || a);
  END IF;
  -- The machine list says what is at a garage.
  d := pg_get_viewdef('public.v_maint_machines'::regclass);
  IF position('maint_at_garage' IN d) = 0 THEN
    a := 'pr.project_name AS held_project_name';
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'v_maint_machines has changed; patch it by hand'; END IF;
    d := replace(d, a, a || ', g.trip_id AS garage_trip_id, g.garage AS garage_name, g.sent_on AS garage_since, g.due_back AS garage_due');
    EXECUTE 'CREATE OR REPLACE VIEW public.v_maint_machines WITH (security_invoker = on) AS ' || rtrim(rtrim(d), ';')
      || ' LEFT JOIN maint_at_garage() g ON g.machine_id = m.id';
  END IF;
END $$;

REVOKE ALL ON FUNCTION public.maint_pay_state(expenses), public.maint_paid_lines(), public.maint_garage_bill(uuid, boolean, jsonb, boolean), public.maint_garage_set_price(uuid, uuid, numeric),
  public.maint_make_expense(text, numeric, uuid, text, uuid, text, boolean, jsonb, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.set_maint_direct_limit(numeric), public.maint_at_garage(), public.maint_pay_direct(uuid, jsonb), public.maint_withdraw_payment(uuid),
  public.maint_job_payments(uuid), public.maint_garage_send(jsonb), public.maint_garage_price(uuid, jsonb, boolean, jsonb),
  public.maint_garage_back(uuid, jsonb, date, boolean, jsonb), public.maint_garage_cancel(uuid, text), public.maint_garage_list(), public.maint_expense_source(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_maint_direct_limit(numeric), public.maint_at_garage(), public.maint_pay_direct(uuid, jsonb), public.maint_withdraw_payment(uuid),
  public.maint_job_payments(uuid), public.maint_garage_send(jsonb), public.maint_garage_price(uuid, jsonb, boolean, jsonb),
  public.maint_garage_back(uuid, jsonb, date, boolean, jsonb), public.maint_garage_cancel(uuid, text), public.maint_garage_list(), public.maint_expense_source(uuid) TO authenticated;
