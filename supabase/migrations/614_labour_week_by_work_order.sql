-- 614: the PM's week, grouped by work order.
--
-- * labour_price_changes + set_labour_price(): the PM changes the price of a
--   piece or fixed-price labour request, with a reason (no approval). It is
--   the request's own price, which is what pay already uses for lines not yet
--   paid; weeks already paid keep their stored totals. So pay works as it
--   always did: only the price it reads can now be changed, with a record.
-- * pm_labour_week(project, monday): every open labour request on the site,
--   by work order, with what was measured before the week and in it, this
--   week's price, a price change made this week, and whether the amount is
--   much bigger than that line's usual week. Day workers come from the
--   entries (the day sheet stays where days are ticked).
-- * Measurements stay on the PM's day sheet (since 26 Oct the only way piece
--   work is recorded, locked by operations before pay); this week reads them.

CREATE TABLE IF NOT EXISTS public.labour_price_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  labor_requisition_id uuid NOT NULL REFERENCES public.labor_requisitions(id) ON DELETE CASCADE,
  old_price numeric(14,2),
  new_price numeric(14,2) NOT NULL,
  reason text NOT NULL,
  note text,
  week_of date NOT NULL,
  changed_by uuid DEFAULT auth.uid(),
  changed_by_name text,
  changed_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS labour_price_changes_req_idx ON public.labour_price_changes(labor_requisition_id, changed_at DESC);
ALTER TABLE public.labour_price_changes ENABLE ROW LEVEL SECURITY;
CREATE POLICY labour_price_changes_read ON public.labour_price_changes FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM labor_requisitions r WHERE r.id = labor_requisition_id
                 AND (can_run_labour_site(r.project_id) OR can_see_job_costs())));
GRANT SELECT ON public.labour_price_changes TO authenticated;
REVOKE ALL ON public.labour_price_changes FROM anon;

