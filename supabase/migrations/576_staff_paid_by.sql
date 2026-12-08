-- 576: How each employee is paid — bank, cash, or (rarely) both — on the
-- employee, not on the payroll run.
--
-- Until now a payroll run carried the method (Bank Transfer / Cash), so the
-- same people were sorted into runs by hand each month and nothing on the
-- record said how someone is paid. With it on the employee, payroll can build
-- the month's Bank run and Cash run itself, and cash and bank payroll can
-- post to their own ledger accounts.
--
--   pay_method    bank | cash | both
--   cash_part_etb with 'both': the part of the agreed net paid in cash; the
--                 rest goes to their bank account.
--
-- Filled from each active employee's latest regular payroll run (72 bank,
-- 1 cash on 8 Dec 2026). Casual (Tier 2) workers are paid through Labour and
-- are left out.
ALTER TABLE staff ADD COLUMN IF NOT EXISTS pay_method text
  CHECK (pay_method IS NULL OR pay_method IN ('bank', 'cash', 'both'));
ALTER TABLE staff ADD COLUMN IF NOT EXISTS cash_part_etb numeric
  CHECK (cash_part_etb IS NULL OR cash_part_etb > 0);
ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_cash_part_only_for_both;
ALTER TABLE staff ADD CONSTRAINT staff_cash_part_only_for_both
  CHECK (cash_part_etb IS NULL OR pay_method = 'both');
COMMENT ON COLUMN staff.pay_method IS 'How the employee is paid: bank, cash or both (576). Payroll builds its Bank and Cash runs from this.';
COMMENT ON COLUMN staff.cash_part_etb IS 'With pay_method both: the part of the agreed net salary paid in cash (576).';

UPDATE staff s
   SET pay_method = CASE last.method WHEN 'Cash' THEN 'cash' WHEN 'Bank Transfer' THEN 'bank' END
  FROM (
    SELECT DISTINCT ON (ps.staff_id) ps.staff_id, p.payment_method AS method
      FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id
     WHERE p.payroll_type = 'Regular' AND NOT COALESCE(p.is_archived, false)
       AND p.payment_method IN ('Cash', 'Bank Transfer')
     ORDER BY ps.staff_id, p.start_date DESC, p.created_at DESC
  ) last
 WHERE last.staff_id = s.id AND s.pay_method IS NULL
   AND s.employment_type IS DISTINCT FROM 'tier_2_casual';
