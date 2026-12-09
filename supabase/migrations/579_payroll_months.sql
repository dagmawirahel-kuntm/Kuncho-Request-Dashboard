-- 579 · Payroll by month: a Bank half and a Cash half
--
-- Until now a month's salary was paid by runs built by hand, and nothing
-- checked that everyone made it onto one (in Hidar 2019, 7 active employees
-- were on no run). Here each Ethiopian month has one payroll page, opened by
-- itself, with every active employee on it, split into a Bank half and a Cash
-- half because the two are paid differently.
--
--   * Who goes where comes from the employee record ("paid by", 576). HR can
--     move people for one month, or put them on hold with a reason. The month
--     cannot be confirmed while anyone is in neither half.
--   * Pay follows the record: start and termination dates prorate it, a
--     salary change pays each rate for its days, unpaid days come off.
--   * Each half keeps one salary run (an ordinary payroll run, so tax,
--     payslips, bank matching and the ledger work as before) plus any
--     overtime, allowance or back-pay runs for the month.
--   * Each half has a chosen bank: everyone's account at that bank is used,
--     or their primary where they have none there.
--   * HR confirms each half, then finance approves it.
--
-- Pay already matched to a bank line or paid is never touched; what is left
-- to pay goes on the half's salary run.

-- ─── Tables ──────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public.payroll_months (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ec_year         int NOT NULL,
  ec_month        int NOT NULL CHECK (ec_month BETWEEN 1 AND 12),
  start_date      date NOT NULL,
  end_date        date NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  created_by_name text,
  UNIQUE (ec_year, ec_month)
);

CREATE TABLE IF NOT EXISTS public.payroll_month_halves (
  month_id          uuid NOT NULL REFERENCES payroll_months(id) ON DELETE CASCADE,
  half              text NOT NULL CHECK (half IN ('bank', 'cash')),
  bank_id           uuid REFERENCES accounts(id),
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'confirmed')),
  confirmed_at      timestamptz,
  confirmed_by_name text,
  PRIMARY KEY (month_id, half)
);
COMMENT ON COLUMN public.payroll_month_halves.bank_id IS 'The bank chosen for this half: each person''s account there is used, their primary where they have none (579).';

CREATE TABLE IF NOT EXISTS public.payroll_month_people (
  month_id         uuid NOT NULL REFERENCES payroll_months(id) ON DELETE CASCADE,
  staff_id         uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  placement        text CHECK (placement IN ('bank', 'cash', 'both', 'hold')),
  cash_part        numeric CHECK (cash_part IS NULL OR cash_part > 0),
  hold_reason      text,
  unpaid_days      numeric NOT NULL DEFAULT 0 CHECK (unpaid_days >= 0),
  advance_recovery numeric NOT NULL DEFAULT 0 CHECK (advance_recovery >= 0),
  amount_override  numeric CHECK (amount_override IS NULL OR amount_override >= 0),
  note             text,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  updated_by_name  text,
  PRIMARY KEY (month_id, staff_id),
  CONSTRAINT payroll_month_people_hold_reason CHECK (placement IS DISTINCT FROM 'hold' OR NULLIF(btrim(hold_reason), '') IS NOT NULL)
);
COMMENT ON TABLE public.payroll_month_people IS 'This month''s changes for a person (579). placement NULL means "as their record says".';
COMMENT ON COLUMN public.payroll_month_people.amount_override IS 'Salary for the month set by hand, instead of what the record works out (579).';

ALTER TABLE public.payroll
  ADD COLUMN IF NOT EXISTS month_id uuid REFERENCES payroll_months(id),
  ADD COLUMN IF NOT EXISTS month_half text CHECK (month_half IN ('bank', 'cash')),
  ADD COLUMN IF NOT EXISTS month_main boolean NOT NULL DEFAULT false;
ALTER TABLE public.payroll DROP CONSTRAINT IF EXISTS payroll_month_whole;
ALTER TABLE public.payroll ADD CONSTRAINT payroll_month_whole CHECK ((month_id IS NULL) = (month_half IS NULL));
CREATE INDEX IF NOT EXISTS payroll_month_idx ON public.payroll (month_id, month_half) WHERE month_id IS NOT NULL;
COMMENT ON COLUMN public.payroll.month_main IS 'The run a month''s half writes to for its kind of pay (579).';

ALTER TABLE payroll_months ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_month_halves ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_month_people ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION public.payroll_month_can_read() RETURNS boolean LANGUAGE sql STABLE SET search_path TO public AS $f$
  SELECT COALESCE(get_user_role()::text, '') IN ('admin', 'finance', 'hr_officer', 'executive')
$f$;
DROP POLICY IF EXISTS payroll_months_read ON payroll_months;
CREATE POLICY payroll_months_read ON payroll_months FOR SELECT TO authenticated USING (payroll_month_can_read());
DROP POLICY IF EXISTS payroll_month_halves_read ON payroll_month_halves;
CREATE POLICY payroll_month_halves_read ON payroll_month_halves FOR SELECT TO authenticated USING (payroll_month_can_read());
DROP POLICY IF EXISTS payroll_month_people_read ON payroll_month_people;
CREATE POLICY payroll_month_people_read ON payroll_month_people FOR SELECT TO authenticated USING (payroll_month_can_read());
GRANT SELECT ON payroll_months, payroll_month_halves, payroll_month_people TO authenticated;

-- ─── What each person is due this month ──────────────────────────────────────

