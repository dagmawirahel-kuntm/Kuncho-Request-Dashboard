-- 622: Asking for parts from a repair job.
--
-- The technician already asks for parts with ordinary purchase requests (20
-- since September: "Dust collector fitting", "Shooter pin"...), but none says
-- which machine or repair it is for. So the job never showed what it waits
-- for, and never got the cost.
--   1. "Request parts" on a maintenance job makes a normal purchase request
--      (same approval, purchaser, store check), on the job's cost bucket, with
--      the machine's make, model and serial written on it for the purchaser.
--      The job can go on hold until the parts come.
--   2. Requests already made can be attached to a job.
--   3. What was received for them counts as the job's materials.
--   4. The person on the job hears when parts arrive.
--   5. A cancelled job can be reopened.

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS maint_job_id uuid REFERENCES public.maint_jobs(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS orders_maint_job_idx ON public.orders(maint_job_id) WHERE maint_job_id IS NOT NULL;

INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order) VALUES
  ('maintenance.parts', 'Maintenance', 'Parts arrived for your job', 'Something requested for a maintenance job on you was received', 'normal', 14)
ON CONFLICT (kind) DO NOTHING;

-- p_lines: [{name, quantity, unit, spec, stock_item_id}]. No job: general
-- maintenance needs (tape, brushes), from a manager or a trade's person.
CREATE OR REPLACE FUNCTION public.maint_request_materials(p_job uuid, p_lines jsonb, p_needed_by date DEFAULT NULL, p_urgent boolean DEFAULT false,
  p_note text DEFAULT NULL, p_wait boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE j maint_jobs%ROWTYPE; m maint_machines%ROWTYPE; v_id uuid; v_code text; v_bucket uuid; v_names text; v_item uuid; ln record;
BEGIN
  IF p_job IS NULL THEN
    IF NOT (maint_is_manager() OR EXISTS (SELECT 1 FROM maint_trade_people t WHERE t.staff_id = current_staff_id())) THEN
      RAISE EXCEPTION 'Only the workshop''s managers or the maintenance people ask for maintenance materials';
    END IF;
  ELSE
    SELECT * INTO j FROM maint_jobs WHERE id = p_job FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Maintenance job not found'; END IF;
    IF NOT maint_can_work(p_job) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people ask for parts for this job'; END IF;
    IF j.status IN ('done', 'cancelled') THEN RAISE EXCEPTION 'This job is closed: reopen it first'; END IF;
    SELECT * INTO m FROM maint_machines WHERE id = j.machine_id;
  END IF;
  IF jsonb_typeof(p_lines) IS DISTINCT FROM 'array' OR jsonb_array_length(p_lines) = 0 THEN RAISE EXCEPTION 'Add at least one item'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l WHERE coalesce(btrim(l->>'name'), '') = '') THEN RAISE EXCEPTION 'Name every item'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) l WHERE coalesce(NULLIF(l->>'quantity', '')::numeric, 0) <= 0) THEN RAISE EXCEPTION 'Give a quantity for every item'; END IF;
  IF p_needed_by < addis_today() THEN RAISE EXCEPTION 'The date it is needed by has already passed'; END IF;
  v_bucket := coalesce(j.cost_project_id, maint_default_bucket());
  IF v_bucket IS NULL THEN RAISE EXCEPTION 'No cost bucket for maintenance: add one called Workshop Maintenance'; END IF;
  SELECT string_agg(btrim(l->>'name'), ', ' ORDER BY o) INTO v_names FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l, o);

  INSERT INTO orders (order_name, order_date, project_id, maint_job_id, priority, required_by_date, requested_by_user_id, staff_id, notes)
  VALUES (left(concat_ws(': ', coalesce(m.name, CASE WHEN p_job IS NULL THEN 'Maintenance' ELSE j.title END), v_names), 120),
          addis_today(), v_bucket, p_job, CASE WHEN p_urgent THEN 'urgent' ELSE 'normal' END, p_needed_by, auth.uid(), current_staff_id(),
          NULLIF(concat_ws(E'\n', NULLIF(btrim(p_note), ''),
            CASE WHEN p_job IS NOT NULL THEN 'For repair ' || j.code || ': ' || j.title END,
            CASE WHEN m.id IS NOT NULL THEN 'Machine: ' || concat_ws(' · ', m.code || ' ' || m.name, NULLIF(concat_ws(' ', m.make, m.model), ''), 'S/N ' || m.serial_number, m.spec) END), ''))
  RETURNING id, request_code INTO v_id, v_code;

  FOR ln IN SELECT x.l, x.o FROM jsonb_array_elements(p_lines) WITH ORDINALITY x(l, o) ORDER BY x.o LOOP
    INSERT INTO order_items (order_id, item_name, quantity, unit, specifications, stock_item_id, status, sort_order)
    VALUES (v_id, btrim(ln.l->>'name'), (ln.l->>'quantity')::numeric, coalesce(NULLIF(btrim(ln.l->>'unit'), ''), 'pcs'),
            NULLIF(btrim(ln.l->>'spec'), ''), NULLIF(ln.l->>'stock_item_id', '')::uuid, 'pending', ln.o::int - 1)
    RETURNING id INTO v_item;
    -- As on the request form: a line the store can cover is flagged for it first.
    IF NULLIF(ln.l->>'stock_item_id', '') IS NOT NULL THEN PERFORM check_and_fulfill_from_stock(v_item); END IF;
  END LOOP;

  IF p_wait AND p_job IS NOT NULL THEN
    UPDATE maint_jobs SET status = 'on_hold', hold_reason = 'Parts on ' || v_code WHERE id = p_job;
  END IF;
  RETURN jsonb_build_object('id', v_id, 'code', v_code);
