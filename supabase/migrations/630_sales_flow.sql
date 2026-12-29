-- 630: one sales flow, from first contact to a job the team can start.
--
-- Agreed with Dagmawi on Dec 29 2026 (Kuncho sales flow page):
--   * Five job departments, each with a head: MICE, Interiors, Projects,
--     Workshop Production, Leather. The deal's nature, picked at Enquiry,
--     sets its lead department; other departments can support the job.
--   * A deal moves Enquiry > Design and quote > Quote sent > Won > Handed
--     over (or Lost). Drafting a quote, marking it sent and the first work
--     order move it on by themselves.
--   * Won needs one proof: the client's PO, a signed contract or the advance
--     paid. Executives can mark it won with the proof to follow, and a reason.
--     Winning makes or links the project, with client, value, lead
--     department, owner and the accepted proforma as its baseline.
--   * Supporting work stays on the job at cost. Each work order carries the
--     department doing it.
--   * Contracts can be archived. Payments received are listed apart from the
--     invoices they settle (the sale row stays one row, so the ledger keeps
--     its totals).
--
-- This migration adds structure only. The clean-up of live records (matching
-- the 55 active projects to a department, moving the 19 deals to the new
-- stage names, linking won deals to projects, archiving empty contracts) is
-- in supabase/cleanups/630_sales_flow_cleanup.sql and runs separately.

-- ── 1. Job departments ──────────────────────────────────────────────────
-- Not the company's org chart (the departments table: HR, Finance, ...):
-- these are the lines of work a client job belongs to.
CREATE TABLE IF NOT EXISTS job_departments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code          text NOT NULL UNIQUE CHECK (code IN ('mice', 'interiors', 'projects', 'workshop', 'leather')),
  name          text NOT NULL,
  head_title    text NOT NULL,
  head_staff_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  owns          text NOT NULL,
  sort_order    smallint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE job_departments IS 'Lines of client work (630). A project has one lead department and may have supporting ones.';

INSERT INTO job_departments (code, name, head_title, owns, sort_order) VALUES
  ('mice',      'MICE',                'Head of MICE',               'Client events: meetings, conferences, exhibitions. Fixtures go out for the event and come back.', 1),
  ('interiors', 'Interiors',           'Head of Interior',           'Fit-out and finishing inside an existing space, with no civil or wet work.', 2),
  ('projects',  'Projects',            'Head of Construction',       'Residential and corporate building work that touches the structure, wet areas or services.', 3),
  ('workshop',  'Workshop Production', 'Production manager',         'Pieces made to order in the workshop and delivered, with little or no site work.', 4),
  ('leather',   'Leather',             'Leather production manager', 'Leather goods. The leather workshop runs on its own.', 5)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE job_departments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_departments_read ON job_departments;
CREATE POLICY job_departments_read ON job_departments FOR SELECT USING ((SELECT auth.uid()) IS NOT NULL);
DROP POLICY IF EXISTS job_departments_write ON job_departments;
CREATE POLICY job_departments_write ON job_departments FOR UPDATE
  USING ((SELECT get_user_role()) IN ('admin', 'executive'))
  WITH CHECK ((SELECT get_user_role()) IN ('admin', 'executive'));

-- The nature of a job, as picked at Enquiry, and the department it leads to.
CREATE OR REPLACE FUNCTION job_nature_department(p_nature text) RETURNS uuid
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT id FROM job_departments WHERE code = CASE p_nature
    WHEN 'event'             THEN 'mice'
    WHEN 'interior_fitout'   THEN 'interiors'
    WHEN 'residential_build' THEN 'projects'
    WHEN 'corporate_build'   THEN 'projects'
    WHEN 'workshop_piece'    THEN 'workshop'
    WHEN 'leather_goods'     THEN 'leather'
  END
$$;

-- Projects: one lead department; the old typed department follows it.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS lead_department_id uuid REFERENCES job_departments(id) ON DELETE SET NULL;
COMMENT ON COLUMN projects.lead_department_id IS 'The department that owns the job (630). projects.department is kept in step with its name.';
CREATE INDEX IF NOT EXISTS projects_lead_department_idx ON projects(lead_department_id);

CREATE OR REPLACE FUNCTION trg_project_department_name() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.lead_department_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.lead_department_id IS DISTINCT FROM OLD.lead_department_id) THEN
    NEW.department := (SELECT name FROM job_departments WHERE id = NEW.lead_department_id);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS project_department_name ON projects;
CREATE TRIGGER project_department_name BEFORE INSERT OR UPDATE OF lead_department_id ON projects
  FOR EACH ROW EXECUTE FUNCTION trg_project_department_name();

