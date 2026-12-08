-- 578: One definition of "ready for payroll", shared by the employee page
-- (src/lib/staffReadiness.ts) and payroll's run builder.
--
-- v_staff_payroll_readiness (511) now also asks for: how the person is paid
-- (576), a confirmed bank account when any of it goes by bank (577), and the
-- cash part when it's both. National ID and pay frequency move out: neither
-- is needed to pay someone or to file the PAYE and pension returns, and the
-- employee page lists them under "kept on file" instead.
--
-- Also drops set_staff_salary from 577's first draft: staff_salary_set (511)
-- already does that job and the profile uses it.
DROP FUNCTION IF EXISTS public.set_staff_salary(uuid, numeric, date, text);

CREATE OR REPLACE VIEW public.v_staff_payroll_readiness WITH (security_invoker = on) AS
SELECT s.id AS staff_id, s.employee_name, s.status, s.employment_type, s.payment_frequency, s.monthly_salary,
       staff_pension_covered(s.employment_type, s.pension_exempt) AS pension_covered,
       ba.id AS bank_account_id,
       array_remove(ARRAY[
         CASE WHEN COALESCE(s.monthly_salary, 0) <= 0 AND COALESCE(s.day_rate, 0) <= 0 THEN 'agreed net salary' END,
         CASE WHEN s.employment_type IS NULL THEN 'employment type' END,
         CASE WHEN s.starting_date IS NULL THEN 'start date' END,
         CASE WHEN s.pay_method IS NULL THEN 'paid by' END,
         CASE WHEN s.pay_method IN ('bank', 'both') AND ba.id IS NULL THEN 'bank account' END,
         CASE WHEN s.pay_method IN ('bank', 'both') AND ba.id IS NOT NULL AND ba.confirmed_at IS NULL THEN 'bank account confirmed' END,
         CASE WHEN s.pay_method = 'both' AND NOT (COALESCE(s.cash_part_etb, 0) > 0
                   AND (COALESCE(s.monthly_salary, 0) <= 0 OR s.cash_part_etb < s.monthly_salary)) THEN 'cash part' END,
         CASE WHEN NULLIF(btrim(s.tin), '') IS NULL THEN 'TIN' END,
         CASE WHEN staff_pension_covered(s.employment_type, s.pension_exempt) AND NULLIF(btrim(s.pension_no), '') IS NULL
              THEN 'pension number' END
       ]::text[], NULL) AS missing
  FROM staff s
  LEFT JOIN LATERAL (SELECT b.id, b.confirmed_at FROM staff_bank_accounts b WHERE b.staff_id = s.id AND b.is_active
                      ORDER BY b.is_primary DESC, b.created_at LIMIT 1) ba ON true
 WHERE COALESCE(s.employment_type, '') <> 'tier_2_casual'
   AND COALESCE(s.payment_frequency, '') <> 'Daily';
GRANT SELECT ON public.v_staff_payroll_readiness TO authenticated;