END $$;
REVOKE ALL ON FUNCTION public.maint_request_materials(uuid, jsonb, date, boolean, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_request_materials(uuid, jsonb, date, boolean, text, boolean) TO authenticated;

-- The requests on a job and where each item stands. Anyone who can open the
-- job sees them; the amount only for those who see job costs.
CREATE OR REPLACE FUNCTION public.maint_job_requests(p_job uuid)
RETURNS TABLE(id uuid, code text, by_name text, created_at timestamptz, needed_by date, state text, state_label text, amount numeric, amount_is_estimate boolean, items jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH it AS (
    SELECT o.id AS order_id, oi.id AS item_id, oi.item_name, oi.quantity, oi.unit, oi.sort_order, oi.unit_price_est, x.actual, x.due,
           CASE WHEN o.approval_status = 'rejected' OR oi.status = 'cancelled' THEN 'cancelled'
                WHEN oi.status = 'stock_fulfilled' OR x.arrived THEN 'done'
                WHEN x.ordered OR x.sourcing OR oi.status IN ('stock_pending_dispatch', 'partially_sourced') THEN 'moving' ELSE 'waiting' END AS st,
           CASE WHEN o.approval_status = 'rejected' THEN 'Rejected' WHEN oi.status = 'cancelled' THEN 'Cancelled'
                WHEN oi.status = 'stock_fulfilled' THEN 'From the store' WHEN x.arrived THEN 'Arrived'
                WHEN x.ordered THEN 'Ordered' WHEN x.sourcing THEN 'Being sourced'
                WHEN oi.status = 'stock_pending_dispatch' THEN 'In the store' ELSE 'Not ordered yet' END AS lbl
      FROM orders o JOIN order_items oi ON oi.order_id = o.id
      LEFT JOIN LATERAL (
        SELECT bool_and(b.status::text = 'fulfilled') AS arrived, bool_or(b.status::text IN ('approved', 'ordered')) AS ordered,
               bool_or(b.status::text IN ('drafting', 'submitted')) AS sourcing, sum(s.quantity_actual * s.unit_price_actual) AS actual,
               min(b.expected_delivery_date) AS due
          FROM sourcing_bundle_items s JOIN sourcing_bundles b ON b.id = s.bundle_id AND b.status::text <> 'cancelled'
         WHERE s.order_item_id = oi.id) x ON true
     WHERE o.maint_job_id = p_job AND NOT coalesce(o.is_archived, false)
  )
  SELECT o.id, o.request_code, (SELECT full_name FROM user_profiles WHERE user_profiles.id = o.requested_by_user_id), o.created_at, o.required_by_date,
         CASE WHEN g.live = 0 THEN 'cancelled' WHEN g.done = g.live THEN 'done' WHEN g.done + g.moving > 0 THEN 'moving' ELSE 'waiting' END,
         CASE WHEN o.approval_status = 'rejected' THEN 'Rejected' WHEN g.live = 0 THEN 'Cancelled' WHEN g.done = g.live THEN 'All arrived'
              WHEN g.done > 0 THEN g.done || ' of ' || g.live || ' arrived' WHEN order_is_held(o.id) THEN 'Waiting for approval'
              WHEN g.moving > 0 THEN 'On its way' ELSE 'Not ordered yet' END,
         CASE WHEN can_see_job_costs() THEN coalesce(NULLIF(g.actual, 0), g.est) END, coalesce(g.actual, 0) = 0, g.items
    FROM orders o JOIN LATERAL (
      SELECT count(*) FILTER (WHERE st <> 'cancelled') AS live, count(*) FILTER (WHERE st = 'done') AS done, count(*) FILTER (WHERE st = 'moving') AS moving,
             sum(it.actual) AS actual, sum(it.quantity * it.unit_price_est) FILTER (WHERE st <> 'cancelled') AS est,
             jsonb_agg(jsonb_build_object('name', it.item_name, 'quantity', it.quantity, 'unit', it.unit, 'state', it.st, 'label', it.lbl, 'due', it.due) ORDER BY it.sort_order) AS items
        FROM it WHERE it.order_id = o.id) g ON g.items IS NOT NULL
   WHERE o.maint_job_id = p_job AND NOT coalesce(o.is_archived, false) AND auth.uid() IS NOT NULL
   ORDER BY o.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.maint_job_requests(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_job_requests(uuid) TO authenticated;

-- Maintenance requests not on any job yet: one's own, or all of the
-- maintenance bucket's for a manager.
CREATE OR REPLACE FUNCTION public.maint_loose_requests()
RETURNS TABLE(id uuid, code text, name text, created_at timestamptz, items text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT o.id, o.request_code, o.order_name, o.created_at, (SELECT string_agg(i.item_name, ', ' ORDER BY i.sort_order) FROM order_items i WHERE i.order_id = o.id)
    FROM orders o LEFT JOIN projects p ON p.id = o.project_id
   WHERE o.maint_job_id IS NULL AND o.work_order_id IS NULL AND NOT o.for_stock AND NOT coalesce(o.is_archived, false) AND o.approval_status <> 'rejected'
     AND (o.project_id IS NULL OR p.is_internal) AND o.created_at > now() - interval '120 days'
     AND ((o.requested_by_user_id = auth.uid() AND (maint_is_manager() OR EXISTS (SELECT 1 FROM maint_trade_people t WHERE t.staff_id = current_staff_id())))
          OR (maint_is_manager() AND o.project_id = maint_default_bucket()))
   ORDER BY o.created_at DESC LIMIT 60
$$;
REVOKE ALL ON FUNCTION public.maint_loose_requests() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_loose_requests() TO authenticated;

-- p_job null takes the request off its job.
CREATE OR REPLACE FUNCTION public.maint_attach_request(p_order uuid, p_job uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_old uuid;
BEGIN
  SELECT maint_job_id INTO v_old FROM orders WHERE id = p_order FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Request not found'; END IF;
  IF p_job IS NULL THEN
    IF v_old IS NULL THEN RETURN; END IF;
    IF NOT maint_can_work(v_old) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people change this'; END IF;
  ELSE
    IF NOT maint_can_work(p_job) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people change this'; END IF;
    IF NOT EXISTS (SELECT 1 FROM maint_loose_requests() l WHERE l.id = p_order) THEN RAISE EXCEPTION 'That request can''t be put on a maintenance job'; END IF;
  END IF;
  UPDATE orders SET maint_job_id = p_job WHERE id = p_order;
END $$;
REVOKE ALL ON FUNCTION public.maint_attach_request(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_attach_request(uuid, uuid) TO authenticated;

-- ═══ What was received for a job's requests is its material (as 611 for work orders) ═══
-- Delivered straight to it, or sent from the store for the request. What went
-- into the store counts when the store gives it out on the job.
CREATE OR REPLACE FUNCTION public.maint_request_lines()
RETURNS TABLE(job_id uuid, id uuid, source text, description text, quantity numeric, unit text, amount numeric, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT o.maint_job_id, r.id, 'request', coalesce(oi.item_name, si.item_name) || ' (' || o.request_code || ')', r.quantity, coalesce(oi.unit, si.unit),
         round(r.quantity * coalesce(r.unit_price, 0), 2), r.created_at
    FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN stock_receipts r ON r.order_item_id = oi.id LEFT JOIN stock_items si ON si.id = r.stock_item_id
   WHERE o.maint_job_id IS NOT NULL AND r.destination = 'site' AND r.reversed_at IS NULL AND r.reversal_of IS NULL
  UNION ALL
  SELECT o.maint_job_id, s.id, 'store', coalesce(si.item_name, oi.item_name) || ' (' || o.request_code || ')', s.quantity, coalesce(si.unit, oi.unit),
         round(coalesce(s.total_cost, s.quantity * coalesce(s.unit_cost_snapshot, 0)), 2), s.created_at
    FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN stock_issues s ON s.order_item_id = oi.id LEFT JOIN stock_items si ON si.id = s.stock_item_id
   WHERE o.maint_job_id IS NOT NULL AND s.reversed_at IS NULL AND s.reversal_of IS NULL
     AND NOT EXISTS (SELECT 1 FROM maint_job_materials x WHERE x.stock_issue_id = s.id)
$$;
REVOKE ALL ON FUNCTION public.maint_request_lines() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.maint_job_material_lines(p_job uuid)
RETURNS TABLE(id uuid, source text, description text, quantity numeric, unit text, amount numeric, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT x.id, x.source, x.description, x.quantity, x.unit, CASE WHEN can_see_job_costs() THEN x.amount END, x.created_at FROM (
    SELECT m.id, m.source, m.description, m.quantity, m.unit, m.amount, m.created_at FROM maint_job_materials m WHERE m.job_id = p_job
    UNION ALL
    SELECT r.id, r.source, r.description, r.quantity, r.unit, r.amount, r.created_at FROM maint_request_lines() r WHERE r.job_id = p_job
  ) x ORDER BY x.created_at
$$;

CREATE OR REPLACE FUNCTION public.maint_job_costs(p_job uuid DEFAULT NULL)
RETURNS TABLE(job_id uuid, labour numeric, materials numeric, total numeric, hours numeric, unpriced_hours numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH t AS (
    SELECT t.job_id, sum(t.hours) AS hours,
           sum(t.hours * staff_day_cost(t.staff_id) / 8) AS labour,
           sum(t.hours) FILTER (WHERE staff_day_cost(t.staff_id) IS NULL) AS unpriced
      FROM maint_job_time t WHERE p_job IS NULL OR t.job_id = p_job GROUP BY t.job_id
  ), m AS (
    SELECT x.job_id, sum(x.amount) AS materials FROM (
      SELECT a.job_id, a.amount FROM maint_job_materials a UNION ALL SELECT r.job_id, r.amount FROM maint_request_lines() r) x
     WHERE p_job IS NULL OR x.job_id = p_job GROUP BY x.job_id
  )
  SELECT j.id, round(coalesce(t.labour, 0), 2), round(coalesce(m.materials, 0), 2),
         round(coalesce(t.labour, 0) + coalesce(m.materials, 0), 2), coalesce(t.hours, 0), coalesce(t.unpriced, 0)
    FROM maint_jobs j LEFT JOIN t ON t.job_id = j.id LEFT JOIN m ON m.job_id = j.id
   WHERE can_see_job_costs() AND (p_job IS NULL OR j.id = p_job)
$$;

-- ═══ Parts arrived: tell the person on the job (once per request a day) ═══
CREATE OR REPLACE FUNCTION public.trg_maint_parts_arrived()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record;
BEGIN
  IF NEW.order_item_id IS NULL OR NEW.reversal_of IS NOT NULL THEN RETURN NULL; END IF;
  SELECT o.id, o.request_code, j.id AS job_id, j.code, j.title, s.user_id INTO r
    FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN maint_jobs j ON j.id = o.maint_job_id LEFT JOIN staff s ON s.id = j.assigned_staff_id
   WHERE oi.id = NEW.order_item_id AND j.status NOT IN ('done', 'cancelled');
  IF FOUND AND r.user_id IS NOT NULL THEN
    BEGIN
      PERFORM notify(ARRAY[r.user_id], 'maintenance.parts', 'Parts arrived: ' || r.title, concat_ws(' · ', r.code, r.request_code, 'open the job to carry on'),
        '/maintenance/' || r.job_id, 'maint_job', r.job_id, 'normal', 'maint.parts:' || r.id || ':' || addis_today(), '{}'::jsonb, false);
    EXCEPTION WHEN others THEN NULL;  -- a notice never stops goods being received
    END;
  END IF;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.trg_maint_parts_arrived() FROM public, anon, authenticated;
CREATE OR REPLACE TRIGGER trg_zz_maint_parts_arrived AFTER INSERT ON public.stock_receipts FOR EACH ROW EXECUTE FUNCTION public.trg_maint_parts_arrived();

-- ═══ A cancelled job, back again ═════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.maint_uncancel(p_job uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT (maint_can_work(p_job) OR EXISTS (SELECT 1 FROM maint_jobs WHERE id = p_job AND reported_by = auth.uid())) THEN
    RAISE EXCEPTION 'Only the workshop''s managers, the trade''s people or who reported it can reopen it';
  END IF;
  UPDATE maint_jobs SET status = CASE WHEN started_at IS NULL THEN 'reported' ELSE 'in_progress' END, cancel_reason = NULL, done_at = NULL,
         back_up_at = CASE WHEN stops_work THEN NULL ELSE back_up_at END
   WHERE id = p_job AND status = 'cancelled';
  IF NOT FOUND THEN RAISE EXCEPTION 'Only a cancelled job can be reopened this way'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.maint_uncancel(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_uncancel(uuid) TO authenticated;
