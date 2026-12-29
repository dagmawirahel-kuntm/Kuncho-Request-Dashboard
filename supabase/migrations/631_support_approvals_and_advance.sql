-- 631: supporting parts approve their own work, and a won deal raises its advance request.
--
-- 1. Supporting-part approvals. A work order done by a supporting department
--    (its department is not the job's lead department, and the department is
--    on the job's supporting parts) is run and signed off by whoever runs that
--    part. If the job owner runs it, the department head signs instead, so no
--    one approves their own entry. Labour hiring stays with operations, HR and
--    admin; overtime stays with HR; pay requests stay with finance.
-- 2. Advance request. Marking a deal won saves an advance payment request to
--    the client (the quote's advance share, 30% if it names none), unless the
--    proof of the win is a paid advance or an advance is already requested.
--    It is saved, not sent: finance checks it and sends it from its page.

CREATE OR REPLACE FUNCTION support_work_order_approver(p_wo uuid) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT support_part_approver(w.project_id, w.department_id)
    FROM work_orders w JOIN projects p ON p.id = w.project_id
   WHERE w.id = p_wo AND w.department_id IS NOT NULL
     AND w.department_id IS DISTINCT FROM p.lead_department_id
     AND EXISTS (SELECT 1 FROM project_support_departments s
                  WHERE s.project_id = w.project_id AND s.department_id = w.department_id)
$$;
COMMENT ON FUNCTION support_work_order_approver(uuid) IS 'Who signs off a supporting department''s work order (631): the part''s runner, or the department head when the job owner runs it. NULL when the work order is the job''s own.';

CREATE OR REPLACE FUNCTION is_support_work_order(p_wo uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM work_orders w JOIN projects p ON p.id = w.project_id
                  JOIN project_support_departments s ON s.project_id = w.project_id AND s.department_id = w.department_id
                 WHERE w.id = p_wo AND w.department_id IS DISTINCT FROM p.lead_department_id)
$$;

CREATE OR REPLACE FUNCTION runs_support_work_order(p_wo uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT current_staff_id() IS NOT NULL
     AND (current_staff_id() = support_work_order_approver(p_wo)
          OR EXISTS (SELECT 1 FROM work_orders w JOIN project_support_departments s
                       ON s.project_id = w.project_id AND s.department_id = w.department_id
                      WHERE w.id = p_wo AND s.runner_staff_id = current_staff_id()))
$$;

-- The part's runner can run its work orders (crew, progress, items), as the job owner can.
CREATE OR REPLACE FUNCTION public.can_run_work_order(p_wo uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE((get_user_role() IN ('admin', 'executive', 'operations_manager', 'project_manager') OR is_ops_manager()), false)
      OR EXISTS (SELECT 1 FROM work_orders w WHERE w.id = p_wo
                 AND (manages_project(w.project_id) OR is_site_foreman_for_project(w.project_id)))
      OR COALESCE(runs_support_work_order(p_wo), false)
$function$;

-- Who signs a work order's attendance sheet: on a supporting part, its approver
-- (not the job owner); on the job's own work, the job owner as before.
CREATE OR REPLACE FUNCTION can_sign_wo_sheet(p_wo uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'operations_manager'), false) OR COALESCE(is_ops_manager(), false)
      OR CASE WHEN is_support_work_order(p_wo)
              THEN current_staff_id() IS NOT NULL AND current_staff_id() = support_work_order_approver(p_wo)
              ELSE (SELECT COALESCE(manages_project(w.project_id), false) FROM work_orders w WHERE w.id = p_wo) END
$$;
GRANT EXECUTE ON FUNCTION can_sign_wo_sheet(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION support_work_order_approver(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.sign_wo_attendance_sheet(p_wo uuid, p_week date, p_days jsonb, p_photo text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  w work_orders%ROWTYPE; v_week date := p_week - (extract(isodow FROM p_week)::int - 1);
  v_crew uuid[]; d date; v_people jsonb; v_res jsonb; v_skipped jsonb := '[]'::jsonb; v_days int := 0; v_name text;
BEGIN
  SELECT * INTO w FROM work_orders WHERE id = p_wo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
  IF w.work_type <> 'site' THEN RAISE EXCEPTION 'The attendance sheet is for site work orders'; END IF;
  IF w.status = 'cancelled' THEN RAISE EXCEPTION 'This work order is cancelled'; END IF;
  IF NOT can_sign_wo_sheet(p_wo) THEN
    IF is_support_work_order(p_wo) THEN
      RAISE EXCEPTION 'This is a supporting department''s part: % signs its attendance sheet',
        COALESCE((SELECT employee_name FROM staff WHERE id = support_work_order_approver(p_wo)), 'the department head');
    END IF;
    RAISE EXCEPTION 'Only the project''s PM (or operations) signs the attendance sheet';
  END IF;
  IF p_photo IS NULL OR p_photo !~ ('^site-week-sheets/' || w.project_id::text || '/') THEN
    RAISE EXCEPTION 'Add the photo of the signed sheet';
  END IF;
  -- Our staff on its crew in that week (not casual workers: they are paid from day sheets).
  SELECT array_agg(DISTINCT c.staff_id) INTO v_crew
    FROM work_order_crew c JOIN staff s ON s.id = c.staff_id
   WHERE c.work_order_id = p_wo AND COALESCE(s.employment_type, '') <> 'tier_2_casual'
     AND (c.removed_at IS NULL OR c.removed_at::date >= v_week);
  IF v_crew IS NULL THEN RAISE EXCEPTION 'None of our staff is on this work order''s crew: add them first'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_days, '[]'::jsonb)) x
              WHERE NOT ((x->>'staff_id')::uuid = ANY (v_crew))
                 OR (x->>'date')::date NOT BETWEEN v_week AND v_week + 5) THEN
    RAISE EXCEPTION 'The sheet has someone not on the crew, or a day outside Monday to Saturday of that week';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_days, '[]'::jsonb)) x WHERE (x->>'date')::date > addis_today()) THEN
    RAISE EXCEPTION 'A day on the sheet hasn''t come yet';
  END IF;
  FOR d IN SELECT generate_series(v_week, LEAST(v_week + 5, addis_today()), interval '1 day')::date LOOP
    SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_people FROM (
      SELECT jsonb_build_object('staff_id', sa.staff_id,
               'am', COALESCE((sa.site_info->>'am')::boolean, sa.status = 'field'),
               'pm', COALESCE((sa.site_info->>'pm')::boolean, sa.pm_status = 'field')) AS p
        FROM staff_attendance sa
       WHERE sa.work_date = d AND sa.place = 'site' AND sa.project_id = w.project_id AND NOT (sa.staff_id = ANY (v_crew))
      UNION ALL
      SELECT jsonb_build_object('staff_id', x->>'staff_id', 'am', COALESCE((x->>'am')::boolean, false), 'pm', COALESCE((x->>'pm')::boolean, false))
        FROM jsonb_array_elements(COALESCE(p_days, '[]'::jsonb)) x WHERE (x->>'date')::date = d
    ) q;
    v_res := record_site_staff(w.project_id, d, v_people);
    v_days := v_days + 1;
    v_skipped := v_skipped || COALESCE((SELECT jsonb_agg(s || jsonb_build_object('date', d)) FROM jsonb_array_elements(v_res->'skipped') s), '[]'::jsonb);
  END LOOP;
  SELECT full_name INTO v_name FROM user_profiles WHERE id = auth.uid();
  INSERT INTO wo_attendance_sheets (work_order_id, week_of, days, photo_path, signed_by_name, skipped)
  VALUES (p_wo, v_week, COALESCE(p_days, '[]'::jsonb), p_photo, v_name, v_skipped)
  ON CONFLICT (work_order_id, week_of) DO UPDATE
    SET days = EXCLUDED.days, photo_path = EXCLUDED.photo_path, signed_at = now(), signed_by = auth.uid(),
        signed_by_name = EXCLUDED.signed_by_name, skipped = EXCLUDED.skipped;
  RETURN jsonb_build_object('days', v_days, 'skipped', v_skipped);