CREATE OR REPLACE FUNCTION public.set_labour_price(p_req uuid, p_price numeric, p_reason text, p_note text DEFAULT NULL, p_week date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r labor_requisitions%ROWTYPE; v_old numeric; v_week date; v_earlier int;
BEGIN
  SELECT * INTO r FROM labor_requisitions WHERE id = p_req FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Labour request not found'; END IF;
  IF NOT can_run_labour_site(r.project_id) THEN
    RAISE EXCEPTION 'Only the site foreman, the project manager, operations or HR can change this price';
  END IF;
  IF r.status <> 'approved' OR r.closed_at IS NOT NULL THEN RAISE EXCEPTION 'Only an open, approved labour request''s price can change'; END IF;
  IF r.payment_basis NOT IN ('per_volume', 'fixed_price') THEN RAISE EXCEPTION 'Day rates change on the worker, not here'; END IF;
  IF p_price IS NULL OR p_price <= 0 THEN RAISE EXCEPTION 'Give the new price'; END IF;
  IF NULLIF(btrim(p_reason), '') IS NULL THEN RAISE EXCEPTION 'Say why the price is different'; END IF;
  v_old := CASE WHEN r.payment_basis = 'per_volume' THEN r.unit_rate ELSE r.fixed_price_amount END;
  IF v_old IS NOT DISTINCT FROM round(p_price, 2) THEN RETURN jsonb_build_object('changed', false); END IF;
  v_week := COALESCE(date_trunc('week', p_week)::date, date_trunc('week', CURRENT_DATE)::date);
  IF r.payment_basis = 'per_volume' THEN
    UPDATE labor_requisitions SET unit_rate = round(p_price, 2) WHERE id = p_req;
  ELSE
    UPDATE labor_requisitions SET fixed_price_amount = round(p_price, 2) WHERE id = p_req;
  END IF;
  INSERT INTO labour_price_changes (labor_requisition_id, old_price, new_price, reason, note, week_of, changed_by_name)
  VALUES (p_req, v_old, round(p_price, 2), btrim(p_reason), NULLIF(btrim(p_note), ''), v_week,
          (SELECT full_name FROM user_profiles WHERE id = auth.uid()));
  -- Unpaid work from before this week is paid at the new price too: say so.
  SELECT count(*) INTO v_earlier FROM labour_work_entries e
   WHERE e.labor_requisition_id = p_req AND e.pay_sheet_id IS NULL AND e.work_date < v_week;
  RETURN jsonb_build_object('changed', true, 'old', v_old, 'new', round(p_price, 2), 'earlier_unpaid_days', v_earlier);
END $$;
REVOKE ALL ON FUNCTION public.set_labour_price(uuid, numeric, text, text, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_labour_price(uuid, numeric, text, text, date) TO authenticated;


CREATE OR REPLACE FUNCTION public.pm_labour_week(p_project uuid, p_monday date)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_mon date := date_trunc('week', p_monday)::date; v_sun date; v_lines jsonb; v_wos jsonb; v_days jsonb;
BEGIN
  IF NOT can_run_labour_site(p_project) THEN RAISE EXCEPTION 'Only the site foreman, the project manager, operations or HR can see this site''s week'; END IF;
  v_sun := v_mon + 6;

  WITH reqs AS (
    SELECT r.* FROM labor_requisitions r
     WHERE r.project_id = p_project AND r.status = 'approved'
       AND (r.closed_at IS NULL OR r.closed_at::date >= v_mon
            OR EXISTS (SELECT 1 FROM labour_work_entries e WHERE e.labor_requisition_id = r.id AND e.work_date BETWEEN v_mon AND v_sun))
  ), costs AS (
    SELECT c.labor_requisition_id AS rid, c.staff_id, sum(c.cost) AS cost, bool_or(c.confirmed) AS confirmed,
           jsonb_object_agg(c.work_date::text, round(c.hours / 8, 2)) FILTER (WHERE c.hours > 0) AS days
      FROM labour_entry_costs(p_project, NULL) c
     WHERE c.source = 'day' AND c.work_date BETWEEN v_mon AND v_sun GROUP BY 1, 2
  ), weekly AS (
    -- Piece work is measured per job (the day sheet keeps it so): one line per labour request.
    SELECT e.labor_requisition_id AS rid, date_trunc('week', e.work_date)::date AS wk, sum(e.quantity) AS qty, sum(e.percent_done) AS pct
      FROM labour_work_entries e JOIN reqs r ON r.id = e.labor_requisition_id
     WHERE r.payment_basis <> 'per_day' GROUP BY 1, 2
  ), lines AS (
    SELECT r.id AS rid, NULL::uuid AS staff_id FROM reqs r WHERE r.payment_basis <> 'per_day'
    UNION ALL
    SELECT c.rid, c.staff_id FROM costs c JOIN reqs r ON r.id = c.rid WHERE r.payment_basis = 'per_day' AND c.days IS NOT NULL
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object(
           'req', r.id, 'staff_id', l.staff_id,
           'who', CASE WHEN r.payment_basis = 'per_day' THEN COALESCE(s.employee_name, 'Worker')
                       ELSE COALESCE(v.vendor_name || ', crew',
                              (SELECT string_agg(DISTINCT st.employee_name, ', ') FROM labour_day_job_crew jc JOIN labour_days d ON d.id = jc.day_id
                                 JOIN staff st ON st.id = jc.staff_id WHERE jc.labor_requisition_id = r.id AND d.work_date BETWEEN v_mon AND v_sun),
                              (SELECT string_agg(DISTINCT st.employee_name, ', ') FROM labor_allocations a JOIN staff st ON st.id = a.staff_id
                                WHERE a.labor_requisition_id = r.id AND a.status = 'active'),
                              'Nobody named yet') END,
           'crew', r.gang_leader_vendor_id IS NOT NULL,
           'work_order_id', r.work_order_id,
           'site_general', EXISTS (SELECT 1 FROM request_job_skips k WHERE k.kind = 'labour' AND k.request_id = r.id),
           'work', COALESCE(NULLIF(trim(r.proposed_trade_english), ''), NULLIF(trim(r.role_needed), ''), r.trade_tag, 'Labour'),
           'work_type', t.name, 'basis', r.payment_basis, 'unit', COALESCE(r.volume_unit, t.unit),
           'price', CASE r.payment_basis WHEN 'per_volume' THEN r.unit_rate WHEN 'fixed_price' THEN r.fixed_price_amount
                                         ELSE labour_worker_day_rate(r.id, l.staff_id) END,
           'open', r.closed_at IS NULL,
           'before', (SELECT sum(CASE WHEN r.payment_basis = 'per_volume' THEN w.qty ELSE w.pct END) FROM weekly w WHERE w.rid = r.id AND w.wk < v_mon),
           'this_week', (SELECT sum(CASE WHEN r.payment_basis = 'per_volume' THEN w.qty ELSE w.pct END) FROM weekly w WHERE w.rid = r.id AND w.wk = v_mon),
           -- A usual week: the average of earlier weeks, once there are two.
           'usual', (SELECT CASE WHEN count(*) >= 2 THEN round(avg(CASE WHEN r.payment_basis = 'per_volume' THEN w.qty ELSE w.pct END), 2) END
                       FROM weekly w WHERE w.rid = r.id AND w.wk < v_mon),
           'days', CASE WHEN r.payment_basis = 'per_day' THEN c.days END,
           'pay', round(CASE WHEN r.payment_basis = 'per_day' THEN COALESCE(c.cost, 0)
                             ELSE COALESCE((SELECT sum(c2.cost) FROM costs c2 WHERE c2.rid = r.id), 0) END, 2),
           'confirmed', CASE WHEN r.payment_basis = 'per_day' THEN COALESCE(c.confirmed, false)
                             ELSE COALESCE((SELECT bool_or(c2.confirmed) FROM costs c2 WHERE c2.rid = r.id), false) END,
           'price_change', (SELECT jsonb_build_object('old', pc.old_price, 'new', pc.new_price, 'reason', pc.reason, 'note', pc.note)
                              FROM labour_price_changes pc WHERE pc.labor_requisition_id = r.id AND pc.week_of = v_mon
                             ORDER BY pc.changed_at DESC LIMIT 1)
         ) ORDER BY r.work_order_id NULLS LAST, r.payment_basis = 'per_day', t.name NULLS LAST, s.employee_name), '[]'::jsonb)
    INTO v_lines
    FROM lines l JOIN reqs r ON r.id = l.rid
    LEFT JOIN staff s ON s.id = l.staff_id
    LEFT JOIN vendors v ON v.id = r.gang_leader_vendor_id
    LEFT JOIN labour_work_types t ON t.id = r.work_type_id
    LEFT JOIN costs c ON c.rid = r.id AND c.staff_id IS NOT DISTINCT FROM l.staff_id;

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'code', w.code, 'title', COALESCE(NULLIF(w.title, ''), w.scope_of_work), 'status', w.status)
           ORDER BY w.created_at DESC), '[]'::jsonb)
    INTO v_wos FROM work_orders w WHERE w.project_id = p_project AND w.status IN ('requested', 'in_progress');

  -- Day workers on the PM's day sheet: by project, so shown for the site, not a work order.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('staff_id', x.staff_id, 'who', COALESCE(st.employee_name, 'Worker'), 'days', x.days, 'total', x.total, 'pay', x.pay, 'confirmed', x.confirmed)
           ORDER BY st.employee_name), '[]'::jsonb)
    INTO v_days
    FROM (SELECT d.staff_id, jsonb_object_agg(d.work_date::text, round(d.h / 8, 2)) AS days, round(sum(d.h) / 8, 2) AS total,
                 round(sum(d.cost), 2) AS pay, bool_or(d.confirmed) AS confirmed
            FROM (SELECT c.staff_id, c.work_date, sum(c.hours) AS h, sum(c.cost) AS cost, bool_or(c.confirmed) AS confirmed
                    FROM labour_entry_costs(p_project, NULL) c
                   WHERE c.source = 'sheet' AND c.work_date BETWEEN v_mon AND v_sun AND c.hours > 0 GROUP BY 1, 2) d
           GROUP BY d.staff_id) x
    LEFT JOIN staff st ON st.id = x.staff_id;

  RETURN jsonb_build_object('monday', v_mon, 'sunday', v_sun, 'lines', v_lines, 'work_orders', v_wos, 'day_workers', v_days, 'see_cost', can_see_job_costs());
END $$;
REVOKE ALL ON FUNCTION public.pm_labour_week(uuid, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.pm_labour_week(uuid, date) TO authenticated;