-- Everyone on the monthly payroll for the month, the salary their record
-- gives for the days they were employed (each salary for its own days), and
-- where it goes.
CREATE OR REPLACE FUNCTION public.payroll_month_due(p_month uuid)
RETURNS TABLE(staff_id uuid, placement text, placement_set boolean, cash_part numeric, worked_out numeric, due numeric,
              bank_due numeric, cash_due numeric, advance numeric, days_paid numeric, days_in_period numeric, flags text[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  mo payroll_months; s record; v_days numeric; v_from date; v_to date; v_amt numeric; v_end_sal numeric;
  v_paid numeric; v_place text; v_part numeric; v_due numeric; v_flags text[]; seg record;
BEGIN
  SELECT * INTO mo FROM payroll_months WHERE id = p_month;
  IF mo.id IS NULL THEN RETURN; END IF;
  v_days := mo.end_date - mo.start_date + 1;
  FOR s IN SELECT st.id, st.starting_date, st.termination_date, st.pay_method, st.cash_part_etb, r.missing,
                  mp.placement AS mp_place, mp.cash_part AS mp_part, mp.unpaid_days, mp.advance_recovery, mp.amount_override
             FROM staff st
             JOIN v_staff_payroll_readiness r ON r.staff_id = st.id
             LEFT JOIN payroll_month_people mp ON mp.month_id = mo.id AND mp.staff_id = st.id
            WHERE COALESCE(st.payment_frequency, '') <> 'Daily'
              AND (st.starting_date IS NULL OR st.starting_date <= mo.end_date)
              AND (st.termination_date IS NULL OR st.termination_date >= mo.start_date)
              AND (st.status = 'active' OR st.termination_date >= mo.start_date) LOOP
    v_from := GREATEST(mo.start_date, COALESCE(s.starting_date, mo.start_date));
    v_to := LEAST(mo.end_date, COALESCE(s.termination_date, mo.end_date));
    v_amt := 0;
    FOR seg IN SELECT g.d AS d_from, COALESCE(lead(g.d) OVER (ORDER BY g.d) - 1, v_to) AS d_to
                 FROM (SELECT v_from AS d UNION
                       SELECT c.effective_from FROM staff_salary_changes c
                        WHERE c.staff_id = s.id AND c.effective_from > v_from AND c.effective_from <= v_to) g LOOP
      v_amt := v_amt + COALESCE(staff_salary_on(s.id, seg.d_from), 0) * (seg.d_to - seg.d_from + 1) / v_days;
    END LOOP;
    v_end_sal := COALESCE(staff_salary_on(s.id, v_to), 0);
    v_paid := GREATEST(0, (v_to - v_from + 1) - COALESCE(s.unpaid_days, 0));
    v_amt := round(GREATEST(0, v_amt - COALESCE(s.unpaid_days, 0) * v_end_sal / v_days), 2);
    v_due := COALESCE(s.amount_override, v_amt);

    v_place := COALESCE(s.mp_place, s.pay_method);
    v_part := CASE WHEN s.mp_place IS NOT NULL THEN s.mp_part ELSE s.cash_part_etb END;

    v_flags := ARRAY[]::text[];
    IF s.starting_date > mo.start_date THEN v_flags := v_flags || ('Started ' || to_char(s.starting_date, 'DD Mon')); END IF;
    IF s.termination_date <= mo.end_date THEN v_flags := v_flags || ('Left ' || to_char(s.termination_date, 'DD Mon') || ' · final pay'); END IF;
    IF EXISTS (SELECT 1 FROM staff_salary_changes c WHERE c.staff_id = s.id AND c.effective_from > mo.start_date AND c.effective_from <= mo.end_date) THEN
      v_flags := v_flags || 'Salary changed this month'::text;
    END IF;
    IF COALESCE(s.unpaid_days, 0) > 0 THEN v_flags := v_flags || (trim(to_char(s.unpaid_days, 'FM990.##')) || ' unpaid days'); END IF;
    IF s.amount_override IS NOT NULL THEN v_flags := v_flags || 'Amount set by hand'::text; END IF;
    IF v_place IS NULL THEN v_flags := v_flags || 'Not placed in Bank or Cash'::text; END IF;
    IF COALESCE(v_end_sal, 0) <= 0 AND s.amount_override IS NULL THEN v_flags := v_flags || 'No salary on record'::text; END IF;

    RETURN QUERY SELECT s.id, v_place, s.mp_place IS NOT NULL, v_part, v_amt, v_due,
      CASE v_place WHEN 'bank' THEN v_due WHEN 'both' THEN v_due - LEAST(COALESCE(v_part, 0), v_due) ELSE 0 END,
      CASE v_place WHEN 'cash' THEN v_due WHEN 'both' THEN LEAST(COALESCE(v_part, 0), v_due) ELSE 0 END,
      COALESCE(s.advance_recovery, 0), v_paid, v_days, v_flags;
  END LOOP;
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_due(uuid) FROM PUBLIC, anon;

-- The account a half pays a person into: theirs at the chosen bank, else
-- their primary.
CREATE OR REPLACE FUNCTION public.payroll_month_account(p_staff uuid, p_bank uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT b.id FROM staff_bank_accounts b
   WHERE b.staff_id = p_staff AND b.is_active
   ORDER BY (p_bank IS NOT NULL AND b.bank_id = p_bank) DESC, b.is_primary DESC, (b.confirmed_at IS NOT NULL) DESC, b.created_at DESC
   LIMIT 1
$f$;
REVOKE ALL ON FUNCTION public.payroll_month_account(uuid, uuid) FROM PUBLIC, anon;

-- ─── Guards ──────────────────────────────────────────────────────────────────

-- A month's salary runs change through the month page only (bank matching,
-- which sets bank_line_id, is not affected).
CREATE OR REPLACE FUNCTION public.payroll_month_line_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_run uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.payroll_id ELSE NEW.payroll_id END; v_label text;
BEGIN
  IF COALESCE(current_setting('app.payroll_month', true), '') = 'on' THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  SELECT ec_month_name(m.ec_month) || ' ' || m.ec_year INTO v_label
    FROM payroll p JOIN payroll_months m ON m.id = p.month_id
   WHERE p.id = v_run AND COALESCE(p.payroll_type, 'Regular') = 'Regular';
  IF v_label IS NOT NULL THEN
    RAISE EXCEPTION 'This salary run is part of the % payroll. Change it on that month''s page.', v_label;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $f$;
DROP TRIGGER IF EXISTS trg_payroll_month_line_guard ON public.payroll_staff;
CREATE TRIGGER trg_payroll_month_line_guard
  BEFORE INSERT OR DELETE OR UPDATE OF base_net, advance_recovery, staff_id, payroll_id ON public.payroll_staff
  FOR EACH ROW EXECUTE FUNCTION public.payroll_month_line_guard();

-- A month with its own page takes its salary there: a salary run started by
-- hand for the same month would pay people twice.
CREATE OR REPLACE FUNCTION public.payroll_month_run_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_label text;
BEGIN
  IF NEW.month_id IS NULL AND COALESCE(NEW.payroll_type, 'Regular') = 'Regular' AND NOT COALESCE(NEW.is_archived, false)
     AND NEW.payment_status IS DISTINCT FROM 'paid' THEN
    SELECT ec_month_name(m.ec_month) || ' ' || m.ec_year INTO v_label FROM payroll_months m
     WHERE m.ec_year = NEW.tax_ec_year AND m.ec_month = NEW.tax_ec_month;
    IF v_label IS NOT NULL THEN
      RAISE EXCEPTION '% has its own payroll page. Add or change salaries there (Payroll → %).', v_label, v_label;
    END IF;
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS trg_payroll_month_run_guard ON public.payroll;
CREATE TRIGGER trg_payroll_month_run_guard
  BEFORE INSERT OR UPDATE OF start_date, end_date, payroll_type, month_id ON public.payroll
  FOR EACH ROW EXECUTE FUNCTION public.payroll_month_run_guard();

-- Approvals: a month's runs are confirmed by HR (shown as "HR confirmed";
-- stored as manager_approved) and can be set back while unpaid.
CREATE OR REPLACE FUNCTION public.enforce_payroll_approval_transitions()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE
  v_role user_role;
BEGIN
  v_role := get_user_role();

  IF NEW.approval_status IS DISTINCT FROM OLD.approval_status THEN
    IF NEW.month_id IS NOT NULL AND OLD.approval_status = 'pending' AND NEW.approval_status = 'manager_approved' THEN
      IF v_role IS NULL OR v_role NOT IN ('hr_officer', 'admin', 'executive') THEN
        RAISE EXCEPTION 'Only HR or an admin can confirm a month''s payroll';
      END IF;
      NEW.manager_approved_by := auth.uid();
      NEW.manager_approved_at := NOW();

    ELSIF NEW.month_id IS NOT NULL AND NEW.approval_status = 'pending' AND OLD.approval_status IN ('manager_approved', 'finance_approved') THEN
      IF NEW.payment_status = 'paid' THEN RAISE EXCEPTION 'This run is paid. Set it back from paid first.'; END IF;
      IF OLD.approval_status = 'finance_approved' AND (v_role IS NULL OR v_role NOT IN ('finance', 'admin')) THEN
        RAISE EXCEPTION 'Only finance or an admin can reopen a payroll finance has approved';
      END IF;
      IF v_role IS NULL OR v_role NOT IN ('hr_officer', 'admin', 'executive', 'finance') THEN
        RAISE EXCEPTION 'Only HR, finance or an admin can reopen a month''s payroll';
      END IF;
      NEW.manager_approved_by := NULL; NEW.manager_approved_at := NULL;
      NEW.finance_approved_by := NULL; NEW.finance_approved_at := NULL;

    ELSIF OLD.approval_status = 'pending' AND NEW.approval_status IN ('manager_approved', 'rejected') THEN
      IF v_role IS NULL OR v_role NOT IN ('executive', 'admin') THEN
        RAISE EXCEPTION 'Only an Executive can approve or reject a pending payroll run';
      END IF;
      NEW.manager_approved_by := auth.uid();
      NEW.manager_approved_at := NOW();

    ELSIF OLD.approval_status = 'manager_approved' AND NEW.approval_status IN ('finance_approved', 'rejected') THEN
      IF v_role IS NULL OR v_role NOT IN ('finance', 'admin') THEN
        RAISE EXCEPTION 'Only Finance can give final approval or reject an executive-approved payroll run';
      END IF;
      IF NEW.approval_status = 'finance_approved' THEN
        NEW.finance_approved_by := auth.uid();
        NEW.finance_approved_at := NOW();
      END IF;

    ELSIF OLD.approval_status = 'rejected' AND NEW.approval_status = 'pending' THEN
      NEW.rejection_reason := NULL;
      NEW.manager_approved_by := NULL;
      NEW.manager_approved_at := NULL;
      NEW.finance_approved_by := NULL;
      NEW.finance_approved_at := NULL;

    ELSE
      RAISE EXCEPTION 'Invalid approval status transition from % to %', OLD.approval_status, NEW.approval_status;
    END IF;
  END IF;

  -- Marking a run paid requires finance approval, by finance/admin only
  IF NEW.payment_status = 'paid' AND OLD.payment_status IS DISTINCT FROM 'paid' THEN
    IF NEW.approval_status <> 'finance_approved' THEN
      RAISE EXCEPTION 'A payroll run must be finance-approved before it can be marked paid';
    END IF;
    IF v_role IS NULL OR v_role NOT IN ('finance', 'admin') THEN
      RAISE EXCEPTION 'Only Finance can mark a payroll run as paid';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- ─── Keeping a month in step with the records ────────────────────────────────

-- Bring every open half of a month in line with what people are due. Runs
-- for the month's dates that are not on it yet join it (bonuses stay apart).
CREATE OR REPLACE FUNCTION public._payroll_month_sync(p_month uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  mo payroll_months; h record; d record; v_main uuid; v_locked numeric; v_locked_adv numeric; v_rest numeric;
  v_ba uuid; v_note text; v_adv numeric;
BEGIN
  SELECT * INTO mo FROM payroll_months WHERE id = p_month;
  IF mo.id IS NULL THEN RETURN; END IF;
  PERFORM set_config('app.payroll_month', 'on', true);

  -- Runs for this month made elsewhere (overtime, allowances) join it.
  UPDATE payroll p SET month_id = mo.id, month_half = CASE WHEN p.payment_method = 'Cash' THEN 'cash' ELSE 'bank' END
   WHERE p.month_id IS NULL AND NOT COALESCE(p.is_archived, false)
     AND p.tax_ec_year = mo.ec_year AND p.tax_ec_month = mo.ec_month
     AND COALESCE(p.payroll_type, 'Regular') IN ('Overtime', 'Allowance', 'Back pay');

  CREATE TEMP TABLE IF NOT EXISTS _pm_due ON COMMIT DROP AS SELECT * FROM payroll_month_due(p_month) LIMIT 0;
  TRUNCATE _pm_due;
  INSERT INTO _pm_due SELECT * FROM payroll_month_due(p_month);

  FOR h IN SELECT * FROM payroll_month_halves WHERE month_id = mo.id AND status = 'open' LOOP
    SELECT id INTO v_main FROM payroll
     WHERE month_id = mo.id AND month_half = h.half AND month_main AND COALESCE(payroll_type, 'Regular') = 'Regular'
       AND NOT COALESCE(is_archived, false) AND payment_status IS DISTINCT FROM 'paid';
    IF v_main IS NULL THEN
      UPDATE payroll SET month_main = false WHERE month_id = mo.id AND month_half = h.half AND COALESCE(payroll_type, 'Regular') = 'Regular';
      INSERT INTO payroll (payroll_type, start_date, end_date, pay_period, payment_method, payment_status, notes, month_id, month_half, month_main)
      VALUES ('Regular', mo.start_date, mo.end_date, 'Monthly', CASE h.half WHEN 'cash' THEN 'Cash' ELSE 'Bank Transfer' END, 'pending',
              ec_month_name(mo.ec_month) || ' ' || mo.ec_year || ' payroll · ' || CASE h.half WHEN 'cash' THEN 'cash' ELSE 'bank transfer' END,
              mo.id, h.half, true)
      RETURNING id INTO v_main;
    END IF;

    -- Salary: what is locked (paid, or matched to a bank line) stays; the
    -- rest of what is due goes on the main run. Other unpaid salary lines in
    -- this half fold into it.
    FOR d IN SELECT x.*, CASE h.half WHEN 'bank' THEN x.bank_due ELSE x.cash_due END AS want
               FROM _pm_due x
             UNION ALL
             -- people with salary lines here who are no longer on the month
             SELECT ps.staff_id, NULL, false, NULL, 0, 0, 0, 0, 0, NULL, NULL, '{}'::text[], 0
               FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id
              WHERE p.month_id = mo.id AND p.month_half = h.half AND COALESCE(p.payroll_type, 'Regular') = 'Regular'
                AND NOT COALESCE(p.is_archived, false) AND ps.staff_id NOT IN (SELECT staff_id FROM _pm_due)
              GROUP BY ps.staff_id LOOP
      SELECT COALESCE(sum(ps.base_net), 0), COALESCE(sum(ps.advance_recovery), 0) INTO v_locked, v_locked_adv
        FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id
       WHERE p.month_id = mo.id AND p.month_half = h.half AND COALESCE(p.payroll_type, 'Regular') = 'Regular'
         AND NOT COALESCE(p.is_archived, false) AND ps.staff_id = d.staff_id
         AND (ps.frozen_at IS NOT NULL OR ps.bank_line_id IS NOT NULL OR p.payment_status = 'paid');
      -- unlocked salary lines on other runs of the half fold into the main one
      DELETE FROM payroll_staff ps USING payroll p
       WHERE p.id = ps.payroll_id AND p.month_id = mo.id AND p.month_half = h.half
         AND COALESCE(p.payroll_type, 'Regular') = 'Regular' AND p.id <> v_main AND ps.staff_id = d.staff_id
         AND ps.frozen_at IS NULL AND ps.bank_line_id IS NULL AND p.payment_status IS DISTINCT FROM 'paid';
      v_rest := round(COALESCE(d.want, 0) - v_locked, 2);
      IF v_rest <= 0 THEN
        DELETE FROM payroll_staff ps
         WHERE ps.payroll_id = v_main AND ps.staff_id = d.staff_id AND ps.frozen_at IS NULL AND ps.bank_line_id IS NULL;
        CONTINUE;
      END IF;
      -- Advances are taken back on the cash half when paid in cash only, else on the bank half.
      v_adv := CASE WHEN (h.half = 'cash') = (d.placement = 'cash') THEN GREATEST(0, d.advance - v_locked_adv) ELSE 0 END;
      v_adv := LEAST(v_adv, v_rest);
      v_ba := payroll_month_account(d.staff_id, h.bank_id);
      v_note := NULLIF(array_to_string(d.flags, ' · '), '');
      INSERT INTO payroll_staff (payroll_id, staff_id, base_net, advance_recovery, days_paid, days_in_period, staff_bank_account_id, note)
      VALUES (v_main, d.staff_id, v_rest, v_adv, d.days_paid, d.days_in_period, v_ba, v_note)
      ON CONFLICT (payroll_id, staff_id) DO UPDATE
         SET base_net = EXCLUDED.base_net, advance_recovery = EXCLUDED.advance_recovery, days_paid = EXCLUDED.days_paid,
             days_in_period = EXCLUDED.days_in_period, staff_bank_account_id = EXCLUDED.staff_bank_account_id, note = EXCLUDED.note
       WHERE payroll_staff.frozen_at IS NULL AND payroll_staff.bank_line_id IS NULL
         AND (payroll_staff.base_net, payroll_staff.advance_recovery, payroll_staff.days_paid, payroll_staff.days_in_period,
              payroll_staff.staff_bank_account_id, payroll_staff.note)
             IS DISTINCT FROM (EXCLUDED.base_net, EXCLUDED.advance_recovery, EXCLUDED.days_paid, EXCLUDED.days_in_period,
                               EXCLUDED.staff_bank_account_id, EXCLUDED.note);
    END LOOP;

    -- The half's chosen bank also applies to its overtime and allowance lines.
    UPDATE payroll_staff ps SET staff_bank_account_id = payroll_month_account(ps.staff_id, h.bank_id)
      FROM payroll p
     WHERE p.id = ps.payroll_id AND p.month_id = mo.id AND p.month_half = h.half AND NOT COALESCE(p.is_archived, false)
       AND ps.frozen_at IS NULL AND ps.bank_line_id IS NULL AND p.payment_status IS DISTINCT FROM 'paid'
       AND ps.staff_bank_account_id IS DISTINCT FROM payroll_month_account(ps.staff_id, h.bank_id);

    -- Salary runs emptied by folding are archived.
    UPDATE payroll p SET is_archived = true
     WHERE p.month_id = mo.id AND p.month_half = h.half AND COALESCE(p.payroll_type, 'Regular') = 'Regular' AND NOT p.month_main
       AND NOT COALESCE(p.is_archived, false) AND p.payment_status IS DISTINCT FROM 'paid'
       AND NOT EXISTS (SELECT 1 FROM payroll_staff ps WHERE ps.payroll_id = p.id);
  END LOOP;
  PERFORM set_config('app.payroll_month', 'off', true);
END $f$;
REVOKE ALL ON FUNCTION public._payroll_month_sync(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.payroll_month_sync(p_month uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF NOT payroll_can_build() THEN RAISE EXCEPTION 'Only HR, finance or an admin can update a month''s payroll'; END IF;
  PERFORM _payroll_month_sync(p_month);
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_sync(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_sync(uuid) TO authenticated;

-- Open a month (or return it if open). Runs already made for its dates join
-- it: salary runs by how they pay, the biggest one becoming the half's main
-- run. Where a salary run already holds an amount for someone that differs
-- from what their record works out, that amount is kept as set by hand.
CREATE OR REPLACE FUNCTION public._payroll_month_open(p_y int, p_m int, p_by text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_id uuid; v_start date; v_end date; h text; r record;
BEGIN
  SELECT id INTO v_id FROM payroll_months WHERE ec_year = p_y AND ec_month = p_m;
  IF v_id IS NOT NULL THEN RETURN v_id; END IF;
  SELECT b.start_greg, b.end_greg INTO v_start, v_end FROM tax_period_bounds(p_y, p_m) b(start_greg, end_greg);
  IF v_start IS NULL THEN RAISE EXCEPTION 'No dates for that month'; END IF;
  INSERT INTO payroll_months (ec_year, ec_month, start_date, end_date, created_by_name)
  VALUES (p_y, p_m, v_start, v_end, p_by) RETURNING id INTO v_id;
  INSERT INTO payroll_month_halves (month_id, half) VALUES (v_id, 'bank'), (v_id, 'cash');

  UPDATE payroll p SET month_id = v_id, month_half = CASE WHEN p.payment_method = 'Cash' THEN 'cash' ELSE 'bank' END
   WHERE p.month_id IS NULL AND NOT COALESCE(p.is_archived, false)
     AND p.tax_ec_year = p_y AND p.tax_ec_month = p_m
     AND COALESCE(p.payroll_type, 'Regular') IN ('Regular', 'Overtime', 'Allowance', 'Back pay');
  FOREACH h IN ARRAY ARRAY['bank', 'cash'] LOOP
    UPDATE payroll SET month_main = true WHERE id = (
      SELECT p.id FROM payroll p WHERE p.month_id = v_id AND p.month_half = h AND COALESCE(p.payroll_type, 'Regular') = 'Regular'
         AND p.payment_status IS DISTINCT FROM 'paid'
       ORDER BY (SELECT count(*) FROM payroll_staff ps WHERE ps.payroll_id = p.id) DESC, p.created_at LIMIT 1);
  END LOOP;

  -- What its salary runs already hold is kept: the half each person was
  -- entered in, the amount, and what is taken back on advances.
  FOR r IN SELECT d.staff_id, d.due, d.placement, x.bank_t, x.cash_t, x.bank_t + x.cash_t AS total, x.adv, x.records
             FROM payroll_month_due(v_id) d
             JOIN (SELECT ps.staff_id,
                          COALESCE(sum(ps.base_net) FILTER (WHERE p.month_half = 'bank'), 0) AS bank_t,
                          COALESCE(sum(ps.base_net) FILTER (WHERE p.month_half = 'cash'), 0) AS cash_t,
                          COALESCE(sum(ps.advance_recovery), 0) AS adv,
                          string_agg(DISTINCT p.payroll_record, ', ') AS records
                     FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id
                    WHERE p.month_id = v_id AND COALESCE(p.payroll_type, 'Regular') = 'Regular' AND NOT COALESCE(p.is_archived, false)
                    GROUP BY ps.staff_id) x ON x.staff_id = d.staff_id LOOP
    DECLARE
      v_place text := CASE WHEN r.bank_t > 0 AND r.cash_t > 0 THEN 'both' WHEN r.cash_t > 0 THEN 'cash' ELSE 'bank' END;
      v_diff boolean := round(r.total, 2) <> round(r.due, 2);
    BEGIN
      IF v_diff OR r.adv > 0 OR v_place IS DISTINCT FROM r.placement THEN
        INSERT INTO payroll_month_people (month_id, staff_id, placement, cash_part, amount_override, advance_recovery, note, updated_by_name)
        VALUES (v_id, r.staff_id,
                CASE WHEN v_place IS DISTINCT FROM r.placement THEN v_place END,
                CASE WHEN v_place IS DISTINCT FROM r.placement AND v_place = 'both' THEN round(r.cash_t, 2) END,
                CASE WHEN v_diff THEN round(r.total, 2) END, r.adv,
                CASE WHEN v_diff THEN 'Amount as entered on ' || r.records END, p_by);
      END IF;
    END;
  END LOOP;

  PERFORM _payroll_month_sync(v_id);
  RETURN v_id;
END $f$;
REVOKE ALL ON FUNCTION public._payroll_month_open(int, int, text) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.payroll_month_open(p_y int, p_m int)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF NOT payroll_can_build() THEN RAISE EXCEPTION 'Only HR, finance or an admin can open a month''s payroll'; END IF;
  RETURN _payroll_month_open(p_y, p_m, notify_user_name(auth.uid()));
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_open(int, int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_open(int, int) TO authenticated;

-- Every day: once months are in use (the first is opened by a person), open
-- this month, and bring open halves of recent months in line with the records.
CREATE OR REPLACE FUNCTION public.payroll_month_daily()
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_y int; v_m int; r record;
BEGIN
  SELECT t.ec_year, t.ec_month INTO v_y, v_m FROM tax_period_for_date(CURRENT_DATE) t(ec_year, ec_month);
  IF EXISTS (SELECT 1 FROM payroll_months WHERE (ec_year, ec_month) < (v_y, v_m)) THEN
    PERFORM _payroll_month_open(v_y, v_m, 'Opened automatically');
  END IF;
  FOR r IN SELECT DISTINCT m.id FROM payroll_months m JOIN payroll_month_halves h ON h.month_id = m.id
            WHERE h.status = 'open' AND m.end_date >= CURRENT_DATE - 75 LOOP
    BEGIN
      PERFORM _payroll_month_sync(r.id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING 'payroll_month_daily: %', SQLERRM;
    END;
  END LOOP;
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_daily() FROM PUBLIC, anon, authenticated;

-- ─── Changes HR makes ────────────────────────────────────────────────────────

-- The halves a placement puts pay in.
CREATE OR REPLACE FUNCTION public.payroll_month_halves_of(p_place text)
RETURNS text[] LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE p_place WHEN 'bank' THEN ARRAY['bank'] WHEN 'cash' THEN ARRAY['cash'] WHEN 'both' THEN ARRAY['bank', 'cash'] ELSE ARRAY[]::text[] END
$f$;

CREATE OR REPLACE FUNCTION public.payroll_month_check_open(p_month uuid, p_halves text[], p_what text)
RETURNS void LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_h text;
BEGIN
  SELECT h.half INTO v_h FROM payroll_month_halves h WHERE h.month_id = p_month AND h.half = ANY (p_halves) AND h.status <> 'open' LIMIT 1;
  IF v_h IS NOT NULL THEN
    RAISE EXCEPTION 'The % half is confirmed. Reopen it to %.', initcap(v_h), p_what;
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_check_open(uuid, text[], text) FROM PUBLIC, anon;

-- Move people to Bank, Cash, both, or hold, for this month; with p_remember
-- the employee record is changed too, so later months follow.
CREATE OR REPLACE FUNCTION public.payroll_month_place(p_month uuid, p_staff uuid[], p_placement text, p_cash_part numeric DEFAULT NULL,
                                                      p_reason text DEFAULT NULL, p_remember boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_by text := notify_user_name(auth.uid()); d record; v_sid uuid; v_halves text[] := '{}';
BEGIN
  IF NOT payroll_can_build() THEN RAISE EXCEPTION 'Only HR, finance or an admin can change a month''s payroll'; END IF;
  IF p_placement NOT IN ('bank', 'cash', 'both', 'hold', 'record') THEN RAISE EXCEPTION 'Unknown placement %', p_placement; END IF;
  IF p_placement = 'hold' AND NULLIF(btrim(COALESCE(p_reason, '')), '') IS NULL THEN RAISE EXCEPTION 'Say why their pay is held'; END IF;
  IF p_placement = 'both' AND COALESCE(p_cash_part, 0) <= 0 THEN RAISE EXCEPTION 'Say how much is paid in cash'; END IF;
  IF p_remember AND p_placement NOT IN ('bank', 'cash', 'both') THEN RAISE EXCEPTION 'Only bank, cash or both can be saved on the record'; END IF;
  IF COALESCE(array_length(p_staff, 1), 0) = 0 THEN RAISE EXCEPTION 'Pick at least one person'; END IF;

  FOR d IN SELECT * FROM payroll_month_due(p_month) WHERE staff_id = ANY (p_staff) LOOP
    v_halves := v_halves || payroll_month_halves_of(d.placement);
  END LOOP;
  v_halves := v_halves || payroll_month_halves_of(CASE WHEN p_placement = 'record' THEN 'both' ELSE p_placement END);
  PERFORM payroll_month_check_open(p_month, v_halves, 'move people');

  FOREACH v_sid IN ARRAY p_staff LOOP
    IF p_remember THEN
      UPDATE staff SET pay_method = p_placement, cash_part_etb = CASE WHEN p_placement = 'both' THEN p_cash_part END WHERE id = v_sid;
    END IF;
    INSERT INTO payroll_month_people (month_id, staff_id, placement, cash_part, hold_reason, updated_at, updated_by_name)
    VALUES (p_month, v_sid,
            CASE WHEN p_remember OR p_placement = 'record' THEN NULL ELSE p_placement END,
            CASE WHEN NOT p_remember AND p_placement = 'both' THEN p_cash_part END,
            CASE WHEN p_placement = 'hold' THEN btrim(p_reason) END, now(), v_by)
    ON CONFLICT (month_id, staff_id) DO UPDATE
       SET placement = EXCLUDED.placement, cash_part = EXCLUDED.cash_part, hold_reason = EXCLUDED.hold_reason,
           updated_at = now(), updated_by_name = v_by;
  END LOOP;
  PERFORM _payroll_month_sync(p_month);
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_place(uuid, uuid[], text, numeric, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_place(uuid, uuid[], text, numeric, text, boolean) TO authenticated;

-- A person's month: unpaid days, what is taken back on advances, an amount
-- set by hand (NULL for what the record works out), a note.
CREATE OR REPLACE FUNCTION public.payroll_month_set_person(p_month uuid, p_staff uuid, p_unpaid_days numeric, p_advance numeric,
                                                           p_amount numeric DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE d record; v_open numeric; v_skip uuid;
BEGIN
  IF NOT payroll_can_build() THEN RAISE EXCEPTION 'Only HR, finance or an admin can change a month''s payroll'; END IF;
  SELECT * INTO d FROM payroll_month_due(p_month) WHERE staff_id = p_staff;
  IF d.staff_id IS NULL THEN RAISE EXCEPTION 'They are not on this month''s payroll'; END IF;
  PERFORM payroll_month_check_open(p_month, payroll_month_halves_of(d.placement), 'change their pay');
  IF COALESCE(p_unpaid_days, 0) < 0 OR COALESCE(p_unpaid_days, 0) > d.days_in_period THEN RAISE EXCEPTION 'Unpaid days must be between 0 and %', d.days_in_period; END IF;
  IF COALESCE(p_advance, 0) < 0 THEN RAISE EXCEPTION 'What is taken back cannot be negative'; END IF;
  IF COALESCE(p_amount, 0) < 0 THEN RAISE EXCEPTION 'The amount cannot be negative'; END IF;
  IF COALESCE(p_advance, 0) > 0 THEN
    SELECT p.id INTO v_skip FROM payroll p JOIN payroll_staff ps ON ps.payroll_id = p.id
     WHERE p.month_id = p_month AND p.month_main AND ps.staff_id = p_staff LIMIT 1;
    v_open := payroll_open_advance(p_staff, v_skip);
    IF p_advance > v_open + 0.005 THEN RAISE EXCEPTION 'They owe only % on cash advances', to_char(v_open, 'FM999,999,990.00'); END IF;
  END IF;
  INSERT INTO payroll_month_people (month_id, staff_id, unpaid_days, advance_recovery, amount_override, note, updated_at, updated_by_name)
  VALUES (p_month, p_staff, COALESCE(p_unpaid_days, 0), COALESCE(p_advance, 0), p_amount, NULLIF(btrim(COALESCE(p_note, '')), ''), now(), notify_user_name(auth.uid()))
  ON CONFLICT (month_id, staff_id) DO UPDATE
     SET unpaid_days = EXCLUDED.unpaid_days, advance_recovery = EXCLUDED.advance_recovery, amount_override = EXCLUDED.amount_override,
         note = EXCLUDED.note, updated_at = now(), updated_by_name = EXCLUDED.updated_by_name;
  PERFORM _payroll_month_sync(p_month);
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_set_person(uuid, uuid, numeric, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_set_person(uuid, uuid, numeric, numeric, numeric, text) TO authenticated;

-- The bank a half pays through (NULL: everyone's primary account).
CREATE OR REPLACE FUNCTION public.payroll_month_set_bank(p_month uuid, p_half text, p_bank uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF NOT payroll_can_build() THEN RAISE EXCEPTION 'Only HR, finance or an admin can change a month''s payroll'; END IF;
  PERFORM payroll_month_check_open(p_month, ARRAY[p_half], 'change its bank');
  UPDATE payroll_month_halves SET bank_id = p_bank WHERE month_id = p_month AND half = p_half;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such half'; END IF;
  PERFORM _payroll_month_sync(p_month);
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_set_bank(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_set_bank(uuid, text, uuid) TO authenticated;

-- Overtime, allowance or back pay for a person on a half: one run of each
-- kind per half. An amount of 0 takes the line off.
CREATE OR REPLACE FUNCTION public.payroll_month_set_extra(p_month uuid, p_half text, p_staff uuid, p_type text, p_amount numeric, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE mo payroll_months; v_run uuid; v_paid boolean;
BEGIN
  IF NOT payroll_can_build() THEN RAISE EXCEPTION 'Only HR, finance or an admin can change a month''s payroll'; END IF;
  IF p_type NOT IN ('Overtime', 'Allowance', 'Back pay') THEN RAISE EXCEPTION 'Add overtime, an allowance or back pay'; END IF;
  IF COALESCE(p_amount, 0) < 0 THEN RAISE EXCEPTION 'The amount cannot be negative'; END IF;
  PERFORM payroll_month_check_open(p_month, ARRAY[p_half], 'add pay');
  SELECT * INTO mo FROM payroll_months WHERE id = p_month;
  SELECT id INTO v_run FROM payroll
   WHERE month_id = p_month AND month_half = p_half AND payroll_type = p_type AND month_main
     AND NOT COALESCE(is_archived, false) AND payment_status IS DISTINCT FROM 'paid';
  IF v_run IS NULL THEN
    IF COALESCE(p_amount, 0) = 0 THEN RETURN; END IF;
    INSERT INTO payroll (payroll_type, start_date, end_date, pay_period, payment_method, payment_status, notes, month_id, month_half, month_main)
    VALUES (p_type, mo.start_date, mo.end_date, 'Monthly', CASE p_half WHEN 'cash' THEN 'Cash' ELSE 'Bank Transfer' END, 'pending',
            ec_month_name(mo.ec_month) || ' ' || mo.ec_year || ' ' || lower(p_type) || ' · ' || CASE p_half WHEN 'cash' THEN 'cash' ELSE 'bank transfer' END,
            p_month, p_half, true)
    RETURNING id INTO v_run;
  END IF;
  SELECT EXISTS (SELECT 1 FROM payroll_staff WHERE payroll_id = v_run AND staff_id = p_staff AND (frozen_at IS NOT NULL OR bank_line_id IS NOT NULL)) INTO v_paid;
  IF v_paid THEN RAISE EXCEPTION 'That pay is already matched to a bank line, so it cannot change'; END IF;
  IF COALESCE(p_amount, 0) = 0 THEN
    DELETE FROM payroll_staff ps WHERE ps.payroll_id = v_run AND ps.staff_id = p_staff;
  ELSE
    INSERT INTO payroll_staff (payroll_id, staff_id, base_net, advance_recovery, staff_bank_account_id, note)
    VALUES (v_run, p_staff, round(p_amount, 2), 0,
            payroll_month_account(p_staff, (SELECT bank_id FROM payroll_month_halves WHERE month_id = p_month AND half = p_half)),
            NULLIF(btrim(COALESCE(p_note, '')), ''))
    ON CONFLICT (payroll_id, staff_id) DO UPDATE SET base_net = EXCLUDED.base_net, note = EXCLUDED.note;
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_set_extra(uuid, text, uuid, text, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_set_extra(uuid, text, uuid, text, numeric, text) TO authenticated;

-- ─── Confirming and approving a half ─────────────────────────────────────────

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
  IF p_half = 'bank' THEN
    SELECT count(*), string_agg(DISTINCT st.employee_name, ', ') INTO v_n, v_names
      FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id JOIN staff st ON st.id = ps.staff_id
     WHERE p.month_id = p_month AND p.month_half = 'bank' AND NOT COALESCE(p.is_archived, false)
       AND ps.staff_bank_account_id IS NULL AND ps.bank_line_id IS NULL;
    IF v_n > 0 THEN
      RAISE EXCEPTION 'No bank account for: %. Add one, or move them to Cash.', v_names;
    END IF;
  END IF;

  UPDATE payroll_month_halves SET status = 'confirmed', confirmed_at = now(), confirmed_by_name = notify_user_name(auth.uid())
   WHERE month_id = p_month AND half = p_half;
  UPDATE payroll SET approval_status = 'manager_approved'
   WHERE month_id = p_month AND month_half = p_half AND NOT COALESCE(is_archived, false) AND approval_status = 'pending'
     AND EXISTS (SELECT 1 FROM payroll_staff ps WHERE ps.payroll_id = payroll.id);
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_confirm(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_confirm(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.payroll_month_reopen(p_month uuid, p_half text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('hr_officer', 'admin', 'executive', 'finance'), false) THEN
    RAISE EXCEPTION 'Only HR, finance or an admin can reopen a month''s payroll';
  END IF;
  IF EXISTS (SELECT 1 FROM payroll WHERE month_id = p_month AND month_half = p_half AND NOT COALESCE(is_archived, false)
              AND payment_status = 'paid' AND COALESCE(payroll_type, 'Regular') = 'Regular') THEN
    RAISE EXCEPTION 'The % salary is already marked paid. Set it back from paid first.', p_half;
  END IF;
  UPDATE payroll SET approval_status = 'pending'
   WHERE month_id = p_month AND month_half = p_half AND NOT COALESCE(is_archived, false)
     AND payment_status IS DISTINCT FROM 'paid' AND approval_status IN ('manager_approved', 'finance_approved');
  UPDATE payroll_month_halves SET status = 'open', confirmed_at = NULL, confirmed_by_name = NULL
   WHERE month_id = p_month AND half = p_half;
  PERFORM _payroll_month_sync(p_month);
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_reopen(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_reopen(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION public.payroll_month_approve(p_month uuid, p_half text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('finance', 'admin'), false) THEN
    RAISE EXCEPTION 'Only finance or an admin can approve a month''s payroll';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM payroll_month_halves WHERE month_id = p_month AND half = p_half AND status = 'confirmed') THEN
    RAISE EXCEPTION 'HR has not confirmed this half yet';
  END IF;
  IF EXISTS (SELECT 1 FROM payroll p WHERE p.month_id = p_month AND p.month_half = p_half AND NOT COALESCE(p.is_archived, false)
              AND p.approval_status = 'pending' AND EXISTS (SELECT 1 FROM payroll_staff ps WHERE ps.payroll_id = p.id)) THEN
    RAISE EXCEPTION 'A run was added to this half after HR confirmed it. HR needs to reopen and confirm it again.';
  END IF;
  UPDATE payroll SET approval_status = 'finance_approved'
   WHERE month_id = p_month AND month_half = p_half AND NOT COALESCE(is_archived, false) AND approval_status = 'manager_approved';
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_approve(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_approve(uuid, text) TO authenticated;

-- ─── Reading a month ─────────────────────────────────────────────────────────

-- Everything the month page shows, in one call.
CREATE OR REPLACE FUNCTION public.payroll_month_sheet(p_month uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO public AS $f$
DECLARE mo payroll_months; v_out jsonb;
BEGIN
  IF NOT payroll_month_can_read() THEN RAISE EXCEPTION 'Only HR, finance, executives or an admin can see payroll'; END IF;
  SELECT * INTO mo FROM payroll_months WHERE id = p_month;
  IF mo.id IS NULL THEN RAISE EXCEPTION 'Month not found'; END IF;

  WITH due AS (SELECT * FROM payroll_month_due(p_month)),
  lines AS (
    SELECT ps.staff_id, p.month_half AS half, p.id AS run_id, p.payroll_record AS record, COALESCE(p.payroll_type, 'Regular') AS type,
           ps.base_net, ps.net_amount, ps.advance_recovery, ps.gross_amount, ps.paye, ps.pension_employee,
           ps.staff_bank_account_id, b.account_number, b.account_holder, a.account_name AS bank_name, b.bank_id,
           (ps.frozen_at IS NOT NULL OR ps.bank_line_id IS NOT NULL OR p.payment_status = 'paid') AS locked,
           p.payment_status = 'paid' AS paid
      FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id
      LEFT JOIN staff_bank_accounts b ON b.id = ps.staff_bank_account_id
      LEFT JOIN accounts a ON a.id = b.bank_id
     WHERE p.month_id = p_month AND NOT COALESCE(p.is_archived, false)),
  people AS (
    SELECT st.id AS staff_id, st.employee_name AS name, st.role, dp.name AS department,
           staff_salary_on(st.id, mo.end_date) AS salary, st.pay_method AS record_method, st.cash_part_etb AS record_cash_part,
           d.placement, d.placement_set, d.cash_part, d.worked_out, d.due, d.bank_due, d.cash_due, d.advance, d.days_paid, d.days_in_period,
           d.flags, mp.hold_reason, COALESCE(mp.unpaid_days, 0) AS unpaid_days, mp.amount_override, mp.note,
           mp.updated_by_name, mp.updated_at,
           (SELECT count(*) FROM staff_bank_accounts b WHERE b.staff_id = st.id AND b.is_active) AS accounts,
           (SELECT COALESCE(jsonb_agg(jsonb_build_object('bank_id', b.bank_id, 'account_id', b.id)), '[]') FROM staff_bank_accounts b
             WHERE b.staff_id = st.id AND b.is_active) AS account_banks,
           payroll_open_advance(st.id, NULL) AS open_advance
      FROM due d JOIN staff st ON st.id = d.staff_id
      LEFT JOIN departments dp ON dp.id = st.department_id
      LEFT JOIN payroll_month_people mp ON mp.month_id = p_month AND mp.staff_id = st.id)
  SELECT jsonb_build_object(
    'month', jsonb_build_object('id', mo.id, 'ec_year', mo.ec_year, 'ec_month', mo.ec_month, 'label', ec_month_name(mo.ec_month) || ' ' || mo.ec_year,
                                'start_date', mo.start_date, 'end_date', mo.end_date, 'created_by_name', mo.created_by_name),
    'halves', (SELECT jsonb_agg(jsonb_build_object(
        'half', h.half, 'status', h.status, 'bank_id', h.bank_id, 'bank_name', (SELECT account_name FROM accounts WHERE id = h.bank_id),
        'confirmed_at', h.confirmed_at, 'confirmed_by_name', h.confirmed_by_name,
        'runs', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                    'id', p.id, 'record', p.payroll_record, 'type', COALESCE(p.payroll_type, 'Regular'), 'main', p.month_main,
                    'approval_status', p.approval_status, 'payment_status', p.payment_status, 'paid_on', p.paid_on,
                    'finance_approved_at', p.finance_approved_at,
                    'people', (SELECT count(*) FROM payroll_staff ps WHERE ps.payroll_id = p.id),
                    'net', (SELECT COALESCE(sum(ps.net_amount), 0) FROM payroll_staff ps WHERE ps.payroll_id = p.id))
                  ORDER BY COALESCE(p.payroll_type, 'Regular') <> 'Regular', p.payroll_type, p.created_at), '[]')
                   FROM payroll p WHERE p.month_id = mo.id AND p.month_half = h.half AND NOT COALESCE(p.is_archived, false)))
      ORDER BY h.half) FROM payroll_month_halves h WHERE h.month_id = mo.id),
    'people', (SELECT COALESCE(jsonb_agg(to_jsonb(pp) || jsonb_build_object(
        'lines', (SELECT COALESCE(jsonb_agg(to_jsonb(l) - 'staff_id' ORDER BY l.half, l.type <> 'Regular', l.type), '[]') FROM lines l WHERE l.staff_id = pp.staff_id))
      ORDER BY pp.department NULLS FIRST, pp.name), '[]') FROM people pp),
    'banks', (SELECT COALESCE(jsonb_agg(jsonb_build_object('id', x.bank_id, 'name', x.name, 'people', x.n) ORDER BY x.n DESC), '[]')
                FROM (SELECT b.bank_id, a.account_name AS name, count(DISTINCT b.staff_id) AS n
                        FROM staff_bank_accounts b JOIN accounts a ON a.id = b.bank_id
                       WHERE b.is_active AND b.staff_id IN (SELECT staff_id FROM due)
                       GROUP BY b.bank_id, a.account_name) x),
    'can_build', payroll_can_build(),
    'role', get_user_role()::text)
  INTO v_out;
  RETURN v_out;
END $f$;
REVOKE ALL ON FUNCTION public.payroll_month_sheet(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_sheet(uuid) TO authenticated;

-- The list of months, with each half's state.
CREATE OR REPLACE VIEW public.v_payroll_months WITH (security_invoker = on) AS
SELECT m.id, m.ec_year, m.ec_month, ec_month_name(m.ec_month) || ' ' || m.ec_year AS label, m.start_date, m.end_date,
       h.half, h.status, h.confirmed_at, h.confirmed_by_name,
       (SELECT count(DISTINCT ps.staff_id) FROM payroll p JOIN payroll_staff ps ON ps.payroll_id = p.id
         WHERE p.month_id = m.id AND p.month_half = h.half AND NOT COALESCE(p.is_archived, false)) AS people,
       (SELECT COALESCE(sum(ps.net_amount), 0) FROM payroll p JOIN payroll_staff ps ON ps.payroll_id = p.id
         WHERE p.month_id = m.id AND p.month_half = h.half AND NOT COALESCE(p.is_archived, false)) AS net,
       (SELECT count(*) FROM payroll p WHERE p.month_id = m.id AND p.month_half = h.half AND NOT COALESCE(p.is_archived, false)
           AND EXISTS (SELECT 1 FROM payroll_staff ps WHERE ps.payroll_id = p.id)) AS runs,
       (SELECT count(*) FROM payroll p WHERE p.month_id = m.id AND p.month_half = h.half AND NOT COALESCE(p.is_archived, false)
           AND p.approval_status = 'finance_approved' AND EXISTS (SELECT 1 FROM payroll_staff ps WHERE ps.payroll_id = p.id)) AS runs_approved,
       (SELECT count(*) FROM payroll p WHERE p.month_id = m.id AND p.month_half = h.half AND NOT COALESCE(p.is_archived, false)
           AND p.payment_status = 'paid' AND EXISTS (SELECT 1 FROM payroll_staff ps WHERE ps.payroll_id = p.id)) AS runs_paid
  FROM payroll_months m JOIN payroll_month_halves h ON h.month_id = m.id;
GRANT SELECT ON public.v_payroll_months TO authenticated;

-- People not placed, per month (for the list's warning).
CREATE OR REPLACE FUNCTION public.payroll_month_unplaced(p_month uuid)
RETURNS int LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT count(*)::int FROM payroll_month_due(p_month) WHERE placement IS NULL AND payroll_month_can_read()
$f$;
REVOKE ALL ON FUNCTION public.payroll_month_unplaced(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.payroll_month_unplaced(uuid) TO authenticated;

-- ─── Every day ───────────────────────────────────────────────────────────────
SELECT cron.unschedule('kuncho-payroll-month-daily') WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'kuncho-payroll-month-daily');
SELECT cron.schedule('kuncho-payroll-month-daily', '41 2 * * *', 'SELECT public.payroll_month_daily()');
