-- One contract for more than one opportunity of the same client.
--
-- A contract keeps its main opportunity and project (contracts.opportunity_id,
-- contracts.project_id). contract_covers lists the other opportunities it
-- also covers, each with its own project. The contract has one value and one
-- payment plan; they stay on the main project, and the other projects show
-- the contract as shared (no value of their own, so nothing is counted twice).

CREATE TABLE IF NOT EXISTS public.contract_covers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contract_id uuid NOT NULL REFERENCES public.contracts(id) ON DELETE CASCADE,
  opportunity_id uuid NOT NULL UNIQUE REFERENCES public.opportunities(id) ON DELETE CASCADE,
  project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid DEFAULT auth.uid()
);
CREATE INDEX IF NOT EXISTS contract_covers_contract_idx ON public.contract_covers(contract_id);
CREATE INDEX IF NOT EXISTS contract_covers_project_idx ON public.contract_covers(project_id);

ALTER TABLE public.contract_covers ENABLE ROW LEVEL SECURITY;
CREATE POLICY contract_covers_read ON public.contract_covers FOR SELECT USING (
  (SELECT auth.uid()) IS NOT NULL AND COALESCE((SELECT get_user_role()) <> ALL (ARRAY['staff'::user_role, 'technician'::user_role]), false));
CREATE POLICY contract_covers_write ON public.contract_covers FOR ALL
  USING ((SELECT get_user_role()) = ANY (ARRAY['sales'::user_role, 'admin'::user_role, 'executive'::user_role, 'finance'::user_role]))
  WITH CHECK ((SELECT get_user_role()) = ANY (ARRAY['sales'::user_role, 'admin'::user_role, 'executive'::user_role, 'finance'::user_role]));

-- Same client; not the contract's own opportunity or project; not another contract's main opportunity.
CREATE OR REPLACE FUNCTION public.contract_covers_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE k contracts%ROWTYPE; v_opp_client uuid; v_other text; v_title text;
BEGIN
  SELECT * INTO k FROM contracts WHERE id = NEW.contract_id;
  SELECT client_id, title INTO v_opp_client, v_title FROM opportunities WHERE id = NEW.opportunity_id;
  IF v_opp_client IS DISTINCT FROM k.client_id THEN
    RAISE EXCEPTION '"%" is another client''s opportunity. A contract only covers its own client''s opportunities.', trim(v_title);
  END IF;
  IF NEW.opportunity_id = k.opportunity_id THEN
    RAISE EXCEPTION '"%" is already this contract''s main opportunity', trim(v_title);
  END IF;
  SELECT contract_no INTO v_other FROM contracts WHERE opportunity_id = NEW.opportunity_id AND id <> NEW.contract_id LIMIT 1;
  IF FOUND THEN RAISE EXCEPTION '"%" already has its own contract (%)', trim(v_title), coalesce(v_other, 'no number'); END IF;
  IF NEW.project_id IS NOT NULL AND NEW.project_id = k.project_id THEN
    RAISE EXCEPTION 'That project is already the contract''s main project: pick the project for "%", or none', trim(v_title);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_contract_covers_guard ON public.contract_covers;
CREATE TRIGGER trg_contract_covers_guard BEFORE INSERT OR UPDATE ON public.contract_covers
  FOR EACH ROW EXECUTE FUNCTION contract_covers_guard();

-- And the other way: a contract can't take as its main opportunity one another contract already covers.
CREATE OR REPLACE FUNCTION public.contract_main_opportunity_free()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_no text;
BEGIN
  IF NEW.opportunity_id IS NULL THEN RETURN NEW; END IF;
  SELECT k.contract_no INTO v_no FROM contract_covers cc JOIN contracts k ON k.id = cc.contract_id
   WHERE cc.opportunity_id = NEW.opportunity_id AND cc.contract_id <> NEW.id;
  IF FOUND THEN RAISE EXCEPTION 'That opportunity is already covered by contract %', coalesce(v_no, '(no number)'); END IF;
  -- Made this contract's main one: it no longer needs to be in its own "also covers" list.
  DELETE FROM contract_covers WHERE contract_id = NEW.id AND opportunity_id = NEW.opportunity_id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_contract_main_opportunity_free ON public.contracts;
CREATE TRIGGER trg_contract_main_opportunity_free BEFORE INSERT OR UPDATE OF opportunity_id ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION contract_main_opportunity_free();

