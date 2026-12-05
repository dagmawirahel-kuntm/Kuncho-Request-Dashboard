-- 570: The terms a contract left as blanks, and contracts in the document register.
--
-- The printed service contract had "______" in the middle of its warranty
-- and termination clauses, so it could be signed with them still empty.
-- They are now fields on the contract, shown in the key-terms box on page
-- one, and the contract won't print until they are filled in.
--
-- A printed contract is also filed in the issued-documents register (368)
-- like proformas and invoices, so it carries a QR code that shows whether
-- the copy is genuine and current.
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS defects_period_months integer
  CHECK (defects_period_months IS NULL OR defects_period_months BETWEEN 0 AND 120);
ALTER TABLE contracts ADD COLUMN IF NOT EXISTS notice_period_days integer
  CHECK (notice_period_days IS NULL OR notice_period_days BETWEEN 1 AND 365);
COMMENT ON COLUMN contracts.defects_period_months IS 'Defects liability period after completion, in months (0 = none). Printed in the contract''s key terms.';
COMMENT ON COLUMN contracts.notice_period_days IS 'Written notice to terminate for an unremedied material breach, in days. Printed in the contract''s key terms.';

ALTER TABLE issued_documents DROP CONSTRAINT IF EXISTS issued_documents_doc_type_check;
ALTER TABLE issued_documents ADD CONSTRAINT issued_documents_doc_type_check
  CHECK (doc_type IN ('proforma', 'invoice', 'client_payment_request', 'purchase_order', 'contract'));

-- Contracts are kept by sales and finance (the roles that can edit them).
CREATE OR REPLACE FUNCTION public.can_issue_document(p_doc_type text)
 RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT COALESCE(CASE p_doc_type
    WHEN 'purchase_order' THEN get_user_role() = ANY (ARRAY['admin', 'executive', 'finance', 'procurement_officer']::user_role[])
    WHEN 'proforma'       THEN get_user_role() = ANY (ARRAY['admin', 'executive', 'finance', 'sales']::user_role[])
    WHEN 'contract'       THEN get_user_role() = ANY (ARRAY['admin', 'executive', 'finance', 'sales']::user_role[])
    ELSE get_user_role() = ANY (ARRAY['admin', 'executive', 'finance']::user_role[])
  END, false);
$function$;
