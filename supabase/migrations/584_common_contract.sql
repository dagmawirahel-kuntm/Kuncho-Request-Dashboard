-- 584 · A project's common contract, which its payers' contracts are shares of
--
-- When several clients pay for one project (447), each has a contract of its
-- own under it: their share, with its papers, invoices and payments, on the
-- project's Clients panel. Like the common proforma (449, and the shared
-- proforma, 583), a project can now name a common contract: the whole job's
-- value and terms.
--   * every other contract on the project is a payer's share of it; the
--     shares cannot add up to more than its value
--   * it is the reference, not a bill: it is left out of the project's
--     contract value (the shares make that up) and payment is never
--     requested against it
--   * its terms (scope, payment terms, retention, defects period, notice,
--     completion, VAT basis) can be copied to every payer's draft contract
--     in one go
-- Nothing existing is changed: no project has a common contract until one is
-- chosen.

ALTER TABLE public.projects ADD COLUMN IF NOT EXISTS base_contract_id uuid REFERENCES contracts(id) ON DELETE SET NULL;
COMMENT ON COLUMN public.projects.base_contract_id IS
  'The common contract (584): the whole job; the project''s other contracts are payers'' shares of it';

-- The project's value is its payers' contracts; the common contract is the reference.
CREATE OR REPLACE FUNCTION public.project_contract_total(p_project_id uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT sum(c.contract_value) FROM contracts c
   WHERE c.project_id = p_project_id AND c.status <> 'terminated'
     AND c.id IS DISTINCT FROM (SELECT p.base_contract_id FROM projects p WHERE p.id = p_project_id)
$$;

-- What the payers' shares add up to, under a project's common contract.
CREATE OR REPLACE FUNCTION public.project_contract_shares(p_project_id uuid) RETURNS numeric
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(sum(c.contract_value), 0) FROM contracts c
   WHERE c.project_id = p_project_id AND c.status <> 'terminated'
     AND c.id IS DISTINCT FROM (SELECT p.base_contract_id FROM projects p WHERE p.id = p_project_id)
$$;

-- The shares never add up to more than the common contract.
CREATE OR REPLACE FUNCTION public.contract_shares_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_base uuid; v_value numeric; v_no text; v_shares numeric;
BEGIN
  IF NEW.project_id IS NULL THEN RETURN NEW; END IF;
  SELECT p.base_contract_id INTO v_base FROM projects p WHERE p.id = NEW.project_id;
  IF v_base IS NULL THEN RETURN NEW; END IF;
  IF NEW.id = v_base THEN
    v_value := NEW.contract_value; v_no := NEW.contract_no;
    SELECT COALESCE(sum(c.contract_value), 0) INTO v_shares FROM contracts c
     WHERE c.project_id = NEW.project_id AND c.id <> v_base AND c.status <> 'terminated';
  ELSE
    SELECT c.contract_value, c.contract_no INTO v_value, v_no FROM contracts c WHERE c.id = v_base;
    SELECT COALESCE(sum(c.contract_value), 0) INTO v_shares FROM contracts c
     WHERE c.project_id = NEW.project_id AND c.id <> v_base AND c.id <> NEW.id AND c.status <> 'terminated';
    IF NEW.status <> 'terminated' THEN v_shares := v_shares + COALESCE(NEW.contract_value, 0); END IF;
  END IF;
  IF v_value IS NOT NULL AND v_shares > v_value + 1 THEN
    RAISE EXCEPTION 'The payers'' shares would come to %, more than the common contract % (%)',
      to_char(v_shares, 'FM999,999,999,990.00'), COALESCE(v_no, ''), to_char(v_value, 'FM999,999,999,990.00');
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_contract_shares_guard ON public.contracts;
CREATE TRIGGER trg_contract_shares_guard BEFORE INSERT OR UPDATE OF contract_value, project_id, status ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION public.contract_shares_guard();

-- Choosing the common contract (as for the common proforma).
CREATE OR REPLACE FUNCTION public.project_set_common_contract(p_project_id uuid, p_contract_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_value numeric; v_shares numeric;
BEGIN
  IF COALESCE(get_user_role()::text, '') NOT IN ('admin', 'finance', 'executive', 'sales') THEN
    RAISE EXCEPTION 'Only finance, sales, executive or admin can choose the common contract';
  END IF;
  IF p_contract_id IS NOT NULL THEN
    SELECT contract_value INTO v_value FROM contracts WHERE id = p_contract_id AND project_id = p_project_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'That contract is not under this project'; END IF;
    IF EXISTS (SELECT 1 FROM client_payment_requests WHERE contract_id = p_contract_id AND status <> 'cancelled')
       OR EXISTS (SELECT 1 FROM sales WHERE contract_id = p_contract_id AND NOT COALESCE(is_archived, false)) THEN
      RAISE EXCEPTION 'That contract has been billed, so it is a payer''s — make a new one for the whole job';
    END IF;
    SELECT COALESCE(sum(contract_value), 0) INTO v_shares FROM contracts
     WHERE project_id = p_project_id AND id <> p_contract_id AND status <> 'terminated';
    IF v_value IS NOT NULL AND v_shares > v_value + 1 THEN
      RAISE EXCEPTION 'The other contracts here come to %, more than that one (%) — it cannot be the whole job',
        to_char(v_shares, 'FM999,999,999,990.00'), to_char(v_value, 'FM999,999,999,990.00');
    END IF;
  END IF;
  PERFORM set_config('kuncho.contract_sync', 'on', true);
  UPDATE projects SET base_contract_id = p_contract_id WHERE id = p_project_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Project not found'; END IF;
  PERFORM set_config('kuncho.contract_sync', 'off', true);
END $$;
REVOKE ALL ON FUNCTION public.project_set_common_contract(uuid, uuid) FROM PUBLIC, anon;

-- The project's value follows when its common contract changes (from a
-- trigger, as block_manual_contract_value_edit expects of derived values).
CREATE OR REPLACE FUNCTION public.project_base_contract_total()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_total numeric;
BEGIN
  PERFORM set_config('kuncho.contract_sync', 'on', true);
  v_total := project_contract_total(NEW.id);
  UPDATE projects SET contract_value = v_total WHERE id = NEW.id AND contract_value IS DISTINCT FROM v_total;
  PERFORM set_config('kuncho.contract_sync', 'off', true);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_project_base_contract_total ON public.projects;
CREATE TRIGGER trg_project_base_contract_total AFTER UPDATE OF base_contract_id ON public.projects
  FOR EACH ROW WHEN (NEW.base_contract_id IS DISTINCT FROM OLD.base_contract_id)
  EXECUTE FUNCTION public.project_base_contract_total();
GRANT EXECUTE ON FUNCTION public.project_set_common_contract(uuid, uuid) TO authenticated;

-- Copy the common contract's terms to every payer's draft contract. What is
-- each client's own (who they are, their price, their withholding) stays.
CREATE OR REPLACE FUNCTION public.project_apply_common_contract(p_project_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE b contracts%ROWTYPE; v_n integer;
BEGIN
  IF COALESCE(get_user_role()::text, '') NOT IN ('admin', 'finance', 'executive', 'sales') THEN
    RAISE EXCEPTION 'Only finance, sales, executive or admin can change the contracts';
  END IF;
  SELECT c.* INTO b FROM contracts c JOIN projects p ON p.base_contract_id = c.id WHERE p.id = p_project_id;
  IF b.id IS NULL THEN RAISE EXCEPTION 'Choose the common contract first'; END IF;
  UPDATE contracts c SET
    scope_of_work = b.scope_of_work, payment_terms = b.payment_terms, retention_percent = b.retention_percent,
    defects_period_months = b.defects_period_months, notice_period_days = b.notice_period_days,
    completion_date = b.completion_date, contract_value_includes_vat = b.contract_value_includes_vat
   WHERE c.project_id = p_project_id AND c.id <> b.id AND c.status = 'draft';
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.project_apply_common_contract(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.project_apply_common_contract(uuid) TO authenticated;

-- Payment is asked of each payer under their own contract, never the common one.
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
    IF EXISTS (SELECT 1 FROM projects WHERE base_contract_id = NEW.contract_id) THEN
      RAISE EXCEPTION 'That is the project''s common contract — ask each payer for payment under their own contract';
    END IF;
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