-- Supporting departments on a job, each with the person who runs its part:
-- the department head by default, or the job owner.
CREATE TABLE IF NOT EXISTS project_support_departments (
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  department_id   uuid NOT NULL REFERENCES job_departments(id) ON DELETE CASCADE,
  runner_staff_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid DEFAULT auth.uid(),
  PRIMARY KEY (project_id, department_id)
);
COMMENT ON TABLE project_support_departments IS 'Departments that support a job through their own work orders (630). Work stays at cost on the job.';
ALTER TABLE project_support_departments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS psd_read ON project_support_departments;
CREATE POLICY psd_read ON project_support_departments FOR SELECT USING ((SELECT auth.uid()) IS NOT NULL);
DROP POLICY IF EXISTS psd_write ON project_support_departments;
CREATE POLICY psd_write ON project_support_departments FOR ALL
  USING ((SELECT get_user_role()) IN ('admin', 'executive', 'operations_manager', 'sales')
         OR EXISTS (SELECT 1 FROM projects p WHERE p.id = project_id AND p.project_manager_id = (SELECT current_staff_id())))
  WITH CHECK ((SELECT get_user_role()) IN ('admin', 'executive', 'operations_manager', 'sales')
         OR EXISTS (SELECT 1 FROM projects p WHERE p.id = project_id AND p.project_manager_id = (SELECT current_staff_id())));

-- Who approves the entries of a supporting part: its runner, unless the
-- runner is the job owner, in which case the department head does, because
-- no one approves their own. Attendance and overtime stay with HR.
CREATE OR REPLACE FUNCTION support_part_approver(p_project uuid, p_department uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE WHEN s.runner_staff_id IS NULL OR s.runner_staff_id = p.project_manager_id
              THEN d.head_staff_id ELSE s.runner_staff_id END
    FROM project_support_departments s
    JOIN projects p ON p.id = s.project_id
    JOIN job_departments d ON d.id = s.department_id
   WHERE s.project_id = p_project AND s.department_id = p_department
$$;

-- ── 2. Deals: nature, departments, stages, proof of the win ─────────────
ALTER TABLE opportunities
  ADD COLUMN IF NOT EXISTS nature text,
  ADD COLUMN IF NOT EXISTS lead_department_id uuid REFERENCES job_departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS support_department_ids uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS won_proof text,
  ADD COLUMN IF NOT EXISTS won_proof_note text,
  ADD COLUMN IF NOT EXISTS won_at timestamptz,
  ADD COLUMN IF NOT EXISTS won_by uuid,
  ADD COLUMN IF NOT EXISTS handed_over_at timestamptz,
  ADD COLUMN IF NOT EXISTS handed_over_by uuid;
CREATE INDEX IF NOT EXISTS opportunities_project_idx ON opportunities(project_id);

ALTER TABLE opportunities DROP CONSTRAINT IF EXISTS opportunities_nature_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_nature_check CHECK (nature IS NULL OR nature IN
  ('event', 'interior_fitout', 'residential_build', 'corporate_build', 'workshop_piece', 'leather_goods'));
ALTER TABLE opportunities DROP CONSTRAINT IF EXISTS opportunities_won_proof_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_won_proof_check CHECK (won_proof IS NULL OR won_proof IN
  ('client_po', 'signed_contract', 'advance_paid', 'proof_to_follow'));

-- New stage names. The old ones stay allowed until the clean-up moves the
-- 19 existing deals; the app shows an old stage under its new name.
ALTER TABLE opportunities DROP CONSTRAINT IF EXISTS opportunities_stage_check;
ALTER TABLE opportunities ADD CONSTRAINT opportunities_stage_check CHECK (stage IN
  ('enquiry', 'design_quote', 'quote_sent', 'won', 'handed_over', 'lost',
   'lead', 'qualified', 'site_visit', 'quoted', 'negotiating'));
ALTER TABLE opportunities ALTER COLUMN stage SET DEFAULT 'enquiry';

-- The new stage a legacy one maps to.
CREATE OR REPLACE FUNCTION deal_stage(p_stage text) RETURNS text
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE p_stage
    WHEN 'lead' THEN 'enquiry' WHEN 'qualified' THEN 'enquiry'
    WHEN 'site_visit' THEN 'design_quote'
    WHEN 'quoted' THEN 'quote_sent' WHEN 'negotiating' THEN 'quote_sent'
    ELSE p_stage END
$$;

INSERT INTO sales_settings (key, value, label)
SELECT k, v, l FROM (VALUES
  ('win_chance_enquiry', 10::numeric, 'Win chance at Enquiry (%)'),
  ('win_chance_design_quote', 35::numeric, 'Win chance at Design and quote (%)'),
  ('win_chance_quote_sent', 60::numeric, 'Win chance at Quote sent (%)'),
  ('win_chance_handed_over', 100::numeric, 'Win chance once handed over (%)'),
  ('quote_sent_followup_days', 3::numeric, 'Days after sending a quote to follow it up')
) s(k, v, l)
WHERE NOT EXISTS (SELECT 1 FROM sales_settings x WHERE x.key = s.k);

-- The nature fills the lead department; the lead department's head is the
-- deal owner when none is set.
CREATE OR REPLACE FUNCTION trg_deal_department() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.nature IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.nature IS DISTINCT FROM OLD.nature)
     AND (TG_OP = 'INSERT' AND NEW.lead_department_id IS NULL
          OR TG_OP = 'UPDATE' AND NEW.lead_department_id IS NOT DISTINCT FROM OLD.lead_department_id) THEN
    NEW.lead_department_id := job_nature_department(NEW.nature);
  END IF;
  IF NEW.owner_staff_id IS NULL AND NEW.lead_department_id IS NOT NULL THEN
    NEW.owner_staff_id := (SELECT head_staff_id FROM job_departments WHERE id = NEW.lead_department_id);
  END IF;
  NEW.support_department_ids := ARRAY(SELECT DISTINCT x FROM unnest(COALESCE(NEW.support_department_ids, '{}')) x
                                       WHERE x IS DISTINCT FROM NEW.lead_department_id);
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS deal_department ON opportunities;
CREATE TRIGGER deal_department BEFORE INSERT OR UPDATE OF nature, lead_department_id, owner_staff_id, support_department_ids ON opportunities
  FOR EACH ROW EXECUTE FUNCTION trg_deal_department();

