-- Requests for a job, and the PM's weekly tidy-up.
--
-- Purchase and labour requests already carry work_order_id; transport
-- requests get it here. work_order_requests() lists every request for one
-- job with a plain status, for the job page's "Requests for this job" panel
-- and its "Waiting for" bar. job_tidy_up() gives a PM the recent requests on
-- their projects that name no job, and their jobs with no update for two
-- weeks. link_request_to_job() and skip_request_job() are its two actions.

ALTER TABLE public.transportation_requests
  ADD COLUMN IF NOT EXISTS work_order_id uuid REFERENCES public.work_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS transportation_requests_work_order_idx ON public.transportation_requests(work_order_id);
CREATE INDEX IF NOT EXISTS orders_work_order_idx ON public.orders(work_order_id);
CREATE INDEX IF NOT EXISTS labor_requisitions_work_order_idx ON public.labor_requisitions(work_order_id);

-- "Not for a job": the tidy-up stops asking about it.
CREATE TABLE IF NOT EXISTS public.request_job_skips (
  kind text NOT NULL CHECK (kind IN ('purchase', 'labour', 'transport')),
  request_id uuid NOT NULL,
  reason text NOT NULL CHECK (reason IN ('stock', 'general')),
  skipped_by uuid DEFAULT auth.uid(),
  skipped_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (kind, request_id)
);
ALTER TABLE public.request_job_skips ENABLE ROW LEVEL SECURITY;
CREATE POLICY request_job_skips_read ON public.request_job_skips FOR SELECT USING ((SELECT auth.uid()) IS NOT NULL);

-- The project a request is on (purchase, labour or transport).
CREATE OR REPLACE FUNCTION public.request_project(p_kind text, p_id uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE p_kind
    WHEN 'purchase' THEN (SELECT project_id FROM orders WHERE id = p_id)
    WHEN 'labour' THEN (SELECT project_id FROM labor_requisitions WHERE id = p_id)
    WHEN 'transport' THEN (SELECT project_id FROM transportation_requests WHERE id = p_id)
  END
$$;

CREATE OR REPLACE FUNCTION public.job_tidy_allowed(p_project uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'operations_manager'), false)
      OR manages_project(p_project) OR is_site_foreman_for_project(p_project)
$$;

-- Say which job a request was for (or none: p_wo null). Same project only.
CREATE OR REPLACE FUNCTION public.link_request_to_job(p_kind text, p_id uuid, p_wo uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_proj uuid := request_project(p_kind, p_id); v_wo_proj uuid;
BEGIN
  IF p_kind NOT IN ('purchase', 'labour', 'transport') THEN RAISE EXCEPTION 'Unknown kind of request'; END IF;
  IF v_proj IS NULL AND NOT EXISTS (SELECT 1 FROM orders WHERE id = p_id UNION ALL SELECT 1 FROM labor_requisitions WHERE id = p_id UNION ALL SELECT 1 FROM transportation_requests WHERE id = p_id) THEN
    RAISE EXCEPTION 'Request not found';
  END IF;
  IF p_wo IS NOT NULL THEN
    SELECT project_id INTO v_wo_proj FROM work_orders WHERE id = p_wo;
    IF NOT FOUND THEN RAISE EXCEPTION 'Job not found'; END IF;
    IF v_proj IS DISTINCT FROM v_wo_proj THEN RAISE EXCEPTION 'That job is on another project'; END IF;
    IF NOT can_run_work_order(p_wo) THEN RAISE EXCEPTION 'Only the project''s team or operations can say which job a request was for'; END IF;
  ELSIF NOT job_tidy_allowed(v_proj) THEN
    RAISE EXCEPTION 'Only the project''s team or operations can change this';
  END IF;
  IF p_kind = 'purchase' THEN UPDATE orders SET work_order_id = p_wo WHERE id = p_id;
  ELSIF p_kind = 'labour' THEN UPDATE labor_requisitions SET work_order_id = p_wo WHERE id = p_id;
  ELSE UPDATE transportation_requests SET work_order_id = p_wo WHERE id = p_id;
  END IF;
  DELETE FROM request_job_skips WHERE kind = p_kind AND request_id = p_id;
END $$;

CREATE OR REPLACE FUNCTION public.skip_request_job(p_kind text, p_id uuid, p_reason text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT job_tidy_allowed(request_project(p_kind, p_id)) THEN RAISE EXCEPTION 'Only the project''s team or operations can change this'; END IF;
  INSERT INTO request_job_skips (kind, request_id, reason) VALUES (p_kind, p_id, p_reason)
  ON CONFLICT (kind, request_id) DO UPDATE SET reason = EXCLUDED.reason, skipped_by = auth.uid(), skipped_at = now();
END $$;

-- Every request for one job, newest first, with a plain status:
-- state = waiting (nothing happened yet) | moving (under way) | done | cancelled.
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
     WHERE o.work_order_id = p_wo AND NOT COALESCE(o.is_archived, false)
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
              ELSE p.n_items || ' items' END,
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

-- The PM's weekly tidy-up: last 30 days' requests on my projects that name no
-- job (where the project has an open job to name), and my open jobs with no
-- update for 14 days.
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
      FROM orders o WHERE o.work_order_id IS NULL AND o.created_at > now() - interval '30 days' AND NOT COALESCE(o.is_archived, false)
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

  -- This week's purchase requests on my projects with an open job: how many name one.
  SELECT count(*) FILTER (WHERE o.work_order_id IS NOT NULL), count(*) INTO v_linked, v_all
    FROM orders o
   WHERE o.created_at > now() - interval '7 days' AND NOT COALESCE(o.is_archived, false) AND job_tidy_allowed(o.project_id)
     AND EXISTS (SELECT 1 FROM work_orders w WHERE w.project_id = o.project_id AND w.status IN ('requested', 'in_progress'));

  RETURN jsonb_build_object('requests', v_req, 'stale', v_stale, 'linked_week', v_linked, 'all_week', v_all);
END $$;
REVOKE ALL ON FUNCTION public.job_tidy_up() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.job_tidy_up() TO authenticated;
REVOKE ALL ON FUNCTION public.link_request_to_job(text, uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.link_request_to_job(text, uuid, uuid) TO authenticated;
REVOKE ALL ON FUNCTION public.skip_request_job(text, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.skip_request_job(text, uuid, text) TO authenticated;
REVOKE ALL ON FUNCTION public.request_project(text, uuid) FROM public, anon;
REVOKE ALL ON FUNCTION public.job_tidy_allowed(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.job_tidy_allowed(uuid) TO authenticated;