-- Replace a contract's "also covers" list in one go: [{"opportunity_id": "...", "project_id": "..."|null}]
CREATE OR REPLACE FUNCTION public.set_contract_covers(p_contract uuid, p_rows jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $$
BEGIN
  DELETE FROM contract_covers WHERE contract_id = p_contract
     AND opportunity_id NOT IN (SELECT (x->>'opportunity_id')::uuid FROM jsonb_array_elements(coalesce(p_rows, '[]')) x WHERE x->>'opportunity_id' IS NOT NULL);
  INSERT INTO contract_covers (contract_id, opportunity_id, project_id)
  SELECT p_contract, (x->>'opportunity_id')::uuid, NULLIF(x->>'project_id', '')::uuid
    FROM jsonb_array_elements(coalesce(p_rows, '[]')) x WHERE x->>'opportunity_id' IS NOT NULL
  ON CONFLICT (opportunity_id) DO UPDATE SET project_id = EXCLUDED.project_id, contract_id = EXCLUDED.contract_id;
END $$;
REVOKE ALL ON FUNCTION public.set_contract_covers(uuid, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_contract_covers(uuid, jsonb) TO authenticated;

-- Deals: an opportunity covered by a shared contract shows that contract, on
-- its own project, with no value or money of its own (they're on the main deal).
CREATE OR REPLACE VIEW public.v_sales_engagements WITH (security_invoker = true) AS
 WITH deals AS (
         SELECT o.id AS opportunity_id,
            COALESCE(( SELECT c.id FROM contracts c WHERE c.opportunity_id = o.id ORDER BY c.created_at DESC LIMIT 1),
                     ( SELECT cc.contract_id FROM contract_covers cc WHERE cc.opportunity_id = o.id)) AS contract_id,
            o.title, o.client_id, o.prospect_name, o.stage, o.source, o.referrer_name, o.brought_by_staff_id,
            o.estimated_value, o.lost_reason, o.stage_changed_at, o.created_at,
            (NOT EXISTS ( SELECT 1 FROM contracts c WHERE c.opportunity_id = o.id)
              AND EXISTS ( SELECT 1 FROM contract_covers cc WHERE cc.opportunity_id = o.id)) AS shared,
            ( SELECT cc.project_id FROM contract_covers cc WHERE cc.opportunity_id = o.id) AS cover_project_id
           FROM opportunities o
        UNION ALL
         SELECT NULL::uuid AS uuid, c.id, COALESCE(c.contract_no, 'Contract'::text) AS "coalesce", c.client_id,
            NULL::text AS text, 'won'::text AS text, NULL::text AS text, NULL::text AS text, NULL::uuid AS uuid,
            c.contract_value, NULL::text AS text, c.updated_at, c.created_at, false, NULL::uuid
           FROM contracts c
          WHERE (c.opportunity_id IS NULL)
        ), d AS (
         SELECT deals.opportunity_id, deals.contract_id, deals.title, deals.client_id, deals.prospect_name, deals.stage,
            deals.source, deals.referrer_name, deals.brought_by_staff_id, deals.estimated_value, deals.lost_reason,
            deals.stage_changed_at, deals.created_at,
            COALESCE(deals.opportunity_id, deals.contract_id) AS engagement_id,
            c.contract_no,
            CASE WHEN deals.shared THEN NULL::numeric(14,2) ELSE c.contract_value END AS contract_value,
            c.status AS contract_status, c.signed_date,
            CASE WHEN deals.shared THEN deals.cover_project_id ELSE c.project_id END AS project_id,
            c.document_url AS contract_document_url,
            COALESCE(deals.client_id, c.client_id) AS any_client_id,
            array_position(ARRAY['lead'::text, 'qualified'::text, 'site_visit'::text, 'quoted'::text, 'negotiating'::text, 'won'::text], deals.stage) AS stage_rank,
            deals.shared,
            c.opportunity_id AS main_opportunity_id
           FROM (deals LEFT JOIN contracts c ON ((c.id = deals.contract_id)))
        ), docs AS (
         SELECT d_1.engagement_id,
            jsonb_agg(jsonb_build_object('type', r.document_type, 'label', r.label, 'status',
                CASE
                    WHEN (
                    CASE r.document_type
                        WHEN 'proforma'::text THEN (EXISTS ( SELECT 1 FROM proformas p
                          WHERE ((p.opportunity_id = d_1.opportunity_id) OR ((d_1.project_id IS NOT NULL) AND (p.project_id = d_1.project_id) AND (p.client_id = d_1.any_client_id)))))
                        WHEN 'bid_bond'::text THEN (EXISTS ( SELECT 1 FROM cpo_bonds b WHERE (b.opportunity_id = d_1.opportunity_id)))
                        WHEN 'contract'::text THEN (d_1.contract_document_url IS NOT NULL)
                        WHEN 'boq'::text THEN (EXISTS ( SELECT 1 FROM boqs q WHERE ((q.project_id = d_1.project_id) AND (q.status = 'approved'::text))))
                        ELSE false
                    END OR (EXISTS ( SELECT 1 FROM client_attachments a
                      WHERE ((a.category = r.document_type) AND ((a.opportunity_id = d_1.opportunity_id) OR (a.contract_id = d_1.contract_id) OR ((r.document_type = 'tin_licence'::text) AND (a.client_id = d_1.any_client_id))))))) THEN 'have'::text
                    WHEN (d_1.stage = 'lost'::text) THEN 'not_needed'::text
                    WHEN (r.tender_only AND (COALESCE(d_1.source, ''::text) <> 'tender'::text)) THEN 'not_needed'::text
                    WHEN (r.due_from = 'completed'::text) THEN
                    CASE WHEN (d_1.contract_status = 'completed'::text) THEN 'missing'::text ELSE 'not_yet'::text END
                    WHEN (d_1.stage_rank >= array_position(ARRAY['lead'::text, 'qualified'::text, 'site_visit'::text, 'quoted'::text, 'negotiating'::text, 'won'::text], r.due_from)) THEN 'missing'::text
                    ELSE 'not_yet'::text
                END) ORDER BY r.sort_order) AS checklist
           FROM (d d_1 CROSS JOIN sales_document_requirements r)
          WHERE r.is_active
          GROUP BY d_1.engagement_id
        ), money AS (
         SELECT d_1.engagement_id,
            COALESCE(sum(s.amount) FILTER (WHERE (s.sales_status = ANY (ARRAY['Invoiced'::sale_lifecycle_status, 'Paid'::sale_lifecycle_status]))), (0)::numeric) AS invoiced,
            COALESCE(sum(s.amount) FILTER (WHERE (s.sales_status = 'Paid'::sale_lifecycle_status)), (0)::numeric) AS received,
            count(s.id) FILTER (WHERE (s.sales_status = ANY (ARRAY['Invoiced'::sale_lifecycle_status, 'Paid'::sale_lifecycle_status]))) AS invoice_count,
            count(w.sale_id) FILTER (WHERE (w.qualifies AND (s.sales_status = 'Paid'::sale_lifecycle_status))) AS wht_certificates_due,
            count(w.sale_id) FILTER (WHERE (w.qualifies AND (s.sales_status = 'Paid'::sale_lifecycle_status) AND (EXISTS ( SELECT 1 FROM client_attachments a
                  WHERE ((a.sale_id = s.id) AND (a.category = 'wht_receipt'::text)))))) AS wht_certificates_collected
           FROM ((d d_1
             LEFT JOIN sales s ON (((s.contract_id = d_1.contract_id) AND (d_1.contract_id IS NOT NULL) AND (NOT d_1.shared) AND (NOT COALESCE(s.is_archived, false)))))
             LEFT JOIN v_sale_wht w ON ((w.sale_id = s.id)))
          GROUP BY d_1.engagement_id
        )
 SELECT d.engagement_id, d.opportunity_id, d.contract_id, d.title, d.any_client_id AS client_id,
    COALESCE(cl.client_name, d.prospect_name) AS client_name, cl.tin AS client_tin, d.stage, d.stage_changed_at,
    d.source, d.referrer_name, st.employee_name AS brought_by_name, d.estimated_value, d.lost_reason,
    d.contract_no, d.contract_value, d.contract_status, d.signed_date, d.project_id, pr.project_name,
    m.invoiced, m.received, (m.invoiced - m.received) AS outstanding,
    (COALESCE(d.contract_value, (0)::numeric) - m.invoiced) AS not_yet_invoiced,
    m.invoice_count, m.wht_certificates_due, m.wht_certificates_collected, docs.checklist,
    ( SELECT count(*) FROM jsonb_array_elements(docs.checklist) e(value) WHERE ((e.value ->> 'status'::text) = 'have'::text)) AS docs_have,
    ( SELECT count(*) FROM jsonb_array_elements(docs.checklist) e(value) WHERE ((e.value ->> 'status'::text) = 'missing'::text)) AS docs_missing,
    d.created_at,
    d.shared AS shared_contract,
    CASE WHEN d.shared THEN ( SELECT o2.title FROM opportunities o2 WHERE o2.id = d.main_opportunity_id) END AS shared_with
   FROM (((((d
     LEFT JOIN clients cl ON ((cl.id = d.any_client_id)))
     LEFT JOIN v_staff_directory st ON ((st.id = d.brought_by_staff_id)))
     LEFT JOIN projects pr ON ((pr.id = d.project_id)))
     LEFT JOIN docs ON ((docs.engagement_id = d.engagement_id)))
     LEFT JOIN money m ON ((m.engagement_id = d.engagement_id)));
