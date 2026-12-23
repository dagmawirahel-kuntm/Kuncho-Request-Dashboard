-- 620: One machine list.
--
-- The technician's asset list (Dec 2026: 78 machines and hand tools) goes
-- into Maintenance, and the places that kept their own empty lists read
-- from it: the store's Tools page, "Tools you hold", a person's assets and
-- finance's asset register.
--   1. A machine says what kind it is, its power, its condition, when it was
--      bought and on which purchase, and what is still to be checked on it.
--   2. Hand tools are given out to a person (and a job) and come back with
--      their condition; something broken goes straight to a repair job.
--   3. What a machine cost: only for those who see job costs.
--   4. Finance sees the machines worth registering as fixed assets. Nothing
--      goes into the books until finance registers it.

ALTER TABLE public.maint_machines
  ADD COLUMN IF NOT EXISTS kind text,
  ADD COLUMN IF NOT EXISTS is_tool boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS spec text,
  ADD COLUMN IF NOT EXISTS condition text CHECK (condition IN ('new', 'good', 'fair', 'poor')),
  ADD COLUMN IF NOT EXISTS purchase_date date,
  ADD COLUMN IF NOT EXISTS purchase_item_id uuid REFERENCES public.sourcing_bundle_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS to_check text;
COMMENT ON COLUMN public.maint_machines.to_check IS 'What someone still has to look at on the machine itself (serial, model, what it is). Empty when it is settled.';
CREATE INDEX IF NOT EXISTS maint_machines_purchase_idx ON public.maint_machines(purchase_item_id) WHERE purchase_item_id IS NOT NULL;

-- ═══ Who has a hand tool ═════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.maint_tool_loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  machine_id uuid NOT NULL REFERENCES public.maint_machines(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  given_at timestamptz NOT NULL DEFAULT now(),
  given_by uuid DEFAULT auth.uid(),
  due_date date,
  condition_out text,
  note text,
  returned_at timestamptz,
  returned_by uuid,
  condition_in text CHECK (condition_in IN ('new', 'good', 'fair', 'poor')),
  return_note text
);
-- One person at a time.
CREATE UNIQUE INDEX IF NOT EXISTS maint_tool_loans_one_open ON public.maint_tool_loans(machine_id) WHERE returned_at IS NULL;
CREATE INDEX IF NOT EXISTS maint_tool_loans_staff_idx ON public.maint_tool_loans(staff_id) WHERE returned_at IS NULL;
ALTER TABLE public.maint_tool_loans ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY maint_tool_loans_read ON public.maint_tool_loans FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
REVOKE INSERT, UPDATE, DELETE ON public.maint_tool_loans FROM anon, authenticated;

-- Keeps the list and gives tools out: the workshop's managers, the store,
-- and the people of a maintenance trade (the technician).
CREATE OR REPLACE FUNCTION public.maint_keeps_machines()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT maint_is_manager() OR coalesce(get_user_role()::text = 'stock_manager', false)
      OR EXISTS (SELECT 1 FROM maint_trade_people t WHERE t.staff_id = current_staff_id())
$$;
REVOKE ALL ON FUNCTION public.maint_keeps_machines() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_keeps_machines() TO authenticated;

