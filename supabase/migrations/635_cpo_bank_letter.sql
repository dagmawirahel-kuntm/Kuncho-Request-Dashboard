-- A CPO (cashier's payment order) as a payment request, lodged with a client
-- as a guarantee: retention, bid, performance or advance payment. It prints as
-- a letter to the bank. The money comes back, so it is never a project cost:
-- the project is kept on the CPO and its expense carries none.

ALTER TABLE public.cpo_bonds
  ADD COLUMN IF NOT EXISTS purpose text CHECK (purpose IN ('retention', 'bid', 'performance', 'advance', 'other')),
  ADD COLUMN IF NOT EXISTS project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS contract_id uuid REFERENCES public.contracts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS beneficiary text,
  ADD COLUMN IF NOT EXISTS contract_ref text,
  ADD COLUMN IF NOT EXISTS contract_date date,
  ADD COLUMN IF NOT EXISTS basis_amount numeric CHECK (basis_amount > 0),
  ADD COLUMN IF NOT EXISTS percent numeric CHECK (percent > 0 AND percent <= 100),
  ADD COLUMN IF NOT EXISTS needed_by date,
  ADD COLUMN IF NOT EXISTS due_back date,
  ADD COLUMN IF NOT EXISTS bank_name text,
  ADD COLUMN IF NOT EXISTS bank_branch text,
  ADD COLUMN IF NOT EXISTS bank_account_no text,
  ADD COLUMN IF NOT EXISTS collector_name text,
  ADD COLUMN IF NOT EXISTS collector_id_no text,
  ADD COLUMN IF NOT EXISTS letter_note text,
  ADD COLUMN IF NOT EXISTS enclosures text,
  ADD COLUMN IF NOT EXISTS letter_no text,
  ADD COLUMN IF NOT EXISTS cpo_number text,
  ADD COLUMN IF NOT EXISTS returned_on date,
  ADD COLUMN IF NOT EXISTS return_note text;
CREATE UNIQUE INDEX IF NOT EXISTS cpo_bonds_letter_no_key ON public.cpo_bonds(letter_no) WHERE letter_no IS NOT NULL;
CREATE INDEX IF NOT EXISTS cpo_bonds_project_idx ON public.cpo_bonds(project_id);
CREATE INDEX IF NOT EXISTS cpo_bonds_contract_idx ON public.cpo_bonds(contract_id);
COMMENT ON COLUMN public.cpo_bonds.project_id IS 'The project it is a guarantee for. Kept here and not on the expense, because the money comes back (635).';

-- Whoever sees the payment request sees its CPO; the person who asked, too.
DROP POLICY IF EXISTS cpo_bonds_with_expense_read ON public.cpo_bonds;
CREATE POLICY cpo_bonds_with_expense_read ON public.cpo_bonds FOR SELECT TO authenticated
  USING (requested_by = (SELECT auth.uid()) OR EXISTS (SELECT 1 FROM expenses e WHERE e.cpo_bond_id = cpo_bonds.id));

CREATE OR REPLACE FUNCTION public.can_request_cpo(p_project uuid DEFAULT NULL) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance', 'project_manager', 'operations_manager', 'procurement_officer', 'sales'), false)
      OR is_ops_manager() OR COALESCE(manages_project(p_project), false)
$$;

-- The contracts of a project with the client's name: project managers read
-- contracts but not clients.
CREATE OR REPLACE FUNCTION public.cpo_contracts(p_project uuid)
RETURNS TABLE (id uuid, contract_no text, client_name text, contract_value numeric, signed_date date, completion_date date, retention_percent numeric, defects_period_months numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT k.id, k.contract_no, btrim(c.client_name), k.contract_value, k.signed_date, k.completion_date, k.retention_percent, k.defects_period_months::numeric
    FROM contracts k LEFT JOIN clients c ON c.id = k.client_id
   WHERE k.project_id = p_project AND k.status::text NOT IN ('archived', 'terminated') AND can_request_cpo(p_project)
   ORDER BY k.signed_date DESC NULLS LAST, k.created_at DESC
$$;

-- p: purpose, project_id, contract_id, beneficiary, contract_ref, contract_date,
-- basis_amount, percent, amount, needed_by, due_back, bank_name, bank_branch,
-- bank_account_no, collector_name, collector_id_no, letter_note, enclosures,
-- opportunity_id.
CREATE OR REPLACE FUNCTION public.request_cpo(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_project uuid := NULLIF(p->>'project_id', '')::uuid; v_contract uuid := NULLIF(p->>'contract_id', '')::uuid;
  v_purpose text := p->>'purpose'; v_ben text := NULLIF(btrim(p->>'beneficiary'), ''); v_amount numeric := round(NULLIF(p->>'amount', '')::numeric, 2);
  v_name text; v_acct text := NULLIF(regexp_replace(COALESCE(p->>'bank_account_no', ''), '\s', '', 'g'), '');
  v_account uuid; v_year text := to_char(addis_today(), 'YYYY'); v_no text; v_bond uuid; v_id uuid; v_code text;
BEGIN
  IF NOT can_request_cpo(v_project) THEN RAISE EXCEPTION 'You can''t ask for a CPO. Ask the project manager or finance'; END IF;
  IF v_purpose IS NULL OR v_purpose NOT IN ('retention', 'bid', 'performance', 'advance', 'other') THEN RAISE EXCEPTION 'Say what the CPO is for'; END IF;
  SELECT btrim(project_name) INTO v_name FROM projects WHERE id = v_project;
  IF v_project IS NOT NULL AND v_name IS NULL THEN RAISE EXCEPTION 'That project no longer exists'; END IF;
  IF v_name IS NULL AND v_purpose IN ('retention', 'performance', 'advance') THEN RAISE EXCEPTION 'Pick the project it is for'; END IF;
  -- Retention often falls due after the work is delivered and costed, and this is no cost: a closed project is fine.
  IF v_contract IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contracts WHERE id = v_contract AND project_id = v_project) THEN RAISE EXCEPTION 'That contract is not on this project'; END IF;
  IF v_ben IS NULL THEN RAISE EXCEPTION 'Say who the CPO is made out to'; END IF;
  IF COALESCE(v_amount, 0) <= 0 THEN RAISE EXCEPTION 'Enter the amount'; END IF;
  IF NULLIF(p->>'due_back', '')::date < addis_today() THEN RAISE EXCEPTION 'The day it comes back can''t be in the past'; END IF;
  SELECT id INTO v_account FROM accounts WHERE regexp_replace(account_number, '\s', '', 'g') = v_acct LIMIT 1;

  PERFORM pg_advisory_xact_lock(hashtextextended('cpo_letter_no', 0));
  SELECT 'KUN-CPO-' || v_year || '-' || lpad((COALESCE(max(substring(letter_no FROM '-(\d+)$')::int), 0) + 1)::text, 2, '0')
    INTO v_no FROM cpo_bonds WHERE letter_no LIKE 'KUN-CPO-' || v_year || '-%';

  INSERT INTO cpo_bonds (bond_id_ref, letter_no, project, project_id, contract_id, purpose, beneficiary, contract_ref, contract_date, basis_amount, percent,
      total_bond_amount, bond_status, needed_by, due_back, bank_name, bank_branch, bank_account_no, paid_from_id, collector_name, collector_id_no,
      letter_note, enclosures, opportunity_id, requested_by)
  VALUES (v_no, v_no, v_name, v_project, v_contract, v_purpose, v_ben, NULLIF(btrim(p->>'contract_ref'), ''), NULLIF(p->>'contract_date', '')::date,
      NULLIF(p->>'basis_amount', '')::numeric, NULLIF(p->>'percent', '')::numeric, v_amount, 'requested', NULLIF(p->>'needed_by', '')::date,
      NULLIF(p->>'due_back', '')::date, NULLIF(btrim(p->>'bank_name'), ''), NULLIF(btrim(p->>'bank_branch'), ''), v_acct, v_account,
      NULLIF(btrim(p->>'collector_name'), ''), NULLIF(btrim(p->>'collector_id_no'), ''), NULLIF(btrim(p->>'letter_note'), ''),
      NULLIF(btrim(p->>'enclosures'), ''), NULLIF(p->>'opportunity_id', '')::uuid, auth.uid())
  RETURNING id INTO v_bond;

  INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, cpo_bond_id, account_id, vendors_name, project_name, purchaser_user_id, requested)
  VALUES ('cpo_bond', 'CPO as ' || CASE v_purpose WHEN 'retention' THEN 'retention guarantee' WHEN 'bid' THEN 'bid security' WHEN 'performance' THEN 'performance guarantee'
            WHEN 'advance' THEN 'advance payment guarantee' ELSE 'guarantee' END || COALESCE(': ' || v_name, ''),
          v_amount, addis_today(), v_bond, v_account, v_ben, v_name, auth.uid(), true)
  RETURNING id, expense_code INTO v_id, v_code;
  UPDATE cpo_bonds SET related_expense_id = v_id WHERE id = v_bond;
  RETURN jsonb_build_object('id', v_id, 'bond_id', v_bond, 'code', v_code, 'letter_no', v_no);
END $$;

-- What the letter says besides the amount and what it is for, and the number
-- the bank printed on the CPO. Finance any time; the person who asked, until
-- it is approved.
CREATE OR REPLACE FUNCTION public.save_cpo_letter(p_bond uuid, p jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b cpo_bonds%ROWTYPE; e expenses%ROWTYPE; v_acct text; v_account uuid;
  v_fin boolean := COALESCE(get_user_role()::text IN ('admin', 'finance', 'executive'), false);
BEGIN
  SELECT * INTO b FROM cpo_bonds WHERE id = p_bond FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CPO not found'; END IF;
  SELECT * INTO e FROM expenses WHERE cpo_bond_id = p_bond ORDER BY created_at LIMIT 1;
  IF NOT v_fin AND NOT (b.requested_by = auth.uid() AND e.approval_status::text IN ('pending', 'rejected')) THEN
    RAISE EXCEPTION 'Finance changes the letter once it is approved';
  END IF;
  IF p ? 'beneficiary' AND NULLIF(btrim(p->>'beneficiary'), '') IS NULL THEN RAISE EXCEPTION 'Say who the CPO is made out to'; END IF;
  IF p ? 'beneficiary' AND btrim(p->>'beneficiary') IS DISTINCT FROM b.beneficiary AND e.payment_state IN ('sent', 'paid') THEN
    RAISE EXCEPTION 'The bank already has this request, so who it is made out to can''t change';
  END IF;
  IF p ? 'cpo_number' AND NOT v_fin THEN RAISE EXCEPTION 'Finance records the CPO number'; END IF;
  v_acct := CASE WHEN p ? 'bank_account_no' THEN NULLIF(regexp_replace(COALESCE(p->>'bank_account_no', ''), '\s', '', 'g'), '') ELSE b.bank_account_no END;
  SELECT id INTO v_account FROM accounts WHERE regexp_replace(account_number, '\s', '', 'g') = v_acct LIMIT 1;
  UPDATE cpo_bonds SET
    beneficiary     = CASE WHEN p ? 'beneficiary' THEN btrim(p->>'beneficiary') ELSE beneficiary END,
    needed_by       = CASE WHEN p ? 'needed_by' THEN NULLIF(p->>'needed_by', '')::date ELSE needed_by END,
    due_back        = CASE WHEN p ? 'due_back' THEN NULLIF(p->>'due_back', '')::date ELSE due_back END,
    bank_name       = CASE WHEN p ? 'bank_name' THEN NULLIF(btrim(p->>'bank_name'), '') ELSE bank_name END,
    bank_branch     = CASE WHEN p ? 'bank_branch' THEN NULLIF(btrim(p->>'bank_branch'), '') ELSE bank_branch END,
    bank_account_no = v_acct,
    paid_from_id    = COALESCE(v_account, paid_from_id),
    collector_name  = CASE WHEN p ? 'collector_name' THEN NULLIF(btrim(p->>'collector_name'), '') ELSE collector_name END,
    collector_id_no = CASE WHEN p ? 'collector_id_no' THEN NULLIF(btrim(p->>'collector_id_no'), '') ELSE collector_id_no END,
    letter_note     = CASE WHEN p ? 'letter_note' THEN NULLIF(btrim(p->>'letter_note'), '') ELSE letter_note END,
    enclosures      = CASE WHEN p ? 'enclosures' THEN NULLIF(btrim(p->>'enclosures'), '') ELSE enclosures END,
    cpo_number      = CASE WHEN p ? 'cpo_number' THEN NULLIF(btrim(p->>'cpo_number'), '') ELSE cpo_number END
  WHERE id = p_bond;
  IF e.id IS NOT NULL AND COALESCE(e.payment_state, 'unpaid') IN ('unpaid', 'approved_to_pay') THEN
    UPDATE expenses SET vendors_name = CASE WHEN p ? 'beneficiary' THEN btrim(p->>'beneficiary') ELSE vendors_name END,
                        -- The account on a payment is finance's; another change reaches it at approval, below.
                        account_id = CASE WHEN get_user_role()::text IN ('admin', 'finance') THEN COALESCE(v_account, account_id) ELSE account_id END WHERE id = e.id;
  END IF;
END $$;

-- The client gave it back. The money itself is explained on the bank line
-- ("CPO money returned"), which is what takes it off the books.
CREATE OR REPLACE FUNCTION public.cpo_came_back(p_bond uuid, p_on date DEFAULT NULL, p_note text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b cpo_bonds%ROWTYPE; v_on date := COALESCE(p_on, addis_today());
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'finance', 'executive'), false) THEN RAISE EXCEPTION 'Finance records that a CPO came back'; END IF;
  SELECT * INTO b FROM cpo_bonds WHERE id = p_bond FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'CPO not found'; END IF;
  IF lower(COALESCE(b.bond_status, '')) <> 'active' THEN RAISE EXCEPTION 'Only a CPO that is with the client can come back'; END IF;
  IF v_on > addis_today() THEN RAISE EXCEPTION 'The date can''t be in the future'; END IF;
  UPDATE cpo_bonds SET bond_status = 'Released', returned_on = v_on, return_note = NULLIF(btrim(p_note), '') WHERE id = p_bond;
END $$;

-- The CPO follows its payment request.
CREATE OR REPLACE FUNCTION public.trg_cpo_follows_expense() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  UPDATE cpo_bonds SET total_bond_amount = NEW.amount_etb,
    bond_status = CASE
      WHEN bond_status IN ('Released', 'Forfeited') THEN bond_status
      WHEN NEW.payment_state = 'void' OR NEW.approval_status::text = 'rejected' THEN 'Cancelled'
      WHEN NEW.payment_state IN ('sent', 'paid') THEN 'Active'
      ELSE 'requested' END
   WHERE id = NEW.cpo_bond_id AND letter_no IS NOT NULL;
  -- The account the letter names is the account it is paid from.
  IF NEW.approval_status::text = 'finance_approved' AND OLD.approval_status IS DISTINCT FROM NEW.approval_status
     AND COALESCE(NEW.payment_state, 'unpaid') IN ('unpaid', 'approved_to_pay') AND get_user_role()::text IN ('admin', 'finance') THEN
    UPDATE expenses e SET account_id = b.paid_from_id FROM cpo_bonds b
     WHERE e.id = NEW.id AND b.id = NEW.cpo_bond_id AND b.letter_no IS NOT NULL AND b.paid_from_id IS NOT NULL AND e.account_id IS DISTINCT FROM b.paid_from_id;
  END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_zz_cpo_follows_expense ON public.expenses;
CREATE TRIGGER trg_zz_cpo_follows_expense AFTER UPDATE OF approval_status, payment_state, amount_etb ON public.expenses
  FOR EACH ROW WHEN (NEW.cpo_bond_id IS NOT NULL) EXECUTE FUNCTION trg_cpo_follows_expense();

REVOKE ALL ON FUNCTION public.can_request_cpo(uuid), public.cpo_contracts(uuid), public.request_cpo(jsonb), public.save_cpo_letter(uuid, jsonb),
  public.cpo_came_back(uuid, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.trg_cpo_follows_expense() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_request_cpo(uuid), public.cpo_contracts(uuid), public.request_cpo(jsonb), public.save_cpo_letter(uuid, jsonb),
  public.cpo_came_back(uuid, date, text) TO authenticated;

-- The letter is filed like our other documents.
ALTER TABLE public.issued_documents DROP CONSTRAINT IF EXISTS issued_documents_doc_type_check;
ALTER TABLE public.issued_documents ADD CONSTRAINT issued_documents_doc_type_check
  CHECK (doc_type = ANY (ARRAY['proforma', 'invoice', 'client_payment_request', 'purchase_order', 'contract', 'variation', 'bank_letter']));

-- Money back from a CPO clears the account it was paid into (1310, Bonds and deposits).
DO $$
DECLARE d text;
  a text := 'WHEN ''refund_owed'' THEN ''2060'' END';
BEGIN
  d := pg_get_functiondef('public.bank_classification_coa(text,text)'::regprocedure);
  IF position('cpo_returned' IN d) = 0 THEN
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'bank_classification_coa has changed; patch it by hand'; END IF;
    EXECUTE replace(d, a, 'WHEN ''refund_owed'' THEN ''2060'' WHEN ''cpo_returned'' THEN ''1310'' END');
  END IF;
END $$;

-- A CPO has no project on its expense on purpose, and the client it is made
-- out to is typed on purpose: neither is something to fix. The CPO itself is
-- its paper, so no receipt is expected.
DO $$
DECLARE d text := pg_get_functiondef('public.expense_issues(expenses)'::regprocedure);
  a1 text := 'CASE WHEN e.project_id IS NULL AND NOT e.is_overhead';
  a2 text := 'CASE WHEN e.vendor_id IS NULL AND e.paid_to_staff_id IS NULL';
  a3 text := 'CASE WHEN e.receipt_url IS NULL AND e.payment_state IN (''paid'', ''sent'')';
  a text;
BEGIN
  IF position('cpo_bond' IN d) = 0 THEN
    FOREACH a IN ARRAY ARRAY[a1, a2, a3] LOOP
      IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'expense_issues has changed; patch it by hand'; END IF;
      d := replace(d, a, a || ' AND e.expense_type IS DISTINCT FROM ''cpo_bond''');
    END LOOP;
    EXECUTE d;
  END IF;
END $$;

DO $$
DECLARE d text := pg_get_viewdef('public.v_costs_needing_project'::regclass);
  a text := '(e.project_id IS NULL) AND (NOT e.is_overhead)';
BEGIN
  IF position('cpo_bond' IN d) = 0 THEN
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'v_costs_needing_project has changed; patch it by hand'; END IF;
    EXECUTE 'CREATE OR REPLACE VIEW public.v_costs_needing_project WITH (security_invoker = true) AS '
      || replace(d, a, a || ' AND (e.expense_type IS DISTINCT FROM ''cpo_bond''::expense_category)');
  END IF;
  -- The queue names the project the CPO is a guarantee for.
  d := pg_get_viewdef('public.v_expense_approval_queue'::regclass);
  a := '    p.project_name,';
  IF position('cpo_bond' IN d) = 0 THEN
    IF (length(d) - length(replace(d, a, ''))) / length(a) <> 1 THEN RAISE EXCEPTION 'v_expense_approval_queue has changed; patch it by hand'; END IF;
    EXECUTE 'CREATE OR REPLACE VIEW public.v_expense_approval_queue WITH (security_invoker = true) AS '
      || replace(d, a, '    COALESCE(p.project_name, CASE WHEN e.cpo_bond_id IS NOT NULL THEN e.project_name END) AS project_name,');
  END IF;
END $$;
