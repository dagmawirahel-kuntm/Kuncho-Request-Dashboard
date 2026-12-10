-- 583 · A proforma shared by the clients who pay it
--
-- Some jobs are paid by many clients against one quote: EFF 2026's booth
-- package (PI-2026-006, 184,000) was paid by 51 banks and fintechs. Each
-- payment was recorded with no link back to the proforma, so the proforma
-- said nothing about who had paid.
--
-- A proforma can now be shared:
--   * each paying client's payment request and invoice point to it, under
--     that client's own name; what each may be asked for is capped at the
--     proforma's total per client, not across all of them
--   * invoicing one payer does not close it for the others
--   * it is a template and is never billed to the client it is addressed
--     to (for EFF, the organiser)
--   * v_proforma_payers lists who paid what against it
--
-- PI-2026-006 is marked shared. Past EFF payments are left as they are.

ALTER TABLE public.proformas ADD COLUMN IF NOT EXISTS shared boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.proformas.shared IS
  'Shared package (583): many clients pay it, each under their own name; it is never billed to its own client';

-- What each payer may be asked for: the proforma's total, per client when it is shared.
CREATE OR REPLACE FUNCTION public.check_client_payment_request_total()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_total numeric; v_asked numeric; v_label text; v_shared boolean; v_owner uuid;
BEGIN
  IF NEW.status = 'cancelled' THEN RETURN NEW; END IF;
  IF NEW.proforma_id IS NOT NULL THEN
    SELECT total, proforma_number, shared, client_id INTO v_total, v_label, v_shared, v_owner FROM proformas WHERE id = NEW.proforma_id;
    IF v_shared AND NEW.client_id = v_owner THEN
      RAISE EXCEPTION 'Proforma % is a shared package — ask each paying client for payment under their own name', v_label;
    END IF;
    SELECT COALESCE(sum(amount), 0) INTO v_asked FROM client_payment_requests
      WHERE proforma_id = NEW.proforma_id AND status <> 'cancelled' AND id <> NEW.id
        AND (NOT v_shared OR client_id = NEW.client_id);
    IF v_total IS NOT NULL AND v_asked + NEW.amount > v_total + 1 THEN
      RAISE EXCEPTION 'Proforma % totals %; % is already requested%, so at most % more can be asked for',
        v_label, v_total, v_asked, CASE WHEN v_shared THEN ' from this client' ELSE '' END, greatest(v_total - v_asked, 0);
    END IF;
  END IF;
  IF NEW.contract_id IS NOT NULL THEN
    SELECT contract_value, contract_no INTO v_total, v_label FROM contracts WHERE id = NEW.contract_id;
    SELECT COALESCE(sum(amount), 0) INTO v_asked FROM client_payment_requests
      WHERE contract_id = NEW.contract_id AND status <> 'cancelled' AND id <> NEW.id;
    IF v_total IS NOT NULL AND v_asked + NEW.amount > v_total + 1 THEN
      RAISE EXCEPTION 'Contract % is worth %; % is already requested, so at most % more can be asked for',
        v_label, v_total, v_asked, greatest(v_total - v_asked, 0);
    END IF;
  END IF;
  RETURN NEW;
END; $function$;

-- Invoicing a payer leaves a shared proforma open for the others.
CREATE OR REPLACE FUNCTION public.invoice_client_payment_request(p_request_id uuid, p_invoice_date date DEFAULT CURRENT_DATE)
 RETURNS uuid LANGUAGE plpgsql SET search_path TO 'public'
AS $function$
DECLARE r client_payment_requests%ROWTYPE; v_project uuid; v_sale uuid; v_desc text; v_pf text; v_con text;
BEGIN
  IF NOT COALESCE(get_user_role() IN ('admin', 'finance'), false) THEN
    RAISE EXCEPTION 'Only finance or an admin can raise an invoice';
  END IF;
  SELECT * INTO r FROM client_payment_requests WHERE id = p_request_id FOR UPDATE;
  IF r.id IS NULL THEN RAISE EXCEPTION 'Payment request % not found', p_request_id; END IF;
  IF r.status <> 'issued' THEN
    RAISE EXCEPTION 'Payment request % is %; only an issued request can be invoiced', r.request_number, r.status;
  END IF;

  SELECT proforma_number INTO v_pf FROM proformas WHERE id = r.proforma_id;
  SELECT contract_no INTO v_con FROM contracts WHERE id = r.contract_id;
  v_project := COALESCE(r.project_id,
    (SELECT project_id FROM contracts WHERE id = r.contract_id),
    (SELECT project_id FROM proformas WHERE id = r.proforma_id));
  v_desc := COALESCE(NULLIF(btrim(r.title), ''), initcap(r.kind) || ' payment')
    || CASE WHEN r.percent IS NOT NULL THEN ' (' || rtrim(rtrim(r.percent::text, '0'), '.') || '%'
         || COALESCE(' of ' || COALESCE(v_pf, v_con), '') || ')' ELSE '' END;

  INSERT INTO sales (sales_description, amount, date, sales_status, client_id, project_id,
                     contract_id, proforma_id, payment_method, notes, is_final_payment)
  VALUES (v_desc, r.amount, COALESCE(p_invoice_date, current_date), 'Invoiced', r.client_id, v_project,
          r.contract_id, r.proforma_id, 'Bank Transfer', 'From payment request ' || r.request_number,
          r.kind = 'final')
  RETURNING id INTO v_sale;

  UPDATE client_payment_requests SET status = 'invoiced', sale_id = v_sale WHERE id = r.id;
  -- The quote has been taken up once any of it is invoiced (a shared one stays open for its other payers).
  UPDATE proformas SET status = 'converted', converted_sale_id = COALESCE(converted_sale_id, v_sale)
    WHERE id = r.proforma_id AND status <> 'converted' AND NOT shared;
  RETURN v_sale;
END; $function$;

-- Who has paid against a proforma: each client's requests, invoices and what came in.
CREATE OR REPLACE VIEW public.v_proforma_payers WITH (security_invoker = on) AS
WITH money AS (
  SELECT r.proforma_id, r.client_id, r.amount AS requested, 0::numeric AS invoiced, 0::numeric AS paid,
         r.request_date AS on_date, r.request_number AS ref
    FROM client_payment_requests r
   WHERE r.proforma_id IS NOT NULL AND r.status <> 'cancelled'
  UNION ALL
  SELECT s.proforma_id, s.client_id, 0, s.amount,
         CASE WHEN s.sales_status::text = 'Paid' THEN s.amount ELSE 0 END,
         COALESCE(s.payment_date, s.date), s.invoice_number
    FROM sales s
   WHERE s.proforma_id IS NOT NULL AND NOT COALESCE(s.is_archived, false)
)
SELECT m.proforma_id, m.client_id, c.client_name,
       sum(m.requested) AS requested, sum(m.invoiced) AS invoiced, sum(m.paid) AS paid,
       max(m.on_date) AS last_on, string_agg(DISTINCT m.ref, ', ') AS refs
  FROM money m JOIN clients c ON c.id = m.client_id
 GROUP BY m.proforma_id, m.client_id, c.client_name;
GRANT SELECT ON public.v_proforma_payers TO authenticated;

-- EFF 2026's booth package.
UPDATE public.proformas SET shared = true WHERE proforma_number = 'PI-2026-006' AND NOT shared;
