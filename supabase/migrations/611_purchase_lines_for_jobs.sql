-- 611: what a purchase request is bought for — one job, split across jobs
-- line by line, or stock for the store.
--
-- * orders.for_stock: bought for the store; a job is charged only when the
--   store gives it out (issue_stock_to_job).
-- * order_items.work_order_id: the job one line is charged to. A line with
--   none counts on the request's job (orders.work_order_id), if any.
-- * Everything that counted a request on a job now counts line by line:
--   job_materials() (what the job cost), work_order_requests() (the job
--   page), job_tidy_up() (the weekly tidy-up).

ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS for_stock boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.orders.for_stock IS 'Bought as stock for the store (611): no job is charged until the store gives it out.';
DO $$ BEGIN
  ALTER TABLE public.orders ADD CONSTRAINT orders_stock_has_no_job CHECK (NOT (for_stock AND work_order_id IS NOT NULL));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE public.order_items ADD COLUMN IF NOT EXISTS work_order_id uuid REFERENCES public.work_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS order_items_work_order_idx ON public.order_items(work_order_id) WHERE work_order_id IS NOT NULL;
COMMENT ON COLUMN public.order_items.work_order_id IS 'The job this line is charged to (611). NULL: the request''s job, if any.';

-- A line's job is on the request's project, and a stock request has no jobs.
CREATE OR REPLACE FUNCTION public.order_item_job_check()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o orders%ROWTYPE;
BEGIN
  IF NEW.work_order_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO o FROM orders WHERE id = NEW.order_id;
  IF o.for_stock THEN RAISE EXCEPTION 'A request for stock is not charged to a job'; END IF;
  IF NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.id = NEW.work_order_id AND w.project_id IS NOT DISTINCT FROM o.project_id) THEN
    RAISE EXCEPTION 'That job is on another project';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS order_item_job_check ON public.order_items;
CREATE TRIGGER order_item_job_check BEFORE INSERT OR UPDATE OF work_order_id ON public.order_items
  FOR EACH ROW EXECUTE FUNCTION public.order_item_job_check();
REVOKE ALL ON FUNCTION public.order_item_job_check() FROM public, anon, authenticated;

