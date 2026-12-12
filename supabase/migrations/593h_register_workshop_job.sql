-- 593h: registering a workshop job and its crew in one step. Whoever may
-- create work orders (admin, executive, operations, PMs) can register one
-- for any project, the Workshop bucket included; the crew joins that day.
CREATE OR REPLACE FUNCTION register_workshop_job(p_project uuid, p_title text, p_note text, p_due date, p_lead uuid, p_staff uuid[])
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid; v_code text; s uuid;
BEGIN
  IF NOT (COALESCE(get_user_role()::text IN ('admin', 'executive', 'operations_manager', 'project_manager'), false) OR is_ops_manager()) THEN
    RAISE EXCEPTION 'Only PMs, operations and admin register workshop jobs';
  END IF;
  IF p_project IS NULL THEN RAISE EXCEPTION 'Pick the project'; END IF;
  IF NULLIF(btrim(p_title), '') IS NULL THEN RAISE EXCEPTION 'Say what the job is'; END IF;
  INSERT INTO work_orders (work_type, project_id, title, scope_of_work, status, requested_by, assigned_lead_staff_id, target_completion_date)
  VALUES ('workshop', p_project, btrim(p_title), COALESCE(NULLIF(btrim(p_note), ''), btrim(p_title)), 'requested', auth.uid(), p_lead, p_due)
  RETURNING id, code INTO v_id, v_code;
  FOREACH s IN ARRAY COALESCE(p_staff, '{}') LOOP
    IF s IS DISTINCT FROM p_lead THEN
      PERFORM join_work_order_crew(v_id, s, addis_today(), NULL, NULL);  -- the starting crew
    END IF;
  END LOOP;
  RETURN jsonb_build_object('id', v_id, 'code', v_code);
END $$;
REVOKE ALL ON FUNCTION register_workshop_job(uuid, text, text, date, uuid, uuid[]) FROM public;
GRANT EXECUTE ON FUNCTION register_workshop_job(uuid, text, text, date, uuid, uuid[]) TO authenticated;
