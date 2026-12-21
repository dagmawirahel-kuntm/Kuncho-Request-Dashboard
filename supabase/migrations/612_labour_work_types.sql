-- 612: one name for each kind of tier 2 work, and labour seen on its work order.
--
-- * labour_work_types: the list a labour request picks its work from
--   (Zecolo · m, Ceramic · m², Scaffolding · fixed price…), so the same work
--   has one name and one unit. labor_requisitions.work_type_id points at it;
--   role_needed keeps the words as before. Old requests get their type from
--   a reviewed mapping (613), never from a guess here.
-- * The weekly tidy-up lists every OPEN labour request with no work order,
--   however old (not only the last 30 days), says when one looks like a copy
--   of another open request, and can close one that is done.
-- * work_order_labour(p_wo): each labour request on a work order with what
--   was measured or recorded, what it cost so far, and who did it.
-- Pay is not touched: amounts come from the pay sheets and pay lines as the
-- job's cost already does (v_work_order_labour).

CREATE TABLE IF NOT EXISTS public.labour_work_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  unit text,
  basis text NOT NULL DEFAULT 'per_volume' CHECK (basis IN ('per_volume', 'fixed_price', 'per_day')),
  name_am text,
  sort_order int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS labour_work_types_name_key ON public.labour_work_types (lower(name));
ALTER TABLE public.labour_work_types ENABLE ROW LEVEL SECURITY;
CREATE POLICY labour_work_types_read ON public.labour_work_types FOR SELECT TO authenticated USING (true);
CREATE POLICY labour_work_types_write ON public.labour_work_types FOR ALL TO authenticated
  USING (COALESCE(get_user_role()::text IN ('admin', 'operations_manager'), false) OR is_ops_manager())
  WITH CHECK (COALESCE(get_user_role()::text IN ('admin', 'operations_manager'), false) OR is_ops_manager());
GRANT SELECT ON public.labour_work_types TO authenticated;
GRANT INSERT, UPDATE ON public.labour_work_types TO authenticated;
REVOKE ALL ON public.labour_work_types FROM anon;

INSERT INTO public.labour_work_types (name, unit, basis, sort_order) VALUES
  ('Ceramic', 'm²', 'per_volume', 10), ('Granite', 'm²', 'per_volume', 20), ('Marble', 'm²', 'per_volume', 30),
  ('Zecolo', 'm', 'per_volume', 40), ('Skirting', 'm', 'per_volume', 50), ('Stair and landing', 'm', 'per_volume', 60),
  ('Door sill', 'm', 'per_volume', 70), ('Gypsum / ceiling board', 'm²', 'per_volume', 80), ('Armstrong ceiling', 'm²', 'per_volume', 90),
  ('SPC floor', 'm²', 'per_volume', 100), ('Carpet tile', 'm²', 'per_volume', 110), ('Chalk / plaster', 'm²', 'per_volume', 120),
  ('Filler', 'm²', 'per_volume', 130), ('Putty', 'm²', 'per_volume', 140), ('Prime coat', 'm²', 'per_volume', 150),
  ('Painting', 'm²', 'per_volume', 160), ('Screed', 'm²', 'per_volume', 170), ('Waterproofing', 'm²', 'per_volume', 180),
  ('Sticker / frosted film', 'm²', 'per_volume', 190), ('Banner', 'm²', 'per_volume', 200),
  ('Aluminium and glass', NULL, 'fixed_price', 210), ('Metal structure', NULL, 'fixed_price', 220), ('Electrical', NULL, 'fixed_price', 230),
  ('Sanitary / plumbing', NULL, 'fixed_price', 240), ('Scaffolding', NULL, 'fixed_price', 250),
  ('Loading, unloading and moving', NULL, 'fixed_price', 260), ('Concrete and civil work', NULL, 'fixed_price', 270),
  ('Cleaning', NULL, 'per_day', 280), ('Chiselling', NULL, 'per_day', 290)
ON CONFLICT DO NOTHING;

