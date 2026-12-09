-- 580 · A half's chosen bank is used for everyone, or left blank
--
-- With a bank chosen for a half (579), people with no account at that bank
-- were paid into their primary account instead. The transfer slips for a
-- bank should show only that bank's accounts: anyone without one there is
-- left blank, to be filled in by hand or moved. With no bank chosen, each
-- person's primary account is used, as before.
--
-- A blank account no longer stops HR confirming the Bank half; the page and
-- the printed list show who is blank.

CREATE OR REPLACE FUNCTION public.payroll_month_account(p_staff uuid, p_bank uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT b.id FROM staff_bank_accounts b
   WHERE b.staff_id = p_staff AND b.is_active
     AND (p_bank IS NULL OR b.bank_id = p_bank)
   ORDER BY b.is_primary DESC, (b.confirmed_at IS NOT NULL) DESC, b.created_at DESC
   LIMIT 1
$f$;
REVOKE ALL ON FUNCTION public.payroll_month_account(uuid, uuid) FROM PUBLIC, anon;

CREATE OR REPLACE FUNCTION public.payroll_month_confirm(p_month uuid, p_half text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_n int; v_names text;
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('hr_officer', 'admin'), false) THEN
    RAISE EXCEPTION 'Only HR or an admin can confirm a month''s payroll';
  END IF;
  PERFORM payroll_month_check_open(p_month, ARRAY[p_half], 'confirm it again');
  PERFORM _payroll_month_sync(p_month);

  SELECT count(*), string_agg(st.employee_name, ', ' ORDER BY st.employee_name) INTO v_n, v_names
    FROM payroll_month_due(p_month) d JOIN staff st ON st.id = d.staff_id WHERE d.placement IS NULL;
  IF v_n > 0 THEN
    RAISE EXCEPTION '% % not in Bank, Cash or on hold: %', v_n, CASE WHEN v_n = 1 THEN 'person is' ELSE 'people are' END, v_names;
  END IF;

  UPDATE payroll_month_halves SET status = 'confirmed', confirmed_at = now(), confirmed_by_name = notify_user_name(auth.uid())
   WHERE month_id = p_month AND half = p_half;
  UPDATE payroll SET approval_status = 'manager_approved'
   WHERE month_id = p_month AND month_half = p_half AND NOT COALESCE(is_archived, false) AND approval_status = 'pending'
     AND EXISTS (SELECT 1 FROM payroll_staff ps WHERE ps.payroll_id = payroll.id);
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_confirm(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_confirm(uuid, text) TO authenticated;