END $function$;

-- 2. The advance request a won deal raises.
ALTER TABLE opportunities
  ADD COLUMN IF NOT EXISTS advance_request_id uuid REFERENCES client_payment_requests(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS advance_request_note text;
COMMENT ON COLUMN opportunities.advance_request_id IS 'The advance payment request saved when the deal was won (631).';
COMMENT ON COLUMN opportunities.advance_request_note IS 'Why no advance request was saved when the deal was won (631).';

INSERT INTO sales_settings (key, value, label)
SELECT 'default_advance_pct', 30, 'Advance asked when a deal is won and its quote names none (%)'
WHERE NOT EXISTS (SELECT 1 FROM sales_settings WHERE key = 'default_advance_pct');

CREATE OR REPLACE FUNCTION deal_raise_advance(p_opportunity uuid, p_proforma uuid, p_contract uuid, p_project uuid)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  o opportunities%ROWTYPE; pf proformas%ROWTYPE; v_basis numeric; v_pct numeric; v_id uuid; v_why text;
BEGIN
  SELECT * INTO o FROM opportunities WHERE id = p_opportunity;
  IF p_proforma IS NOT NULL THEN SELECT * INTO pf FROM proformas WHERE id = p_proforma; END IF;

  IF EXISTS (SELECT 1 FROM client_payment_requests r
              WHERE r.client_id = o.client_id AND r.kind = 'advance' AND r.status <> 'cancelled'
                AND (r.proforma_id = p_proforma OR r.contract_id = p_contract OR r.project_id = p_project)) THEN
    v_why := 'An advance is already requested for this job';
  ELSIF pf.id IS NOT NULL AND COALESCE(pf.shared, false) THEN
    v_why := 'The quote is a shared package: ask each paying client from the payment request page';
  ELSIF pf.id IS NOT NULL AND COALESCE(pf.total, 0) > 0 THEN
    v_basis := pf.total;
    v_pct := COALESCE(pf.collect_advance_pct, sales_setting('default_advance_pct', 30));
  ELSIF p_contract IS NOT NULL THEN
    SELECT contract_value INTO v_basis FROM contracts WHERE id = p_contract;
    v_pct := COALESCE((SELECT m.percent_of_contract_value FROM payment_milestones m
                        WHERE m.contract_id = p_contract AND m.kind = 'advance' ORDER BY m.created_at LIMIT 1),
                      sales_setting('default_advance_pct', 30));
    IF COALESCE(v_basis, 0) <= 0 THEN v_why := 'The contract has no value to take the advance from'; END IF;
  ELSE
    v_why := 'The deal has no quote or contract to take the advance from';
  END IF;
  IF v_why IS NULL AND COALESCE(v_pct, 0) <= 0 THEN v_why := 'The quote asks for no advance'; END IF;

  IF v_why IS NULL THEN
    BEGIN
      INSERT INTO client_payment_requests (client_id, proforma_id, contract_id, project_id, kind,
                                           basis_amount, percent, amount, title)
      VALUES (o.client_id, CASE WHEN pf.id IS NOT NULL AND COALESCE(pf.total, 0) > 0 THEN pf.id END,
              CASE WHEN pf.id IS NULL OR COALESCE(pf.total, 0) <= 0 THEN p_contract END,
              p_project, 'advance', v_basis, v_pct, round(v_basis * v_pct / 100, 2), 'Advance payment')
      RETURNING id INTO v_id;
    EXCEPTION WHEN OTHERS THEN
      v_why := SQLERRM;
    END;
  END IF;

  UPDATE opportunities SET advance_request_id = v_id, advance_request_note = v_why WHERE id = p_opportunity;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION deal_raise_advance(uuid, uuid, uuid, uuid) FROM public;

CREATE OR REPLACE FUNCTION deal_mark_won(
  p_opportunity uuid, p_proof text, p_project_id uuid DEFAULT NULL, p_project_name text DEFAULT NULL,
  p_contract_id uuid DEFAULT NULL, p_sale_id uuid DEFAULT NULL, p_po jsonb DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  o        opportunities%ROWTYPE;
  v_role   text := COALESCE(get_user_role()::text, '');
  v_pf     proformas%ROWTYPE;
  v_proj   uuid;
  v_head   uuid;
  v_po     uuid;
  v_dept   uuid;
  v_value  numeric;
  v_adv    uuid;
BEGIN
  IF v_role NOT IN ('sales', 'admin', 'executive', 'finance') THEN
    RAISE EXCEPTION 'Only sales, finance and executives can mark a deal won';
  END IF;
  SELECT * INTO o FROM opportunities WHERE id = p_opportunity FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deal not found'; END IF;
  IF o.stage IN ('won', 'handed_over') AND o.project_id IS NOT NULL THEN RETURN o.project_id; END IF;
  IF o.stage = 'lost' THEN RAISE EXCEPTION 'This deal is marked lost; reopen it first'; END IF;
  IF o.client_id IS NULL THEN RAISE EXCEPTION 'A won deal needs its client — add the client first'; END IF;
  v_dept := COALESCE(o.lead_department_id, job_nature_department(o.nature));
  IF v_dept IS NULL THEN RAISE EXCEPTION 'Pick the nature of the job first, so the job lands in the right department'; END IF;

  IF p_proof = 'client_po' THEN
    IF btrim(COALESCE(p_po->>'po_number', '')) = '' THEN RAISE EXCEPTION 'Enter the client''s PO number'; END IF;
  ELSIF p_proof = 'signed_contract' THEN
    IF NOT EXISTS (SELECT 1 FROM contracts WHERE id = p_contract_id AND client_id = o.client_id
                   AND status IN ('signed', 'active', 'completed')) THEN
      RAISE EXCEPTION 'Pick this client''s signed contract';
    END IF;
  ELSIF p_proof = 'advance_paid' THEN
    IF NOT EXISTS (SELECT 1 FROM sales WHERE id = p_sale_id AND client_id = o.client_id
                   AND NOT COALESCE(is_archived, false)
                   AND (sales_status = 'Paid' OR COALESCE(amount_received, 0) > 0)) THEN
      RAISE EXCEPTION 'Pick this client''s paid advance';
    END IF;
  ELSIF p_proof = 'proof_to_follow' THEN
    IF v_role NOT IN ('admin', 'executive') THEN
      RAISE EXCEPTION 'Only an executive can start a job before the proof arrives';
    END IF;
    IF btrim(COALESCE(p_note, '')) = '' THEN RAISE EXCEPTION 'Say why the job starts before the proof'; END IF;
  ELSE
    RAISE EXCEPTION 'Pick the proof: client PO, signed contract or advance paid';
  END IF;

  SELECT * INTO v_pf FROM proformas WHERE id = deal_base_proforma(o.id);
  v_value := COALESCE(v_pf.total, o.estimated_value);
  SELECT head_staff_id INTO v_head FROM job_departments WHERE id = v_dept;

  IF p_project_id IS NOT NULL THEN
    SELECT id INTO v_proj FROM projects WHERE id = p_project_id AND (client_id IS NULL OR client_id = o.client_id);
    IF v_proj IS NULL THEN RAISE EXCEPTION 'That project belongs to another client'; END IF;
    UPDATE projects SET
      client_id = COALESCE(client_id, o.client_id),
      lead_department_id = COALESCE(lead_department_id, v_dept),
      base_proforma_id = COALESCE(base_proforma_id, v_pf.id),
      project_manager_id = COALESCE(project_manager_id, o.owner_staff_id, v_head)
     WHERE id = v_proj;
  ELSE
    INSERT INTO projects (project_name, client_id, lead_department_id, base_proforma_id, project_manager_id,
                          contract_value, active_for_year, start_date)
    VALUES (COALESCE(NULLIF(btrim(p_project_name), ''), btrim(o.title)), o.client_id, v_dept, v_pf.id,
            COALESCE(o.owner_staff_id, v_head), v_value, true, NULL)
    RETURNING id INTO v_proj;
  END IF;

  -- A linked project with no contract and no value takes the won quote's
  -- value (the same path the contract sync uses, so the budget guard lets it).
  IF p_project_id IS NOT NULL AND v_value IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM contracts WHERE project_id = v_proj) THEN
    PERFORM set_config('kuncho.contract_sync', 'on', true);
    UPDATE projects SET contract_value = v_value WHERE id = v_proj AND COALESCE(contract_value, 0) = 0;
    PERFORM set_config('kuncho.contract_sync', 'off', true);
  END IF;

  INSERT INTO project_support_departments (project_id, department_id, runner_staff_id)
  SELECT v_proj, d.id, d.head_staff_id FROM job_departments d
   WHERE d.id = ANY (o.support_department_ids) AND d.id <> v_dept
  ON CONFLICT DO NOTHING;

  IF p_proof = 'client_po' THEN
    INSERT INTO client_pos (client_id, opportunity_id, project_id, po_number, po_value, po_date, document_url, document_name)
    VALUES (o.client_id, o.id, v_proj, btrim(p_po->>'po_number'), NULLIF(p_po->>'po_value', '')::numeric,
            NULLIF(p_po->>'po_date', '')::date, NULLIF(p_po->>'document_url', ''), NULLIF(p_po->>'document_name', ''))
    RETURNING id INTO v_po;
  ELSIF p_proof = 'signed_contract' THEN
    UPDATE contracts SET project_id = v_proj, opportunity_id = COALESCE(opportunity_id, o.id)
     WHERE id = p_contract_id AND project_id IS NULL;
  ELSIF p_proof = 'advance_paid' THEN
    UPDATE sales SET project_id = v_proj WHERE id = p_sale_id AND project_id IS NULL;
  END IF;

  UPDATE proformas SET project_id = v_proj WHERE opportunity_id = o.id AND project_id IS NULL;
  IF v_pf.id IS NOT NULL AND v_pf.status IN ('draft', 'sent') THEN
    UPDATE proformas SET status = 'accepted', accepted_at = COALESCE(accepted_at, now()) WHERE id = v_pf.id;
  END IF;

  PERFORM set_config('kuncho.deal_won', 'on', true);
  UPDATE opportunities SET
    stage = 'won', won_proof = p_proof,
    won_proof_note = CASE WHEN p_proof = 'proof_to_follow' THEN btrim(p_note)
                          WHEN p_proof = 'client_po' THEN 'PO ' || btrim(p_po->>'po_number') ELSE NULL END,
    won_at = now(), won_by = auth.uid(), project_id = v_proj, lead_department_id = v_dept,
    estimated_value = COALESCE(v_value, estimated_value)
   WHERE id = o.id;
  PERFORM set_config('kuncho.deal_won', 'off', true);

  -- 631: raise the advance request to the client, unless the advance is
  -- already in. It is saved, not sent: finance sends it from its page.
  IF p_proof <> 'advance_paid' THEN
    v_adv := deal_raise_advance(o.id, v_pf.id, CASE WHEN p_proof = 'signed_contract' THEN p_contract_id END, v_proj);
  END IF;
  RETURN v_proj;
END $$;
REVOKE ALL ON FUNCTION deal_mark_won(uuid, text, uuid, text, uuid, uuid, jsonb, text) FROM public;
GRANT EXECUTE ON FUNCTION deal_mark_won(uuid, text, uuid, text, uuid, uuid, jsonb, text) TO authenticated;