-- Stage guard: Won only through the Won step (it records the proof), and
-- Handed over only after Won.
CREATE OR REPLACE FUNCTION opportunity_stage_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public'
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.stage IS NOT DISTINCT FROM OLD.stage THEN
    RETURN NEW;
  END IF;
  IF NEW.stage IN ('won', 'handed_over') AND NEW.client_id IS NULL THEN
    RAISE EXCEPTION 'A won deal needs its client — add the client first';
  END IF;
  IF NEW.stage = 'won' AND NEW.won_proof IS NULL
     AND COALESCE(current_setting('kuncho.deal_won', true), '') <> 'on'
     AND COALESCE(current_setting('kuncho.cleanup', true), '') <> 'on' THEN
    RAISE EXCEPTION 'Use the Won step: it asks for the client PO, the signed contract or the advance';
  END IF;
  IF NEW.stage = 'handed_over' AND TG_OP = 'UPDATE' AND OLD.stage <> 'won'
     AND COALESCE(current_setting('kuncho.cleanup', true), '') <> 'on' THEN
    RAISE EXCEPTION 'A deal is handed over after it is won';
  END IF;
  IF NEW.stage = 'lost' AND btrim(COALESCE(NEW.lost_reason, '')) = '' THEN
    RAISE EXCEPTION 'Say why the deal was lost';
  END IF;
  NEW.stage_changed_at := now();
  RETURN NEW;
END;
$function$;

