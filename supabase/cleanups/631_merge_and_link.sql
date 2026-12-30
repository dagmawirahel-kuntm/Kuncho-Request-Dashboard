-- Run once on 30 Dec 2026, after 631. Kept as a record; it matches nothing on a second run.
--
-- 1. Adimasu mola, "Adimasu ( Plasterer )" and "Admasu Molla" are one person:
--    merged into Adimasu mola (800 a day), with 1,500 on file for plasterer days.
--    Past pay kept as it was.
-- 2. 55 invoices linked to the contracts already on file for them. The 50 EFF
--    exhibitor contracts archived by 630 (no value, no date, no file) are back as
--    drafts, each with its invoice's amount as its value. The other 7 archived
--    contracts have no invoice and stay archived.
-- Checked in the same transaction: no invoice amount, withholding or approval
-- changed, and no ledger account moved.
DO $$
DECLARE eff uuid := (SELECT id FROM projects WHERE project_name = 'EFF 2026');
BEGIN
  -- Anbesa Bank's contract was under a second record of the same client.
  UPDATE contracts c SET client_id = s.client_id FROM sales s WHERE c.contract_no = 'KUN-CON-2026-19' AND s.invoice_number = 'INV-2026-044';
  UPDATE contracts c SET status = 'draft', contract_value = s.amount
    FROM sales s WHERE s.package_id IS NOT NULL AND s.contract_id IS NULL AND NOT s.is_archived AND s.sales_status <> 'Cancelled'
     AND s.project_id = eff AND c.project_id = eff AND c.client_id = s.client_id AND c.contract_value IS NULL;
  UPDATE sales s SET contract_id = c.id FROM contracts c
   WHERE s.package_id IS NOT NULL AND s.contract_id IS NULL AND NOT s.is_archived AND s.sales_status <> 'Cancelled'
     AND s.project_id = eff AND c.project_id = eff AND c.client_id = s.client_id AND c.status NOT IN ('archived', 'terminated');
  UPDATE sales s SET contract_id = c.id FROM contracts c
   WHERE s.contract_id IS NULL AND ((s.invoice_number = 'INV-2026-073' AND c.contract_no = 'KUN-2026-01')
                                 OR (s.invoice_number = 'INV-2026-061' AND c.contract_no = 'KUN-CON-2026-06'));
END $$;
