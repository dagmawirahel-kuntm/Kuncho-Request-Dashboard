-- 615: a control panel for admin and operations: see the tidy-up choices,
-- price changes and closed labour requests people made, and undo them; and
-- keep the work types list.
--
-- * request_job_link_log: link_request_to_job() now writes who put a request
--   under which job (and what it was under before), so it can be undone.
-- * control_panel_feed(days): the last N days of choices, price changes and
--   closed labour requests, each with who, when and whether it can be undone.
-- * undo_request_skip(), undo_request_link(), undo_labour_price_change(),
--   reopen_labor_requisition(): each puts back what was there before, and
--   refuses if something has changed since.

CREATE OR REPLACE FUNCTION public.control_panel_allowed()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'operations_manager'), false) OR is_ops_manager()
$$;
REVOKE ALL ON FUNCTION public.control_panel_allowed() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.control_panel_allowed() TO authenticated;

CREATE TABLE IF NOT EXISTS public.request_job_link_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('purchase', 'labour', 'transport')),
  request_id uuid NOT NULL,
  old_work_order_id uuid,
  new_work_order_id uuid,
  linked_by uuid DEFAULT auth.uid(),
  linked_at timestamptz NOT NULL DEFAULT now(),
  undone_at timestamptz,
  undone_by uuid
);
CREATE INDEX IF NOT EXISTS request_job_link_log_at_idx ON public.request_job_link_log(linked_at DESC);
ALTER TABLE public.request_job_link_log ENABLE ROW LEVEL SECURITY;
CREATE POLICY request_job_link_log_read ON public.request_job_link_log FOR SELECT TO authenticated USING (control_panel_allowed());
GRANT SELECT ON public.request_job_link_log TO authenticated;
REVOKE ALL ON public.request_job_link_log FROM anon;

ALTER TABLE public.labour_price_changes ADD COLUMN IF NOT EXISTS undone_at timestamptz;
ALTER TABLE public.labour_price_changes ADD COLUMN IF NOT EXISTS undone_by uuid;