-- What arrived on site for a job: line by line.
CREATE OR REPLACE FUNCTION public.job_materials()
RETURNS TABLE (work_order_id uuid, source text, ref_id uuid, ref text, work_date date, stock_item_id uuid,
               item_name text, quantity numeric, unit text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(oi.work_order_id, o.work_order_id), 'bought', o.id, coalesce(o.request_code, o.order_name), sr.received_date, sr.stock_item_id,
         coalesce(si.item_name, oi.item_name), sr.quantity, coalesce(oi.unit, si.unit), round(sr.quantity * coalesce(sr.unit_price, 0), 2)
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN stock_receipts sr ON sr.order_item_id = oi.id
    LEFT JOIN stock_items si ON si.id = sr.stock_item_id
   WHERE COALESCE(oi.work_order_id, o.work_order_id) IS NOT NULL AND NOT o.for_stock
     AND sr.destination = 'site' AND sr.reversed_at IS NULL AND sr.reversal_of IS NULL
  UNION ALL
  SELECT wom.work_order_id, 'store', s.id, 'From the store', s.issued_date, s.stock_item_id,
         si.item_name, s.quantity, si.unit, round(coalesce(s.total_cost, s.quantity * coalesce(s.unit_cost_snapshot, 0)), 2)
    FROM work_order_materials wom
    JOIN stock_issues s ON s.id = wom.stock_issue_id
    LEFT JOIN stock_items si ON si.id = s.stock_item_id
   WHERE s.reversed_at IS NULL AND s.reversal_of IS NULL
$$;
REVOKE ALL ON FUNCTION public.job_materials() FROM public, anon, authenticated;

-- Take a request off a job: the request's job, and any of its lines charged to it.
CREATE OR REPLACE FUNCTION public.unlink_order_from_job(p_order uuid, p_wo uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_run_work_order(p_wo) THEN
    RAISE EXCEPTION 'Only the site''s team or operations can say which job a request was for';
  END IF;
  UPDATE orders SET work_order_id = NULL WHERE id = p_order AND work_order_id = p_wo;
  UPDATE order_items SET work_order_id = NULL WHERE order_id = p_order AND work_order_id = p_wo;
END $$;
REVOKE ALL ON FUNCTION public.unlink_order_from_job(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.unlink_order_from_job(uuid, uuid) TO authenticated;

-- "For stock" from the tidy-up also marks the request as stock.
CREATE OR REPLACE FUNCTION public.skip_request_job(p_kind text, p_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT job_tidy_allowed(request_project(p_kind, p_id)) THEN RAISE EXCEPTION 'Only the project''s team or operations can change this'; END IF;
  IF p_kind = 'purchase' AND p_reason = 'stock' THEN
    UPDATE order_items SET work_order_id = NULL WHERE order_id = p_id AND work_order_id IS NOT NULL;
    UPDATE orders SET for_stock = true, work_order_id = NULL WHERE id = p_id;
  END IF;
  INSERT INTO request_job_skips (kind, request_id, reason) VALUES (p_kind, p_id, p_reason)
  ON CONFLICT (kind, request_id) DO UPDATE SET reason = EXCLUDED.reason, skipped_by = auth.uid(), skipped_at = now();
END $$;
REVOKE ALL ON FUNCTION public.skip_request_job(text, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.skip_request_job(text, uuid, text) TO authenticated;

-- A job's requests: a purchase request shows with only the lines charged to it.
CREATE OR REPLACE FUNCTION public.work_order_requests(p_wo uuid)
RETURNS TABLE (kind text, id uuid, code text, what text, detail text, state text, state_label text,
               due date, amount numeric, amount_is_estimate boolean, created_at timestamptz)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  WITH items AS (
    SELECT o.id AS order_id, oi.id AS item_id, oi.item_name, oi.quantity, oi.unit, oi.unit_price_est, oi.status AS item_status,
           b.status::text AS bundle_status, b.expected_delivery_date, sbi.quantity_actual, sbi.unit_price_actual
      FROM orders o
      JOIN order_items oi ON oi.order_id = o.id
      LEFT JOIN sourcing_bundle_items sbi ON sbi.order_item_id = oi.id
      LEFT JOIN sourcing_bundles b ON b.id = sbi.bundle_id AND b.status::text <> 'cancelled'
     WHERE COALESCE(oi.work_order_id, o.work_order_id) = p_wo AND NOT o.for_stock AND NOT COALESCE(o.is_archived, false)
  ), per AS (
    SELECT order_id,
           count(DISTINCT item_id) FILTER (WHERE item_status <> 'cancelled') AS live,
           count(DISTINCT item_id) FILTER (WHERE item_status <> 'cancelled' AND bundle_status = 'fulfilled') AS delivered,
           bool_or(bundle_status IN ('ordered', 'approved')) AS ordered,
           bool_or(bundle_status IN ('drafting', 'submitted')) AS sourcing,
           bool_or(item_status = 'stock_pending_dispatch') AS from_store,
           min(expected_delivery_date) FILTER (WHERE bundle_status IN ('ordered', 'approved')) AS due,
           sum(quantity_actual * unit_price_actual) FILTER (WHERE bundle_status IS NOT NULL) AS actual,
           sum(quantity * unit_price_est) FILTER (WHERE item_status <> 'cancelled') AS est,
           string_agg(DISTINCT item_name, ', ') AS names,
           count(DISTINCT item_id) AS n_items
      FROM items GROUP BY order_id
  )
  SELECT 'purchase', o.id, o.request_code,
         COALESCE(left(p.names, 90), o.order_name),
         CASE WHEN p.n_items = 1 THEN (SELECT trim(trim_scale(i.quantity)::text || ' ' || coalesce(i.unit, '')) FROM items i WHERE i.order_id = o.id LIMIT 1)
              ELSE p.n_items || ' items' END
           || CASE WHEN EXISTS (SELECT 1 FROM order_items x WHERE x.order_id = o.id AND COALESCE(x.work_order_id, o.work_order_id) IS DISTINCT FROM p_wo)
                   THEN ' · part of the request' ELSE '' END,
         CASE WHEN p.live = 0 THEN 'cancelled' WHEN p.delivered >= p.live THEN 'done'
              WHEN p.delivered > 0 OR p.ordered OR p.sourcing OR p.from_store THEN 'moving' ELSE 'waiting' END,
         CASE WHEN p.live = 0 THEN 'Cancelled' WHEN p.delivered >= p.live THEN 'Delivered'
              WHEN p.delivered > 0 THEN 'Part delivered' WHEN p.ordered THEN 'Ordered'
              WHEN p.sourcing THEN 'Being sourced' WHEN p.from_store THEN 'From the store' ELSE 'Not ordered yet' END,
         p.due, COALESCE(NULLIF(p.actual, 0), p.est), (p.actual IS NULL OR p.actual = 0), o.created_at
    FROM orders o JOIN per p ON p.order_id = o.id
  UNION ALL
  SELECT 'labour', r.id, NULL,
         r.headcount || ' × ' || COALESCE(NULLIF(r.proposed_trade_english, ''), NULLIF(r.role_needed, ''), r.trade_tag, 'workers'),
         CASE WHEN r.start_date IS NULL THEN NULL WHEN r.end_date IS NULL OR r.end_date = r.start_date THEN to_char(r.start_date, 'DD Mon')
              ELSE to_char(r.start_date, 'DD Mon') || ' – ' || to_char(r.end_date, 'DD Mon') END,
         CASE WHEN r.status = 'rejected' THEN 'cancelled' WHEN r.closed_at IS NOT NULL THEN 'done'
              WHEN r.status = 'approved' THEN 'moving' ELSE 'waiting' END,
         CASE WHEN r.status = 'rejected' THEN 'Rejected' WHEN r.closed_at IS NOT NULL THEN 'Closed'
              WHEN r.status = 'approved' THEN 'Approved' || CASE WHEN COALESCE(r.headcount, 0) > 0 THEN ' · ' || COALESCE(r.slots_filled, 0) || ' of ' || r.headcount || ' found' ELSE '' END
              ELSE 'Waiting for approval' END,
         r.start_date, r.estimated_total_cost, true, r.created_at
    FROM labor_requisitions r WHERE r.work_order_id = p_wo
  UNION ALL
  SELECT 'transport', t.id, NULL,
         COALESCE(NULLIF(t.request_name, ''), NULLIF(t.trip_purpose, ''), 'Trip'),
         to_char(COALESCE(t.expected_delivery_date, t.requested_date), 'DD Mon'),
         CASE WHEN t.job_status = 'cancelled' THEN 'cancelled' WHEN t.job_status = 'completed' THEN 'done'
              WHEN t.job_status IN ('assigned', 'in_progress', 'en_route', 'loading') THEN 'moving' ELSE 'waiting' END,
         CASE WHEN t.job_status = 'cancelled' THEN 'Cancelled' WHEN t.job_status = 'completed' THEN 'Done'
              WHEN t.job_status IN ('assigned', 'in_progress', 'en_route', 'loading') THEN 'On its way'
              ELSE 'Not arranged yet' END,
         COALESCE(t.expected_delivery_date, t.requested_date), COALESCE(t.amount, t.quoted_fare),
         t.job_status IS DISTINCT FROM 'completed', t.created_at
    FROM transportation_requests t WHERE t.work_order_id = p_wo
  ORDER BY 11 DESC
$$;
REVOKE ALL ON FUNCTION public.work_order_requests(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.work_order_requests(uuid) TO authenticated;

-- The tidy-up: stock requests and requests split across jobs are not "no job".
CREATE OR REPLACE FUNCTION public.job_tidy_up()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_req jsonb; v_stale jsonb; v_linked int; v_all int;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  WITH mine AS (
    SELECT p.id, p.project_name FROM projects p WHERE job_tidy_allowed(p.id)
  ), open_jobs AS (
    SELECT w.project_id, jsonb_agg(jsonb_build_object('id', w.id, 'code', w.code, 'title', COALESCE(NULLIF(w.title, ''), w.scope_of_work), 'work_type', w.work_type)
             ORDER BY w.created_at DESC) AS jobs
      FROM work_orders w JOIN mine m ON m.id = w.project_id
     WHERE w.status IN ('requested', 'in_progress') GROUP BY w.project_id
  ), reqs AS (
    SELECT 'purchase' AS kind, o.id, o.request_code AS code,
           COALESCE((SELECT left(string_agg(oi.item_name, ', '), 90) FROM order_items oi WHERE oi.order_id = o.id AND oi.status <> 'cancelled'), o.order_name) AS what,
           o.project_id, o.created_at
      FROM orders o WHERE o.work_order_id IS NULL AND NOT o.for_stock AND o.created_at > now() - interval '30 days' AND NOT COALESCE(o.is_archived, false)
       AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.work_order_id IS NOT NULL)
    UNION ALL
    SELECT 'labour', r.id, NULL, r.headcount || ' × ' || COALESCE(NULLIF(r.proposed_trade_english, ''), NULLIF(r.role_needed, ''), r.trade_tag, 'workers'),
           r.project_id, r.created_at
      FROM labor_requisitions r WHERE r.work_order_id IS NULL AND r.created_at > now() - interval '30 days' AND r.status <> 'rejected'
    UNION ALL
    SELECT 'transport', t.id, NULL, COALESCE(NULLIF(t.request_name, ''), NULLIF(t.trip_purpose, ''), 'Trip'),
           t.project_id, t.created_at
      FROM transportation_requests t WHERE t.work_order_id IS NULL AND t.created_at > now() - interval '30 days' AND t.job_status IS DISTINCT FROM 'cancelled'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', r.kind, 'id', r.id, 'code', r.code, 'what', r.what,
           'project_id', r.project_id, 'project_name', m.project_name, 'created_at', r.created_at, 'jobs', j.jobs)
           ORDER BY r.created_at DESC), '[]'::jsonb)
    INTO v_req
    FROM reqs r JOIN mine m ON m.id = r.project_id JOIN open_jobs j ON j.project_id = r.project_id
   WHERE NOT EXISTS (SELECT 1 FROM request_job_skips s WHERE s.kind = r.kind AND s.request_id = r.id);

  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', w.id, 'code', w.code, 'title', COALESCE(NULLIF(w.title, ''), w.scope_of_work),
           'project_name', p.project_name, 'status', w.status, 'progress', w.current_progress_pct,
           'last_update', COALESCE(b.last_update_at, w.created_at),
           'open_requests', (SELECT count(*) FROM work_order_requests(w.id) x WHERE x.state IN ('waiting', 'moving')))
           ORDER BY COALESCE(b.last_update_at, w.created_at)), '[]'::jsonb)
    INTO v_stale
    FROM work_orders w JOIN projects p ON p.id = w.project_id
    LEFT JOIN v_work_order_board b ON b.work_order_id = w.id
   WHERE w.status IN ('requested', 'in_progress') AND job_tidy_allowed(w.project_id)
     AND COALESCE(b.last_update_at, w.created_at) < now() - interval '14 days';

  -- This week's purchase requests (not for stock) on my projects with an open job: how many name one.
  SELECT count(*) FILTER (WHERE o.work_order_id IS NOT NULL
                             OR EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.work_order_id IS NOT NULL)),
         count(*) INTO v_linked, v_all
    FROM orders o
   WHERE o.created_at > now() - interval '7 days' AND NOT COALESCE(o.is_archived, false) AND NOT o.for_stock AND job_tidy_allowed(o.project_id)
     AND EXISTS (SELECT 1 FROM work_orders w WHERE w.project_id = o.project_id AND w.status IN ('requested', 'in_progress'));

  RETURN jsonb_build_object('requests', v_req, 'stale', v_stale, 'linked_week', v_linked, 'all_week', v_all);
END $$;
REVOKE ALL ON FUNCTION public.job_tidy_up() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.job_tidy_up() TO authenticated;
