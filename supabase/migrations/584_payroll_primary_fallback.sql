-- 584 · Payroll: pay through one bank, primary account for everyone else
--
-- A month's bank half can be paid through one chosen bank (580): anyone with
-- no account there is left blank on its transfer list. Now there's an option
-- on the half, off by default: "anyone without an account at that bank is
-- paid into their primary account". With it on, people at the chosen bank
-- are paid there and everyone else into whatever primary account they have.
-- With it off, nothing changes.

ALTER TABLE public.payroll_month_halves ADD COLUMN IF NOT EXISTS primary_fallback boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.payroll_month_halves.primary_fallback IS
  'With a bank chosen: anyone with no account at it is paid into their primary account instead of being left blank (584)';

-- The account to pay someone into: at the chosen bank, or (with the option
-- on) their primary account when they have none there.
CREATE OR REPLACE FUNCTION public.payroll_month_account(p_staff uuid, p_bank uuid, p_fallback boolean)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $$
  SELECT COALESCE(payroll_month_account(p_staff, p_bank),
                  CASE WHEN p_fallback AND p_bank IS NOT NULL THEN payroll_month_account(p_staff, NULL) END)
$$;

CREATE OR REPLACE FUNCTION public.payroll_month_set_fallback(p_month uuid, p_half text, p_on boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $$
BEGIN
  IF NOT payroll_can_build() THEN RAISE EXCEPTION 'Only HR, finance or an admin can change a month''s payroll'; END IF;
  PERFORM payroll_month_check_open(p_month, ARRAY[p_half], 'change how it pays');
  UPDATE payroll_month_halves SET primary_fallback = COALESCE(p_on, false) WHERE month_id = p_month AND half = p_half;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such half'; END IF;
  PERFORM _payroll_month_sync(p_month);
END $$;
GRANT EXECUTE ON FUNCTION public.payroll_month_set_fallback(uuid, text, boolean) TO authenticated;

-- The month's sync, a one-off extra line and the sheet learn the option.
-- Each is its own definition with only the account lookup (and the sheet's
-- half) changed; the checks below stop if the definition isn't the one
-- expected.
DO $do$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public._payroll_month_sync(uuid)'::regprocedure);
  IF position('payroll_month_account(d.staff_id, h.bank_id)' IN d) = 0
     OR position('payroll_month_account(ps.staff_id, h.bank_id)' IN d) = 0 THEN
    RAISE EXCEPTION '_payroll_month_sync is not the expected definition';
  END IF;
  d := replace(d, 'payroll_month_account(d.staff_id, h.bank_id)', 'payroll_month_account(d.staff_id, h.bank_id, h.primary_fallback)');
  d := replace(d, 'payroll_month_account(ps.staff_id, h.bank_id)', 'payroll_month_account(ps.staff_id, h.bank_id, h.primary_fallback)');
  EXECUTE d;

  d := pg_get_functiondef((SELECT oid FROM pg_proc WHERE proname = 'payroll_month_set_extra' AND pronamespace = 'public'::regnamespace));
  IF position('payroll_month_account(p_staff, (SELECT bank_id FROM payroll_month_halves WHERE month_id = p_month AND half = p_half))' IN d) = 0 THEN
    RAISE EXCEPTION 'payroll_month_set_extra is not the expected definition';
  END IF;
  d := replace(d, 'payroll_month_account(p_staff, (SELECT bank_id FROM payroll_month_halves WHERE month_id = p_month AND half = p_half))',
    'payroll_month_account(p_staff, (SELECT bank_id FROM payroll_month_halves WHERE month_id = p_month AND half = p_half), (SELECT primary_fallback FROM payroll_month_halves WHERE month_id = p_month AND half = p_half))');
  EXECUTE d;

  d := pg_get_functiondef((SELECT oid FROM pg_proc WHERE proname = 'payroll_month_sheet' AND pronamespace = 'public'::regnamespace));
  IF position('''bank_id'', h.bank_id, ''bank_name''' IN d) = 0 THEN
    RAISE EXCEPTION 'payroll_month_sheet is not the expected definition';
  END IF;
  d := replace(d, '''bank_id'', h.bank_id, ''bank_name''', '''bank_id'', h.bank_id, ''primary_fallback'', h.primary_fallback, ''bank_name''');
  EXECUTE d;
END $do$;