ALTER TABLE public.labor_requisitions ADD COLUMN IF NOT EXISTS work_type_id uuid REFERENCES public.labour_work_types(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS labor_requisitions_work_type_idx ON public.labor_requisitions(work_type_id) WHERE work_type_id IS NOT NULL;
COMMENT ON COLUMN public.labor_requisitions.work_type_id IS 'The kind of work, from labour_work_types (612). role_needed keeps the words typed.';

-- What a kind of work was last paid: per unit or for the job, newest first.
CREATE OR REPLACE FUNCTION public.labour_work_type_prices(p_type uuid, p_limit int DEFAULT 5)
RETURNS TABLE (requisition_id uuid, project_name text, created_on date, basis text, unit text, price numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT r.id, p.project_name, r.created_at::date, r.payment_basis, r.volume_unit,
         CASE WHEN r.payment_basis = 'per_volume' THEN r.unit_rate WHEN r.payment_basis = 'fixed_price' THEN r.fixed_price_amount ELSE r.estimated_day_rate END
    FROM labor_requisitions r LEFT JOIN projects p ON p.id = r.project_id
   WHERE r.work_type_id = p_type AND r.status <> 'rejected'
     AND CASE WHEN r.payment_basis = 'per_volume' THEN r.unit_rate WHEN r.payment_basis = 'fixed_price' THEN r.fixed_price_amount ELSE r.estimated_day_rate END IS NOT NULL
     AND auth.uid() IS NOT NULL
   ORDER BY r.created_at DESC LIMIT greatest(1, least(p_limit, 20))
$$;
REVOKE ALL ON FUNCTION public.labour_work_type_prices(uuid, int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.labour_work_type_prices(uuid, int) TO authenticated;

-- Labour on a work order: one row per labour request on it.
CREATE OR REPLACE FUNCTION public.work_order_labour(p_wo uuid)
RETURNS TABLE (requisition_id uuid, work text, work_type text, basis text, unit text, who text, open boolean,
               measured numeric, percent_done numeric, days numeric, last_recorded date, weeks int,
               paid numeric, recorded_not_paid numeric, per_unit numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH r AS (
    SELECT r.* FROM labor_requisitions r
     WHERE r.work_order_id = p_wo AND r.status <> 'rejected'
       AND EXISTS (SELECT 1 FROM work_orders w WHERE w.id = p_wo AND (can_run_work_order(w.id) OR can_see_job_costs()))
  ), e AS (
    SELECT e.labor_requisition_id AS rid, sum(e.quantity) AS qty, max(e.percent_done) AS pct,
           count(DISTINCT (e.work_date, e.staff_id)) FILTER (WHERE e.hours IS NOT NULL OR e.quantity IS NULL AND e.percent_done IS NULL) AS person_days,
           max(e.work_date) AS last, count(DISTINCT date_trunc('week', e.work_date)) AS weeks
      FROM labour_work_entries e JOIN r ON r.id = e.labor_requisition_id GROUP BY 1
  ), c AS (
    SELECT l.labor_requisition_id AS rid, l.confirmed_cost, l.recorded_cost FROM v_work_order_labour l WHERE l.work_order_id = p_wo
  )
  SELECT r.id,
         COALESCE(NULLIF(trim(r.proposed_trade_english), ''), NULLIF(trim(r.role_needed), ''), r.trade_tag, 'Labour'),
         t.name, r.payment_basis, COALESCE(r.volume_unit, t.unit),
         COALESCE((SELECT v.vendor_name || ', crew' FROM vendors v WHERE v.id = r.gang_leader_vendor_id),
                  (SELECT string_agg(DISTINCT s.employee_name, ', ') FROM labor_allocations a JOIN staff s ON s.id = a.staff_id WHERE a.labor_requisition_id = r.id),
                  (SELECT string_agg(DISTINCT s.employee_name, ', ') FROM labor_requisition_workers w JOIN staff s ON s.id = w.staff_id WHERE w.requisition_id = r.id)),
         r.status = 'approved' AND r.closed_at IS NULL,
         CASE WHEN r.payment_basis = 'per_volume' THEN e.qty END,
         CASE WHEN r.payment_basis = 'fixed_price' THEN e.pct END,
         CASE WHEN r.payment_basis = 'per_day' THEN e.person_days END,
         e.last, COALESCE(e.weeks, 0)::int,
         CASE WHEN can_see_job_costs() THEN COALESCE(c.confirmed_cost, 0) END,
         CASE WHEN can_see_job_costs() THEN COALESCE(c.recorded_cost, 0) END,
         CASE WHEN can_see_job_costs() AND r.payment_basis = 'per_volume' AND COALESCE(e.qty, 0) > 0
              THEN round((COALESCE(c.confirmed_cost, 0) + COALESCE(c.recorded_cost, 0)) / e.qty, 2) END
    FROM r LEFT JOIN e ON e.rid = r.id LEFT JOIN c ON c.rid = r.id LEFT JOIN labour_work_types t ON t.id = r.work_type_id
   ORDER BY (r.status = 'approved' AND r.closed_at IS NULL) DESC, e.last DESC NULLS LAST, r.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.work_order_labour(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.work_order_labour(uuid) TO authenticated;

-- The weekly tidy-up (611), with every open labour request and copies flagged.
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
           o.project_id, o.created_at, NULL::boolean AS open, NULL::uuid AS copy_of
      FROM orders o WHERE o.work_order_id IS NULL AND NOT o.for_stock AND o.created_at > now() - interval '30 days' AND NOT COALESCE(o.is_archived, false)
       AND NOT EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.work_order_id IS NOT NULL)
    UNION ALL
    -- Labour: the last 30 days, and every request still open however old (612).
    SELECT 'labour', r.id, NULL,
           r.headcount || ' × ' || COALESCE(NULLIF(trim(r.proposed_trade_english), ''), NULLIF(trim(r.role_needed), ''), r.trade_tag, 'workers')
             || CASE WHEN r.payment_basis = 'per_volume' AND r.unit_rate IS NOT NULL THEN ' · ' || trim_scale(r.unit_rate)::text || '/' || COALESCE(r.volume_unit, 'unit')
                     WHEN r.payment_basis = 'fixed_price' THEN ' · fixed price' ELSE '' END,
           r.project_id, r.created_at, (r.status = 'approved' AND r.closed_at IS NULL),
           -- Looks like a copy: an earlier open request on the project for the same work at the same price.
           (SELECT x.id FROM labor_requisitions x
             WHERE x.project_id = r.project_id AND x.id <> r.id AND x.status = 'approved' AND x.closed_at IS NULL
               AND x.created_at < r.created_at AND x.payment_basis = r.payment_basis
               AND lower(trim(COALESCE(NULLIF(trim(x.proposed_trade_english), ''), NULLIF(trim(x.role_needed), ''), x.trade_tag, '')))
                 = lower(trim(COALESCE(NULLIF(trim(r.proposed_trade_english), ''), NULLIF(trim(r.role_needed), ''), r.trade_tag, '')))
               AND x.unit_rate IS NOT DISTINCT FROM r.unit_rate AND x.fixed_price_amount IS NOT DISTINCT FROM r.fixed_price_amount
             ORDER BY x.created_at LIMIT 1)
      FROM labor_requisitions r
     WHERE r.work_order_id IS NULL AND r.status <> 'rejected'
       AND (r.created_at > now() - interval '30 days' OR (r.status = 'approved' AND r.closed_at IS NULL))
    UNION ALL
    SELECT 'transport', t.id, NULL, COALESCE(NULLIF(t.request_name, ''), NULLIF(t.trip_purpose, ''), 'Trip'),
           t.project_id, t.created_at, NULL::boolean, NULL::uuid
      FROM transportation_requests t WHERE t.work_order_id IS NULL AND t.created_at > now() - interval '30 days' AND t.job_status IS DISTINCT FROM 'cancelled'
  )
  SELECT COALESCE(jsonb_agg(jsonb_build_object('kind', r.kind, 'id', r.id, 'code', r.code, 'what', r.what,
           'project_id', r.project_id, 'project_name', m.project_name, 'created_at', r.created_at, 'jobs', j.jobs,
           'open', r.open, 'copy_of', r.copy_of)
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