-- link_request_to_job (610), now keeping a record of each change.
CREATE OR REPLACE FUNCTION public.link_request_to_job(p_kind text, p_id uuid, p_wo uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_proj uuid := request_project(p_kind, p_id); v_wo_proj uuid; v_old uuid;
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
  v_old := CASE p_kind WHEN 'purchase' THEN (SELECT work_order_id FROM orders WHERE id = p_id)
                       WHEN 'labour' THEN (SELECT work_order_id FROM labor_requisitions WHERE id = p_id)
                       ELSE (SELECT work_order_id FROM transportation_requests WHERE id = p_id) END;
  IF p_kind = 'purchase' THEN UPDATE orders SET work_order_id = p_wo WHERE id = p_id;
  ELSIF p_kind = 'labour' THEN UPDATE labor_requisitions SET work_order_id = p_wo WHERE id = p_id;
  ELSE UPDATE transportation_requests SET work_order_id = p_wo WHERE id = p_id;
  END IF;
  DELETE FROM request_job_skips WHERE kind = p_kind AND request_id = p_id;
  IF v_old IS DISTINCT FROM p_wo THEN
    INSERT INTO request_job_link_log (kind, request_id, old_work_order_id, new_work_order_id) VALUES (p_kind, p_id, v_old, p_wo);
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.link_request_to_job(text, uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.link_request_to_job(text, uuid, uuid) TO authenticated;

-- A request's words for the panel: what it is and where.
CREATE OR REPLACE FUNCTION public.control_request_label(p_kind text, p_id uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE p_kind
    WHEN 'purchase' THEN (SELECT COALESCE(o.request_code, o.order_name) || COALESCE(' · ' || left((SELECT string_agg(oi.item_name, ', ') FROM order_items oi WHERE oi.order_id = o.id), 60), '') FROM orders o WHERE o.id = p_id)
    WHEN 'labour' THEN (SELECT COALESCE(t.name, NULLIF(trim(r.proposed_trade_english), ''), NULLIF(trim(r.role_needed), ''), 'Labour')
                          || COALESCE(' · ' || (SELECT string_agg(DISTINCT s.employee_name, ', ') FROM labor_allocations a JOIN staff s ON s.id = a.staff_id WHERE a.labor_requisition_id = r.id), '')
                          FROM labor_requisitions r LEFT JOIN labour_work_types t ON t.id = r.work_type_id WHERE r.id = p_id)
    ELSE (SELECT COALESCE(NULLIF(t.request_name, ''), NULLIF(t.trip_purpose, ''), 'Trip') FROM transportation_requests t WHERE t.id = p_id) END
$$;
REVOKE ALL ON FUNCTION public.control_request_label(text, uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.control_panel_feed(p_days int DEFAULT 60)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_since timestamptz := now() - make_interval(days => greatest(1, least(p_days, 366))); v jsonb;
BEGIN
  IF NOT control_panel_allowed() THEN RAISE EXCEPTION 'The control panel is for admin and operations'; END IF;
  SELECT jsonb_build_object(
    'choices', COALESCE((SELECT jsonb_agg(x ORDER BY x->>'at' DESC) FROM (
        SELECT jsonb_build_object('type', 'skip', 'id', s.kind || ':' || s.request_id, 'kind', s.kind, 'request_id', s.request_id,
                 'what', control_request_label(s.kind, s.request_id), 'project', p.project_name,
                 'choice', CASE s.reason WHEN 'stock' THEN 'For stock' ELSE CASE s.kind WHEN 'labour' THEN 'Site general' ELSE 'No job' END END,
                 'by', u.full_name, 'at', s.skipped_at, 'can_undo', true) AS x
          FROM request_job_skips s LEFT JOIN user_profiles u ON u.id = s.skipped_by
          LEFT JOIN projects p ON p.id = request_project(s.kind, s.request_id)
         WHERE s.skipped_at > v_since
        UNION ALL
        SELECT jsonb_build_object('type', 'link', 'id', l.id, 'kind', l.kind, 'request_id', l.request_id,
                 'what', control_request_label(l.kind, l.request_id), 'project', p.project_name,
                 'choice', CASE WHEN l.new_work_order_id IS NULL THEN 'Taken off ' || COALESCE(wo.code, 'its job')
                                ELSE 'Put under ' || COALESCE(wn.code, '') || COALESCE(' · ' || COALESCE(NULLIF(wn.title, ''), wn.scope_of_work), '') END,
                 'by', u.full_name, 'at', l.linked_at, 'undone_at', l.undone_at,
                 'can_undo', l.undone_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM request_job_link_log l2 WHERE l2.kind = l.kind AND l2.request_id = l.request_id AND l2.linked_at > l.linked_at)) AS x
          FROM request_job_link_log l LEFT JOIN user_profiles u ON u.id = l.linked_by
          LEFT JOIN work_orders wn ON wn.id = l.new_work_order_id LEFT JOIN work_orders wo ON wo.id = l.old_work_order_id
          LEFT JOIN projects p ON p.id = request_project(l.kind, l.request_id)
         WHERE l.linked_at > v_since) q), '[]'::jsonb),
    'prices', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', c.id, 'request_id', c.labor_requisition_id,
                 'what', control_request_label('labour', c.labor_requisition_id), 'project', p.project_name,
                 'basis', r.payment_basis, 'unit', r.volume_unit, 'old', c.old_price, 'new', c.new_price, 'reason', c.reason, 'note', c.note,
                 'week_of', c.week_of, 'by', c.changed_by_name, 'at', c.changed_at, 'undone_at', c.undone_at,
                 'can_undo', c.undone_at IS NULL AND r.closed_at IS NULL
                   AND (CASE WHEN r.payment_basis = 'per_volume' THEN r.unit_rate ELSE r.fixed_price_amount END) IS NOT DISTINCT FROM c.new_price
                   AND NOT EXISTS (SELECT 1 FROM labour_price_changes c2 WHERE c2.labor_requisition_id = c.labor_requisition_id AND c2.changed_at > c.changed_at AND c2.undone_at IS NULL))
               ORDER BY c.changed_at DESC)
          FROM labour_price_changes c JOIN labor_requisitions r ON r.id = c.labor_requisition_id LEFT JOIN projects p ON p.id = r.project_id
         WHERE c.changed_at > v_since), '[]'::jsonb),
    'closed', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', r.id, 'what', control_request_label('labour', r.id), 'project', p.project_name,
                 'reason', r.close_reason, 'by', u.full_name, 'at', r.closed_at,
                 'work_order', wo.code, 'can_undo', true)
               ORDER BY r.closed_at DESC)
          FROM labor_requisitions r LEFT JOIN projects p ON p.id = r.project_id LEFT JOIN user_profiles u ON u.id = r.closed_by
          LEFT JOIN work_orders wo ON wo.id = r.work_order_id
         WHERE r.closed_at > v_since), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $$;