CREATE OR REPLACE FUNCTION public.maint_give_tool(p_machine uuid, p_staff uuid, p_project uuid DEFAULT NULL, p_due date DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m maint_machines%ROWTYPE; v_id uuid; v_who text;
BEGIN
  IF NOT maint_keeps_machines() THEN RAISE EXCEPTION 'The store, the technician or the workshop''s managers give tools out'; END IF;
  SELECT * INTO m FROM maint_machines WHERE id = p_machine FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tool not found'; END IF;
  IF m.status = 'retired' THEN RAISE EXCEPTION 'This tool is retired'; END IF;
  IF p_staff IS NULL OR NOT EXISTS (SELECT 1 FROM staff WHERE id = p_staff) THEN RAISE EXCEPTION 'Pick who takes it'; END IF;
  IF p_due < addis_today() THEN RAISE EXCEPTION 'The return date has already passed'; END IF;
  SELECT s.employee_name INTO v_who FROM maint_tool_loans l JOIN staff s ON s.id = l.staff_id WHERE l.machine_id = p_machine AND l.returned_at IS NULL;
  IF FOUND THEN RAISE EXCEPTION '% still has it: record it as returned first', v_who; END IF;
  INSERT INTO maint_tool_loans (machine_id, staff_id, project_id, due_date, condition_out, note)
  VALUES (p_machine, p_staff, p_project, p_due, m.condition, NULLIF(btrim(p_note), '')) RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.maint_give_tool(uuid, uuid, uuid, date, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_give_tool(uuid, uuid, uuid, date, text) TO authenticated;

-- Back in the store. p_fault: what is wrong with it, if anything: that
-- becomes a repair job on the tool. Returns the job, if one was made.
CREATE OR REPLACE FUNCTION public.maint_return_tool(p_machine uuid, p_condition text, p_note text DEFAULT NULL, p_fault text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m maint_machines%ROWTYPE; v_job uuid;
BEGIN
  IF NOT maint_keeps_machines() THEN RAISE EXCEPTION 'The store, the technician or the workshop''s managers take tools back'; END IF;
  IF p_condition IS NULL OR p_condition NOT IN ('new', 'good', 'fair', 'poor') THEN RAISE EXCEPTION 'Say what condition it came back in'; END IF;
  SELECT * INTO m FROM maint_machines WHERE id = p_machine FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Tool not found'; END IF;
  UPDATE maint_tool_loans SET returned_at = now(), returned_by = auth.uid(), condition_in = p_condition, return_note = NULLIF(btrim(p_note), '')
   WHERE machine_id = p_machine AND returned_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Nobody has this tool'; END IF;
  UPDATE maint_machines SET condition = p_condition WHERE id = p_machine;
  IF NULLIF(btrim(p_fault), '') IS NOT NULL THEN
    v_job := maint_report(btrim(p_fault), m.trade, m.property_id, p_machine, NULL, NULLIF(btrim(p_note), ''), false);
  END IF;
  RETURN v_job;
END $$;
REVOKE ALL ON FUNCTION public.maint_return_tool(uuid, text, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_return_tool(uuid, text, text, text) TO authenticated;

-- ═══ Saving a machine: the new details, and the technician can keep the list ═══
CREATE OR REPLACE FUNCTION public.maint_save_machine(p jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid := NULLIF(p->>'id', '')::uuid;
BEGIN
  IF NOT maint_keeps_machines() THEN RAISE EXCEPTION 'The workshop''s managers, the store and the technician keep the machine list'; END IF;
  IF coalesce(btrim(p->>'name'), '') = '' THEN RAISE EXCEPTION 'Name the machine'; END IF;
  IF v_id IS NULL THEN
    INSERT INTO maint_machines (name, trade, property_id, location_note, make, model, serial_number, status, notes, photos,
                                kind, is_tool, spec, condition, purchase_date, to_check)
    VALUES (btrim(p->>'name'), coalesce(NULLIF(p->>'trade', ''), 'electrical'), NULLIF(p->>'property', '')::uuid, NULLIF(btrim(p->>'location'), ''),
            NULLIF(btrim(p->>'make'), ''), NULLIF(btrim(p->>'model'), ''), NULLIF(btrim(p->>'serial_number'), ''),
            coalesce(NULLIF(p->>'status', ''), 'in_use'), NULLIF(btrim(p->>'notes'), ''),
            coalesce(p->'photos', '[]'::jsonb), NULLIF(btrim(p->>'kind'), ''), coalesce((p->>'is_tool')::boolean, false), NULLIF(btrim(p->>'spec'), ''),
            NULLIF(p->>'condition', ''), NULLIF(p->>'purchase_date', '')::date, NULLIF(btrim(p->>'to_check'), ''))
    RETURNING id INTO v_id;
  ELSE
    UPDATE maint_machines SET name = btrim(p->>'name'), trade = coalesce(NULLIF(p->>'trade', ''), trade),
           property_id = NULLIF(p->>'property', '')::uuid, location_note = NULLIF(btrim(p->>'location'), ''),
           make = NULLIF(btrim(p->>'make'), ''), model = NULLIF(btrim(p->>'model'), ''), serial_number = NULLIF(btrim(p->>'serial_number'), ''),
           status = coalesce(NULLIF(p->>'status', ''), status),
           notes = NULLIF(btrim(p->>'notes'), ''), photos = coalesce(p->'photos', photos),
           kind = CASE WHEN p ? 'kind' THEN NULLIF(btrim(p->>'kind'), '') ELSE kind END,
           is_tool = coalesce((p->>'is_tool')::boolean, is_tool),
           spec = CASE WHEN p ? 'spec' THEN NULLIF(btrim(p->>'spec'), '') ELSE spec END,
           condition = CASE WHEN p ? 'condition' THEN NULLIF(p->>'condition', '') ELSE condition END,
           purchase_date = CASE WHEN p ? 'purchase_date' THEN NULLIF(p->>'purchase_date', '')::date ELSE purchase_date END,
           to_check = CASE WHEN p ? 'to_check' THEN NULLIF(btrim(p->>'to_check'), '') ELSE to_check END
     WHERE id = v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Machine not found'; END IF;
  END IF;
  RETURN v_id;
END $$;

-- ═══ The list, with the new details at the end ═══════════════════════════
CREATE OR REPLACE VIEW public.v_maint_machines WITH (security_invoker = on) AS
SELECT m.id, m.code, m.name, m.trade, m.property_id, pl.name AS place_name, m.location_note, m.make, m.model, m.serial_number,
       m.fixed_asset_id, m.status, m.notes, m.photos,
       EXISTS (SELECT 1 FROM maint_jobs j WHERE j.machine_id = m.id AND j.stops_work AND j.back_up_at IS NULL AND j.status NOT IN ('done', 'cancelled')) AS is_down,
       (SELECT count(*) FROM maint_jobs j WHERE j.machine_id = m.id AND j.status NOT IN ('done', 'cancelled')) AS open_jobs,
       (SELECT count(*) FROM maint_jobs j WHERE j.machine_id = m.id AND j.kind = 'fault' AND j.status <> 'cancelled' AND j.reported_at > now() - interval '12 months') AS faults_12m,
       (SELECT round(coalesce(sum(extract(epoch FROM coalesce(j.back_up_at, now()) - j.down_from)), 0)::numeric / 3600, 1)
          FROM maint_jobs j WHERE j.machine_id = m.id AND j.stops_work AND j.down_from > now() - interval '12 months' AND j.status <> 'cancelled') AS down_hours_12m,
       (SELECT max(j.reported_at) FROM maint_jobs j WHERE j.machine_id = m.id AND j.kind = 'fault') AS last_fault_at,
       (SELECT min(c.next_due) FROM maint_checks c WHERE c.machine_id = m.id AND c.active) AS next_check,
       m.created_at, m.updated_at,
       m.kind, m.is_tool, m.spec, m.condition, m.purchase_date, m.to_check,
       l.staff_id AS holder_staff_id, h.employee_name AS holder_name, l.given_at AS held_since, l.due_date AS held_due,
       l.project_id AS held_project_id, pr.project_name AS held_project_name
  FROM maint_machines m
  LEFT JOIN v_maint_places pl ON pl.id = m.property_id
  LEFT JOIN maint_tool_loans l ON l.machine_id = m.id AND l.returned_at IS NULL
  LEFT JOIN v_staff_directory h ON h.id = l.staff_id
  LEFT JOIN projects pr ON pr.id = l.project_id;
GRANT SELECT ON public.v_maint_machines TO authenticated;

-- ═══ What it cost: only for those who see job costs ══════════════════════
CREATE OR REPLACE FUNCTION public.maint_machine_purchase(p_machine uuid)
RETURNS TABLE(bundle_code text, supplier text, unit_price numeric, received_on date, expense_id uuid, expense_code text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT b.bundle_code::text, coalesce(v.vendor_name, b.vendor_name)::text, i.unit_price_actual, b.fulfilled_at::date, b.expense_id, e.expense_code::text
    FROM maint_machines m
    JOIN sourcing_bundle_items i ON i.id = m.purchase_item_id
    JOIN sourcing_bundles b ON b.id = i.bundle_id
    LEFT JOIN vendors v ON v.id = b.vendor_id
    LEFT JOIN expenses e ON e.id = b.expense_id
   WHERE m.id = p_machine AND can_see_job_costs()
$$;
REVOKE ALL ON FUNCTION public.maint_machine_purchase(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_machine_purchase(uuid) TO authenticated;

-- ═══ For finance to review ═══════════════════════════════════════════════
-- Machines bought at or above the capitalisation threshold and not in the
-- asset register. Only a list: registering is finance's step.
CREATE OR REPLACE FUNCTION public.maint_assets_to_register()
RETURNS TABLE(machine_id uuid, code text, name text, make text, model text, serial_number text, condition text, is_tool boolean,
              bundle_code text, supplier text, vendor_id uuid, expense_id uuid, unit_price numeric, received_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT m.id, m.code, m.name, m.make, m.model, m.serial_number, m.condition, m.is_tool,
         b.bundle_code::text, coalesce(v.vendor_name, b.vendor_name)::text, b.vendor_id, b.expense_id, i.unit_price_actual, b.fulfilled_at::date
    FROM maint_machines m
    JOIN sourcing_bundle_items i ON i.id = m.purchase_item_id
    JOIN sourcing_bundles b ON b.id = i.bundle_id
    LEFT JOIN vendors v ON v.id = b.vendor_id
   WHERE coalesce(get_user_role()::text IN ('admin', 'finance'), false)
     AND m.fixed_asset_id IS NULL AND m.status <> 'retired' AND i.unit_price_actual >= capitalisation_threshold()
   ORDER BY i.unit_price_actual DESC, m.code
$$;
REVOKE ALL ON FUNCTION public.maint_assets_to_register() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_assets_to_register() TO authenticated;

CREATE OR REPLACE FUNCTION public.maint_link_asset(p_machine uuid, p_asset uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT coalesce(get_user_role()::text IN ('admin', 'finance'), false) THEN RAISE EXCEPTION 'Finance links machines to the asset register'; END IF;
  UPDATE maint_machines SET fixed_asset_id = p_asset WHERE id = p_machine;
  IF NOT FOUND THEN RAISE EXCEPTION 'Machine not found'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.maint_link_asset(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_link_asset(uuid, uuid) TO authenticated;