-- Client POs: the proof most clients send.
CREATE TABLE IF NOT EXISTS client_pos (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id      uuid NOT NULL REFERENCES clients(id),
  opportunity_id uuid REFERENCES opportunities(id) ON DELETE SET NULL,
  project_id     uuid REFERENCES projects(id) ON DELETE SET NULL,
  po_number      text NOT NULL,
  po_value       numeric CHECK (po_value IS NULL OR po_value >= 0),
  po_date        date,
  document_url   text,
  document_name  text,
  notes          text,
  created_by     uuid DEFAULT auth.uid(),
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE client_pos IS 'Purchase orders clients send for a job (630). Invoices on the project count against them.';
CREATE INDEX IF NOT EXISTS client_pos_project_idx ON client_pos(project_id);
CREATE INDEX IF NOT EXISTS client_pos_opportunity_idx ON client_pos(opportunity_id);
ALTER TABLE client_pos ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS client_pos_read ON client_pos;
CREATE POLICY client_pos_read ON client_pos FOR SELECT USING (
  (SELECT auth.uid()) IS NOT NULL AND COALESCE((SELECT get_user_role()) NOT IN ('staff', 'technician'), false));
DROP POLICY IF EXISTS client_pos_write ON client_pos;
CREATE POLICY client_pos_write ON client_pos FOR ALL
  USING ((SELECT get_user_role()) IN ('sales', 'admin', 'executive', 'finance'))
  WITH CHECK ((SELECT get_user_role()) IN ('sales', 'admin', 'executive', 'finance'));

ALTER TABLE sales ADD COLUMN IF NOT EXISTS client_po_id uuid REFERENCES client_pos(id) ON DELETE SET NULL;
COMMENT ON COLUMN sales.client_po_id IS 'The client PO this invoice bills against (630), when known.';

-- The proforma a deal was won on: the newest live version, accepted first.
CREATE OR REPLACE FUNCTION deal_base_proforma(p_opportunity uuid) RETURNS uuid
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT id FROM proformas
   WHERE opportunity_id = p_opportunity AND status NOT IN ('superseded', 'declined', 'expired')
   ORDER BY (status IN ('accepted', 'converted')) DESC, (status = 'sent') DESC, version DESC, created_at DESC
   LIMIT 1
$$;

-- The Won step.
--   p_proof        client_po | signed_contract | advance_paid | proof_to_follow
--   p_project_id   link this existing project (a repeat event) instead of making one
--   p_contract_id  the signed contract, for signed_contract
--   p_sale_id      the paid advance, for advance_paid
--   p_po           {po_number, po_value, po_date, document_url, document_name}
--   p_note         the reason, for proof_to_follow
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
  RETURN v_proj;
END $$;
REVOKE ALL ON FUNCTION deal_mark_won(uuid, text, uuid, text, uuid, uuid, jsonb, text) FROM public;
GRANT EXECUTE ON FUNCTION deal_mark_won(uuid, text, uuid, text, uuid, uuid, jsonb, text) TO authenticated;

-- Proof to follow, then the proof arrives: record it without re-winning.
CREATE OR REPLACE FUNCTION deal_record_proof(p_opportunity uuid, p_proof text, p_contract_id uuid DEFAULT NULL,
  p_sale_id uuid DEFAULT NULL, p_po jsonb DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o opportunities%ROWTYPE;
BEGIN
  IF COALESCE(get_user_role()::text, '') NOT IN ('sales', 'admin', 'executive', 'finance') THEN
    RAISE EXCEPTION 'Only sales, finance and executives can record the proof';
  END IF;
  SELECT * INTO o FROM opportunities WHERE id = p_opportunity FOR UPDATE;
  IF NOT FOUND OR o.stage NOT IN ('won', 'handed_over') THEN RAISE EXCEPTION 'Mark the deal won first'; END IF;
  IF p_proof = 'client_po' THEN
    IF btrim(COALESCE(p_po->>'po_number', '')) = '' THEN RAISE EXCEPTION 'Enter the client''s PO number'; END IF;
    INSERT INTO client_pos (client_id, opportunity_id, project_id, po_number, po_value, po_date, document_url, document_name)
    VALUES (o.client_id, o.id, o.project_id, btrim(p_po->>'po_number'), NULLIF(p_po->>'po_value', '')::numeric,
            NULLIF(p_po->>'po_date', '')::date, NULLIF(p_po->>'document_url', ''), NULLIF(p_po->>'document_name', ''));
    UPDATE opportunities SET won_proof = 'client_po', won_proof_note = 'PO ' || btrim(p_po->>'po_number') WHERE id = o.id;
  ELSIF p_proof = 'signed_contract' THEN
    IF NOT EXISTS (SELECT 1 FROM contracts WHERE id = p_contract_id AND client_id = o.client_id
                   AND status IN ('signed', 'active', 'completed')) THEN
      RAISE EXCEPTION 'Pick this client''s signed contract';
    END IF;
    UPDATE contracts SET project_id = COALESCE(project_id, o.project_id), opportunity_id = COALESCE(opportunity_id, o.id) WHERE id = p_contract_id;
    UPDATE opportunities SET won_proof = 'signed_contract', won_proof_note = NULL WHERE id = o.id;
  ELSIF p_proof = 'advance_paid' THEN
    IF NOT EXISTS (SELECT 1 FROM sales WHERE id = p_sale_id AND client_id = o.client_id
                   AND (sales_status = 'Paid' OR COALESCE(amount_received, 0) > 0)) THEN
      RAISE EXCEPTION 'Pick this client''s paid advance';
    END IF;
    UPDATE sales SET project_id = COALESCE(project_id, o.project_id) WHERE id = p_sale_id;
    UPDATE opportunities SET won_proof = 'advance_paid', won_proof_note = NULL WHERE id = o.id;
  ELSE
    RAISE EXCEPTION 'Pick the proof: client PO, signed contract or advance paid';
  END IF;
END $$;
REVOKE ALL ON FUNCTION deal_record_proof(uuid, text, uuid, uuid, jsonb) FROM public;
GRANT EXECUTE ON FUNCTION deal_record_proof(uuid, text, uuid, uuid, jsonb) TO authenticated;

-- Handover: the job owner (or operations) accepts the job.
CREATE OR REPLACE FUNCTION deal_hand_over(p_opportunity uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o opportunities%ROWTYPE; v_pm uuid;
BEGIN
  SELECT * INTO o FROM opportunities WHERE id = p_opportunity FOR UPDATE;
  IF NOT FOUND OR o.stage <> 'won' OR o.project_id IS NULL THEN RAISE EXCEPTION 'Only a won deal with its project can be handed over'; END IF;
  SELECT project_manager_id INTO v_pm FROM projects WHERE id = o.project_id;
  IF NOT (COALESCE(get_user_role()::text, '') IN ('admin', 'executive', 'operations_manager')
          OR (v_pm IS NOT NULL AND v_pm = current_staff_id())) THEN
    RAISE EXCEPTION 'The job owner or operations accepts the handover';
  END IF;
  UPDATE opportunities SET stage = 'handed_over', handed_over_at = now(), handed_over_by = auth.uid() WHERE id = o.id;
END $$;
REVOKE ALL ON FUNCTION deal_hand_over(uuid) FROM public;
GRANT EXECUTE ON FUNCTION deal_hand_over(uuid) TO authenticated;

-- Moves that happen by themselves.
--   a proforma drafted on a deal at Enquiry      > Design and quote
--   a proforma marked sent                       > Quote sent, with a follow-up date
CREATE OR REPLACE FUNCTION trg_deal_follows_proforma() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.opportunity_id IS NULL THEN RETURN NULL; END IF;
  IF TG_OP = 'INSERT' OR NEW.opportunity_id IS DISTINCT FROM OLD.opportunity_id THEN
    UPDATE opportunities SET stage = 'design_quote'
     WHERE id = NEW.opportunity_id AND stage IN ('enquiry', 'lead', 'qualified');
  END IF;
  IF NEW.status = 'sent' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'sent') THEN
    UPDATE opportunities SET stage = 'quote_sent',
           next_step = COALESCE(next_step, 'Follow up on the quote'),
           next_step_due = COALESCE(next_step_due,
             (COALESCE(NEW.sent_at, now()) AT TIME ZONE 'Africa/Addis_Ababa')::date
             + sales_setting('quote_sent_followup_days', 3)::int)
     WHERE id = NEW.opportunity_id AND stage IN ('enquiry', 'design_quote', 'lead', 'qualified', 'site_visit');
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS deal_follows_proforma ON proformas;
CREATE TRIGGER deal_follows_proforma AFTER INSERT OR UPDATE OF status, opportunity_id ON proformas
  FOR EACH ROW EXECUTE FUNCTION trg_deal_follows_proforma();

-- ── 3. Work orders carry the department doing them ──────────────────────
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES job_departments(id) ON DELETE SET NULL;
COMMENT ON COLUMN work_orders.department_id IS 'The department doing this work (630): workshop orders default to Workshop Production, site orders to the job''s lead department.';
CREATE INDEX IF NOT EXISTS work_orders_department_idx ON work_orders(department_id);

CREATE OR REPLACE FUNCTION trg_work_order_department() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.department_id IS NULL THEN
    NEW.department_id := CASE WHEN NEW.work_type = 'workshop'
      THEN (SELECT id FROM job_departments WHERE code = 'workshop')
      ELSE (SELECT lead_department_id FROM projects WHERE id = NEW.project_id) END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS work_order_department ON work_orders;
CREATE TRIGGER work_order_department BEFORE INSERT ON work_orders
  FOR EACH ROW EXECUTE FUNCTION trg_work_order_department();

-- The first work order on a won deal's project hands the deal over.
CREATE OR REPLACE FUNCTION trg_work_order_hands_over() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.project_id IS NOT NULL THEN
    UPDATE opportunities SET stage = 'handed_over', handed_over_at = now(), handed_over_by = auth.uid()
     WHERE project_id = NEW.project_id AND stage = 'won';
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS work_order_hands_over ON work_orders;
CREATE TRIGGER work_order_hands_over AFTER INSERT ON work_orders
  FOR EACH ROW EXECUTE FUNCTION trg_work_order_hands_over();

-- ── 4. Contracts can be archived ────────────────────────────────────────
ALTER TABLE contracts DROP CONSTRAINT IF EXISTS contracts_status_check;
ALTER TABLE contracts ADD CONSTRAINT contracts_status_check CHECK (status IN
  ('draft', 'signed', 'active', 'completed', 'terminated', 'archived'));

CREATE OR REPLACE FUNCTION public.project_contract_total(p_project_id uuid)
 RETURNS numeric
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  SELECT sum(c.contract_value) FROM contracts c
   WHERE c.project_id = p_project_id AND c.status NOT IN ('terminated', 'archived')
     AND c.id IS DISTINCT FROM (SELECT p.base_contract_id FROM projects p WHERE p.id = p_project_id)
$function$;

-- ── 5. Views ────────────────────────────────────────────────────────────
-- The deals view gains its department, nature, project and proof
-- (new columns at the end, so v_sales_followups keeps working).
CREATE OR REPLACE VIEW v_sales_hub_deals WITH (security_invoker = true) AS
 WITH touch AS (
         SELECT i.opportunity_id, max(i.occurred_at) AS last_at
           FROM client_interactions i
          WHERE i.opportunity_id IS NOT NULL
          GROUP BY i.opportunity_id
        ), open_step AS (
         SELECT DISTINCT ON (i.opportunity_id) i.opportunity_id, i.next_step, i.next_step_due
           FROM client_interactions i
          WHERE i.opportunity_id IS NOT NULL AND i.next_step IS NOT NULL AND i.next_step_done_at IS NULL
          ORDER BY i.opportunity_id, i.next_step_due, i.occurred_at DESC
        ), last_pf AS (
         SELECT DISTINCT ON (p.opportunity_id) p.opportunity_id, p.id, p.proforma_number, p.status, p.total, p.sent_at, p.valid_until
           FROM proformas p
          WHERE p.opportunity_id IS NOT NULL AND p.status <> 'superseded'
          ORDER BY p.opportunity_id, p.created_at DESC
        )
 SELECT o.id,
    o.title,
    o.stage,
    o.source,
    o.client_id,
    COALESCE(c.client_name, o.prospect_name) AS party,
    (o.client_id IS NULL) AS is_prospect,
    o.owner_staff_id,
    s.employee_name AS owner_name,
    s.user_id AS owner_user_id,
    o.estimated_value,
    o.expected_close_date,
    (COALESCE(o.win_chance::numeric, sales_setting('win_chance_' || deal_stage(o.stage),
        CASE WHEN o.stage IN ('won', 'handed_over') THEN 100 ELSE 0 END::numeric)))::integer AS win_chance,
    round(COALESCE(o.estimated_value, 0) * COALESCE(o.win_chance::numeric, sales_setting('win_chance_' || deal_stage(o.stage),
        CASE WHEN o.stage IN ('won', 'handed_over') THEN 100 ELSE 0 END::numeric)) / 100, 2) AS weighted_value,
    COALESCE(o.stage_changed_at, o.created_at) AS stage_since,
    (CURRENT_DATE - COALESCE(o.stage_changed_at, o.created_at)::date) AS days_in_stage,
    GREATEST(t.last_at, o.stage_changed_at, o.created_at) AS last_touch_at,
    COALESCE(o.next_step, os.next_step) AS next_step,
    COALESCE(o.next_step_due, os.next_step_due) AS next_step_due,
    lp.id AS proforma_id,
    lp.proforma_number,
    lp.status AS proforma_status,
    lp.total AS proforma_total,
    lp.sent_at AS proforma_sent_at,
    lp.valid_until AS proforma_valid_until,
    o.lost_reason,
    o.created_at,
    o.updated_at,
    deal_stage(o.stage) AS deal_stage,
    o.nature,
    o.lead_department_id,
    d.name AS lead_department,
    o.support_department_ids,
    o.project_id,
    pr.project_name,
    o.won_proof,
    o.won_proof_note,
    o.won_at,
    o.handed_over_at
   FROM opportunities o
     LEFT JOIN clients c ON c.id = o.client_id
     LEFT JOIN staff s ON s.id = o.owner_staff_id
     LEFT JOIN touch t ON t.opportunity_id = o.id
     LEFT JOIN open_step os ON os.opportunity_id = o.id
     LEFT JOIN last_pf lp ON lp.opportunity_id = o.id
     LEFT JOIN job_departments d ON d.id = o.lead_department_id
     LEFT JOIN projects pr ON pr.id = o.project_id;

-- Follow-ups: the open stages under both their old and new names.
CREATE OR REPLACE VIEW v_sales_followups WITH (security_invoker = true) AS
 SELECT ('step:'::text || i.id) AS item_id, 'next_step'::text AS kind, i.next_step_due AS due_on, i.next_step AS title,
    i.summary AS detail, i.client_id, c.client_name AS party, i.opportunity_id, NULL::uuid AS proforma_id,
    i.id AS interaction_id, i.logged_by AS owner_user_id, ('/sales-journey/clients/'::text || i.client_id) AS link
   FROM client_interactions i JOIN clients c ON c.id = i.client_id
  WHERE i.next_step IS NOT NULL AND i.next_step_done_at IS NULL
UNION ALL
 SELECT ('deal-step:'::text || d.id), 'next_step'::text, o.next_step_due, o.next_step, d.title, d.client_id, d.party,
    d.id, NULL::uuid, NULL::uuid, d.owner_user_id, ('/opportunities/'::text || d.id) || '/edit'::text
   FROM v_sales_hub_deals d JOIN opportunities o ON o.id = d.id
  WHERE o.next_step IS NOT NULL AND d.deal_stage IN ('enquiry', 'design_quote', 'quote_sent')
UNION ALL
 SELECT ('quote-chase:'::text || p.id), 'quote_no_answer'::text,
    (p.sent_at::date + sales_setting('quote_followup_days'::text, 7::numeric)::integer),
    ('Chase '::text || p.proforma_number), (('Sent '::text || to_char(p.sent_at, 'DD Mon'::text)) || ', no answer yet'::text),
    p.client_id, c.client_name, p.opportunity_id, p.id, NULL::uuid, p.created_by, ('/proformas/'::text || p.id)
   FROM proformas p JOIN clients c ON c.id = p.client_id
  WHERE p.status = 'sent'::text AND p.sent_at IS NOT NULL
    AND p.sent_at::date <= (CURRENT_DATE - sales_setting('quote_followup_days'::text, 7::numeric)::integer)
    AND (p.valid_until IS NULL OR p.valid_until >= CURRENT_DATE)
UNION ALL
 SELECT ('quote-expiry:'::text || p.id), 'quote_expiring'::text, p.valid_until,
    ((p.proforma_number || ' expires '::text) || to_char(p.valid_until::timestamp with time zone, 'DD Mon'::text)),
    'Revise it or get an answer before then'::text, p.client_id, c.client_name, p.opportunity_id, p.id, NULL::uuid,
    p.created_by, ('/proformas/'::text || p.id)
   FROM proformas p JOIN clients c ON c.id = p.client_id
  WHERE p.status = ANY (ARRAY['draft'::text, 'sent'::text]) AND p.valid_until IS NOT NULL
    AND p.valid_until >= CURRENT_DATE
    AND p.valid_until <= (CURRENT_DATE + sales_setting('quote_expiry_warn_days'::text, 3::numeric)::integer)
UNION ALL
 SELECT ('quiet:'::text || d.id), 'deal_quiet'::text, CURRENT_DATE, (d.title || ' has gone quiet'::text),
    (('No stage change or conversation for '::text || (CURRENT_DATE - d.last_touch_at::date)) || ' days'::text),
    d.client_id, d.party, d.id, NULL::uuid, NULL::uuid, d.owner_user_id, ('/opportunities/'::text || d.id) || '/edit'::text
   FROM v_sales_hub_deals d
  WHERE d.deal_stage IN ('enquiry', 'design_quote', 'quote_sent')
    AND d.last_touch_at::date <= (CURRENT_DATE - sales_setting('stale_deal_days'::text, 14::numeric)::integer)
UNION ALL
 SELECT ('no-step:'::text || d.id), 'deal_no_step'::text, NULL::date, (d.title || ': no next step'::text),
    'Say what happens next and when'::text, d.client_id, d.party, d.id, NULL::uuid, NULL::uuid, d.owner_user_id,
    ('/opportunities/'::text || d.id) || '/edit'::text
   FROM v_sales_hub_deals d
  WHERE d.deal_stage IN ('enquiry', 'design_quote', 'quote_sent') AND d.next_step IS NULL
UNION ALL
 SELECT ('proof:'::text || d.id), 'proof_to_follow'::text, (d.won_at AT TIME ZONE 'Africa/Addis_Ababa')::date + 7,
    (d.title || ': proof of the win still to come'::text), COALESCE(d.won_proof_note, 'Started before the PO, contract or advance'),
    d.client_id, d.party, d.id, NULL::uuid, NULL::uuid, d.owner_user_id, ('/opportunities/'::text || d.id) || '/edit'::text
   FROM v_sales_hub_deals d
  WHERE d.won_proof = 'proof_to_follow' AND d.deal_stage IN ('won', 'handed_over');

-- Money in, apart from the invoice: one row per payment received on a sale.
CREATE OR REPLACE VIEW v_client_payments WITH (security_invoker = true) AS
SELECT s.id AS sale_id, s.invoice_number, s.client_id, c.client_name, s.project_id, p.project_name,
       s.payment_date, COALESCE(s.amount_received, CASE WHEN s.sales_status = 'Paid' THEN s.amount END) AS amount_received,
       s.withheld_by_client, s.bank_ref, s.payment_method, s.account_id, s.approval_status, s.client_po_id
  FROM sales s
  LEFT JOIN clients c ON c.id = s.client_id
  LEFT JOIN projects p ON p.id = s.project_id
 WHERE NOT COALESCE(s.is_archived, false)
   AND (s.sales_status = 'Paid' OR COALESCE(s.amount_received, 0) > 0);

-- Each project's POs against what has been invoiced and received.
CREATE OR REPLACE VIEW v_project_po_balance WITH (security_invoker = true) AS
WITH po AS (
  SELECT project_id, count(*) AS po_count, sum(COALESCE(po_value, 0)) AS po_total,
         string_agg(po_number, ', ' ORDER BY created_at) AS po_numbers
    FROM client_pos WHERE project_id IS NOT NULL GROUP BY project_id
), inv AS (
  SELECT project_id, sum(amount) AS invoiced,
         sum(COALESCE(amount_received, CASE WHEN sales_status = 'Paid' THEN amount ELSE 0 END)) AS received
    FROM sales WHERE project_id IS NOT NULL AND NOT COALESCE(is_archived, false)
     AND sales_status NOT IN ('Cancelled', 'Refunded')
   GROUP BY project_id
)
SELECT po.project_id, p.project_name, po.po_count, po.po_numbers, po.po_total,
       COALESCE(inv.invoiced, 0) AS invoiced, COALESCE(inv.received, 0) AS received,
       po.po_total - COALESCE(inv.invoiced, 0) AS left_to_bill
  FROM po JOIN projects p ON p.id = po.project_id
  LEFT JOIN inv ON inv.project_id = po.project_id;

-- Work and cost by the department doing it; sales by the lead department.
CREATE OR REPLACE VIEW v_department_work WITH (security_invoker = true) AS
SELECT d.id AS department_id, d.name AS department, d.sort_order,
       count(w.id) FILTER (WHERE w.status NOT IN ('completed', 'cancelled')) AS open_work_orders,
       count(w.id) FILTER (WHERE w.status = 'completed') AS done_work_orders,
       count(DISTINCT w.project_id) FILTER (WHERE w.status NOT IN ('completed', 'cancelled')) AS jobs_with_open_work,
       count(w.id) FILTER (WHERE w.status NOT IN ('completed', 'cancelled') AND p.lead_department_id IS DISTINCT FROM d.id) AS open_supporting,
       COALESCE(sum(c.labor_cost), 0) AS labour_cost,
       COALESCE(sum(c.materials_cost), 0) AS materials_cost,
       COALESCE(sum(c.total_cost), 0) AS total_cost
  FROM job_departments d
  LEFT JOIN work_orders w ON w.department_id = d.id
  LEFT JOIN projects p ON p.id = w.project_id
  LEFT JOIN v_work_order_cost c ON c.work_order_id = w.id
 GROUP BY d.id, d.name, d.sort_order;

CREATE OR REPLACE VIEW v_department_sales WITH (security_invoker = true) AS
SELECT d.id AS department_id, d.name AS department, d.sort_order,
       count(o.id) FILTER (WHERE deal_stage(o.stage) IN ('enquiry', 'design_quote', 'quote_sent')) AS open_deals,
       COALESCE(sum(o.estimated_value) FILTER (WHERE deal_stage(o.stage) IN ('enquiry', 'design_quote', 'quote_sent')), 0) AS open_value,
       count(o.id) FILTER (WHERE o.stage IN ('won', 'handed_over')) AS won_deals,
       COALESCE(sum(o.estimated_value) FILTER (WHERE o.stage IN ('won', 'handed_over')), 0) AS won_value,
       (SELECT count(*) FROM projects p WHERE p.lead_department_id = d.id AND p.active_for_year) AS active_projects
  FROM job_departments d
  LEFT JOIN opportunities o ON o.lead_department_id = d.id
 GROUP BY d.id, d.name, d.sort_order;

GRANT SELECT ON job_departments, project_support_departments, client_pos TO authenticated;
GRANT UPDATE ON job_departments TO authenticated;
GRANT INSERT, UPDATE, DELETE ON project_support_departments, client_pos TO authenticated;
GRANT SELECT ON v_client_payments, v_project_po_balance, v_department_work, v_department_sales TO authenticated;
