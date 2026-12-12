-- 589b: a bill can be placed as company overhead ("no bucket fits"); an order needs a project or bucket.
DROP FUNCTION IF EXISTS assign_cost_project(text, uuid, uuid);
CREATE OR REPLACE FUNCTION assign_cost_project(p_kind text, p_id uuid, p_project uuid, p_overhead boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_owner uuid;
  v_role text := COALESCE(get_user_role()::text, '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_project IS NULL AND NOT (p_overhead AND p_kind = 'expense') THEN
    RAISE EXCEPTION 'Pick a project or a cost bucket';
  END IF;
  SELECT owner_user_id INTO v_owner FROM v_costs_needing_project WHERE kind = p_kind AND id = p_id;
  IF v_role NOT IN ('admin', 'executive', 'finance', 'procurement_officer', 'operations_manager')
     AND auth.uid() IS DISTINCT FROM v_owner THEN
    RAISE EXCEPTION 'Only the purchaser, procurement, finance or admin can place this cost';
  END IF;
  IF p_kind = 'order' THEN
    UPDATE orders SET project_id = p_project WHERE id = p_id AND project_id IS NULL;
  ELSIF p_kind = 'expense' THEN
    UPDATE expenses SET project_id = p_project, is_overhead = (p_project IS NULL)
     WHERE id = p_id AND project_id IS NULL AND NOT is_overhead;
  ELSE
    RAISE EXCEPTION 'Unknown kind %', p_kind;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Already placed: refresh the list'; END IF;
END $$;
REVOKE ALL ON FUNCTION assign_cost_project(text, uuid, uuid, boolean) FROM public;
GRANT EXECUTE ON FUNCTION assign_cost_project(text, uuid, uuid, boolean) TO authenticated;