REVOKE ALL ON FUNCTION public.control_panel_feed(int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.control_panel_feed(int) TO authenticated;

CREATE OR REPLACE FUNCTION public.undo_request_skip(p_kind text, p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_reason text;
BEGIN
  IF NOT control_panel_allowed() THEN RAISE EXCEPTION 'The control panel is for admin and operations'; END IF;
  DELETE FROM request_job_skips WHERE kind = p_kind AND request_id = p_id RETURNING reason INTO v_reason;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'That choice is already gone'; END IF;
  -- "For stock" also marked the purchase request as stock (611): take that off too.
  IF p_kind = 'purchase' AND v_reason = 'stock' THEN UPDATE orders SET for_stock = false WHERE id = p_id; END IF;
END $$;
REVOKE ALL ON FUNCTION public.undo_request_skip(text, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.undo_request_skip(text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.undo_request_link(p_log uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE l request_job_link_log%ROWTYPE; v_now uuid;
BEGIN
  IF NOT control_panel_allowed() THEN RAISE EXCEPTION 'The control panel is for admin and operations'; END IF;
  SELECT * INTO l FROM request_job_link_log WHERE id = p_log FOR UPDATE;
  IF NOT FOUND OR l.undone_at IS NOT NULL THEN RAISE EXCEPTION 'That choice is already undone'; END IF;
  v_now := CASE l.kind WHEN 'purchase' THEN (SELECT work_order_id FROM orders WHERE id = l.request_id)
                       WHEN 'labour' THEN (SELECT work_order_id FROM labor_requisitions WHERE id = l.request_id)
                       ELSE (SELECT work_order_id FROM transportation_requests WHERE id = l.request_id) END;
  IF v_now IS DISTINCT FROM l.new_work_order_id THEN RAISE EXCEPTION 'It has been moved again since: undo the later change first'; END IF;
  IF l.kind = 'purchase' THEN UPDATE orders SET work_order_id = l.old_work_order_id WHERE id = l.request_id;
  ELSIF l.kind = 'labour' THEN UPDATE labor_requisitions SET work_order_id = l.old_work_order_id WHERE id = l.request_id;
  ELSE UPDATE transportation_requests SET work_order_id = l.old_work_order_id WHERE id = l.request_id;
  END IF;
  UPDATE request_job_link_log SET undone_at = now(), undone_by = auth.uid() WHERE id = p_log;
END $$;
REVOKE ALL ON FUNCTION public.undo_request_link(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.undo_request_link(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.undo_labour_price_change(p_change uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c labour_price_changes%ROWTYPE; r labor_requisitions%ROWTYPE; v_now numeric;
BEGIN
  IF NOT control_panel_allowed() THEN RAISE EXCEPTION 'The control panel is for admin and operations'; END IF;
  SELECT * INTO c FROM labour_price_changes WHERE id = p_change FOR UPDATE;
  IF NOT FOUND OR c.undone_at IS NOT NULL THEN RAISE EXCEPTION 'That price change is already undone'; END IF;
  SELECT * INTO r FROM labor_requisitions WHERE id = c.labor_requisition_id FOR UPDATE;
  IF r.closed_at IS NOT NULL THEN RAISE EXCEPTION 'The labour request is closed: reopen it first'; END IF;
  IF EXISTS (SELECT 1 FROM labour_price_changes c2 WHERE c2.labor_requisition_id = c.labor_requisition_id AND c2.changed_at > c.changed_at AND c2.undone_at IS NULL) THEN
    RAISE EXCEPTION 'The price was changed again since: undo the later change first';
  END IF;
  v_now := CASE WHEN r.payment_basis = 'per_volume' THEN r.unit_rate ELSE r.fixed_price_amount END;
  IF v_now IS DISTINCT FROM c.new_price THEN RAISE EXCEPTION 'The price is no longer %: it was changed another way', trim_scale(c.new_price); END IF;
  IF c.old_price IS NULL THEN RAISE EXCEPTION 'There was no price before to go back to'; END IF;
  IF r.payment_basis = 'per_volume' THEN UPDATE labor_requisitions SET unit_rate = c.old_price WHERE id = r.id;
  ELSE UPDATE labor_requisitions SET fixed_price_amount = c.old_price WHERE id = r.id; END IF;
  UPDATE labour_price_changes SET undone_at = now(), undone_by = auth.uid() WHERE id = p_change;
  RETURN jsonb_build_object('price', c.old_price,
    'unpaid_days', (SELECT count(*) FROM labour_work_entries e WHERE e.labor_requisition_id = r.id AND e.pay_sheet_id IS NULL));
END $$;
REVOKE ALL ON FUNCTION public.undo_labour_price_change(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.undo_labour_price_change(uuid) TO authenticated;

-- Reopen a closed labour request: open again, and the workers the closing ended
-- (completed that day) are back on it. Its crew on the work order is not.
CREATE OR REPLACE FUNCTION public.reopen_labor_requisition(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r labor_requisitions%ROWTYPE; v_n int := 0;
BEGIN
  IF NOT control_panel_allowed() THEN RAISE EXCEPTION 'The control panel is for admin and operations'; END IF;
  SELECT * INTO r FROM labor_requisitions WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Labour request not found'; END IF;
  IF r.closed_at IS NULL THEN RAISE EXCEPTION 'It is already open'; END IF;
  UPDATE labor_allocations SET status = 'active', end_date = NULL
   WHERE labor_requisition_id = p_id AND status = 'completed' AND end_date = r.closed_at::date;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  UPDATE labor_requisitions SET closed_at = NULL, closed_by = NULL, close_reason = NULL,
         end_date = CASE WHEN end_date = r.closed_at::date THEN NULL ELSE end_date END
   WHERE id = p_id;
  UPDATE labor_commitments SET status = 'active', updated_at = now() WHERE labor_requisition_id = p_id AND status = 'closed';
  RETURN jsonb_build_object('workers_back', v_n);
END $$;
REVOKE ALL ON FUNCTION public.reopen_labor_requisition(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.reopen_labor_requisition(uuid) TO authenticated;
