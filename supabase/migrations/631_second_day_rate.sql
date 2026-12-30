-- 631: one worker, two day rates.
--
-- A casual worker had one day rate. Adimasu works some days as a labourer
-- (800) and some as a plasterer (1,500), so he was entered twice to get paid
-- right, and a pay request then held two payments to one bank account.
--
--   worker_other_rates            a worker's other rates by trade, set by
--                                 admin, HR or operations (worker_set_other_rate)
--   labour_day_workers.paid_as    the trade a day is paid as, when not their own,
--                     .day_rate   and the rate it was recorded at
--
-- The PM only picks between the rates on file. A week with both rates makes a
-- line for each on the pay sheet, so days × rate still reads right; the
-- request adds them into one payment, as it does for a day line and a piece.
--
-- merge_workers keeps what each day was paid at, and two records with one bank
-- account that never worked on the same day are no longer taken for two people
-- just because one pay sheet holds both.

CREATE TABLE IF NOT EXISTS worker_other_rates (
  staff_id    uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  trade_tag   text NOT NULL,
  day_rate    numeric NOT NULL CHECK (day_rate > 0),
  set_by_name text,
  set_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (staff_id, trade_tag)
);
ALTER TABLE worker_other_rates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS worker_other_rates_read ON worker_other_rates;
CREATE POLICY worker_other_rates_read ON worker_other_rates FOR SELECT TO authenticated USING (true);
REVOKE ALL ON worker_other_rates FROM anon, authenticated;
GRANT SELECT ON worker_other_rates TO authenticated;

ALTER TABLE labour_day_workers ADD COLUMN IF NOT EXISTS paid_as text;
ALTER TABLE labour_day_workers ADD COLUMN IF NOT EXISTS day_rate numeric CHECK (day_rate > 0);
COMMENT ON COLUMN labour_day_workers.paid_as IS 'The trade this day is paid as when it is not the worker''s own (631).';
COMMENT ON COLUMN labour_day_workers.day_rate IS 'The rate for paid_as when the day was recorded. Null: the worker''s own rate.';

CREATE OR REPLACE FUNCTION worker_set_other_rate(p_staff uuid, p_trade text, p_rate numeric)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s staff%ROWTYPE; v_trade text := NULLIF(btrim(p_trade), '');
BEGIN
  IF NOT (COALESCE(get_user_role()::text IN ('admin', 'hr_officer'), false) OR labour_rate_approver()) THEN
    RAISE EXCEPTION 'Admin, HR or operations set a worker''s rates';
  END IF;
  SELECT * INTO s FROM staff WHERE id = p_staff AND employment_type = 'tier_2_casual';
  IF s.id IS NULL THEN RAISE EXCEPTION 'Casual worker not found'; END IF;
  IF v_trade IS NULL THEN RAISE EXCEPTION 'Which trade is this rate for?'; END IF;
  IF COALESCE(p_rate, 0) <= 0 THEN
    DELETE FROM worker_other_rates WHERE staff_id = p_staff AND trade_tag = v_trade;
    RETURN;
  END IF;
  IF v_trade = s.trade_tag THEN RAISE EXCEPTION 'That is their own trade: change their day rate instead'; END IF;
  INSERT INTO worker_other_rates (staff_id, trade_tag, day_rate, set_by_name)
  VALUES (p_staff, v_trade, p_rate, (SELECT full_name FROM user_profiles WHERE id = auth.uid()))
  ON CONFLICT (staff_id, trade_tag) DO UPDATE SET day_rate = EXCLUDED.day_rate, set_by_name = EXCLUDED.set_by_name, set_at = now();
END $$;
REVOKE ALL ON FUNCTION worker_set_other_rate(uuid, text, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION worker_set_other_rate(uuid, text, numeric) TO authenticated;

-- A pay sheet can hold one worker at two rates, never twice at the same one.
ALTER TABLE labor_expense_workers DROP CONSTRAINT IF EXISTS labor_expense_workers_expense_id_staff_id_key;
ALTER TABLE labor_expense_workers DROP CONSTRAINT IF EXISTS labor_expense_workers_expense_staff_rate_key;
ALTER TABLE labor_expense_workers ADD CONSTRAINT labor_expense_workers_expense_staff_rate_key UNIQUE (expense_id, staff_id, day_rate);

-- Small changes inside long functions, each checked to land exactly n times.
CREATE FUNCTION pg_temp.patch(p_fn regprocedure, VARIADIC p text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text := pg_get_functiondef(p_fn); i int := 1; n int;
BEGIN
  WHILE i <= array_length(p, 1) LOOP
    n := (length(d) - length(replace(d, p[i], ''))) / length(p[i]);
    IF n <> p[i + 2]::int THEN RAISE EXCEPTION '% : % found % times', p_fn, left(p[i], 60), n; END IF;
    d := replace(d, p[i], p[i + 1]);
    i := i + 3;
  END LOOP;
  EXECUTE d;
END $$;

SELECT pg_temp.patch('labour_day_costs(uuid, date, date, uuid)',
  'COALESCE(s.day_rate, 0) AS rate', 'COALESCE(w.day_rate, s.day_rate, 0) AS rate', '1');

SELECT pg_temp.patch('labour_day_get(uuid, date)',
  '''paid_days'', w.paid_days,', '''paid_days'', w.paid_days,
                ''paid_as'', CASE WHEN v_prefill THEN NULL ELSE w.paid_as END,
                ''paid_rate'', CASE WHEN v_prefill THEN NULL ELSE w.day_rate END,', '1');

SELECT pg_temp.patch('labour_day_snapshot(uuid)',
  '''paid_days'', w.paid_days,', '''paid_days'', w.paid_days, ''paid_as'', w.paid_as, ''day_rate'', w.day_rate,', '1');

SELECT pg_temp.patch('labour_day_save(uuid, date, jsonb, boolean, text, jsonb)',
  'v_pm uuid; v_elsewhere text;', 'v_pm uuid; v_elsewhere text; v_prev jsonb; v_as text; v_rate numeric;', '1',
  '  DELETE FROM labour_day_allocations WHERE day_id = d.id;', '  SELECT jsonb_object_agg(x.staff_id, jsonb_build_object(''as'', x.paid_as, ''rate'', x.day_rate)) INTO v_prev
    FROM labour_day_workers x WHERE x.day_id = d.id AND x.paid_as IS NOT NULL;
  DELETE FROM labour_day_allocations WHERE day_id = d.id;', '1',
  '    INSERT INTO labour_day_workers (day_id, staff_id, paid_days, overtime_hours, overtime_night_hours, note, overtime_agreed_amount)
', '    -- Paid as another of their trades. A screen that does not send it keeps what was saved.
    v_as := CASE WHEN w ? ''paid_as'' THEN NULLIF(btrim(w->>''paid_as''), '''') ELSE v_prev->(v_staff::text)->>''as'' END;
    IF v_as = st.trade_tag THEN v_as := NULL; END IF;
    v_rate := NULL;
    IF v_as IS NOT NULL THEN
      SELECT day_rate INTO v_rate FROM worker_other_rates WHERE staff_id = v_staff AND trade_tag = v_as;
      IF v_rate IS NULL AND v_prev->(v_staff::text)->>''as'' = v_as THEN v_rate := (v_prev->(v_staff::text)->>''rate'')::numeric; END IF;
      IF v_rate IS NULL THEN RAISE EXCEPTION ''% has no % rate on file: admin, HR or operations add it'', st.employee_name, replace(v_as, ''_'', '' ''); END IF;
    END IF;
    INSERT INTO labour_day_workers (day_id, staff_id, paid_days, overtime_hours, overtime_night_hours, note, paid_as, day_rate, overtime_agreed_amount)
', '1',
  'NULLIF(btrim(w->>''note''), ''''),
', 'NULLIF(btrim(w->>''note''), ''''), v_as, v_rate,
', '1');

SELECT pg_temp.patch('confirm_labour_day_pay(uuid, date, text, date)',
  'COALESCE(s.day_rate, 0) <= 0', 'COALESCE(w.day_rate, s.day_rate, 0) <= 0', '1',
  'max(c.day_rate) AS rate', 'c.day_rate AS rate', '2',
  'GROUP BY c.staff_id) x', 'GROUP BY c.staff_id, c.day_rate) x', '2');

SELECT pg_temp.patch('labour_desk_workers(date, date)',
  'max(c.day_rate)', 'c.day_rate', '1', 'GROUP BY c.staff_id, c.project_id', 'GROUP BY c.staff_id, c.project_id, c.day_rate', '1');

SELECT pg_temp.patch('labour_desk_attendance(uuid, date)',
  '''rate'', max(c.day_rate)', '''rate'', mode() WITHIN GROUP (ORDER BY c.day_rate)', '1');

SELECT pg_temp.patch('approve_labour_pay_request(uuid)',
  'SELECT count(*) FILTER (WHERE worker_pay_held(x.staff_id))', 'SELECT count(DISTINCT x.staff_id) FILTER (WHERE worker_pay_held(x.staff_id))', '1');

CREATE OR REPLACE FUNCTION workers_overlap(p_a uuid, p_b uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT (EXISTS (SELECT 1 FROM labor_expense_workers x JOIN labor_expense_workers y ON y.expense_id = x.expense_id
                   WHERE x.staff_id = p_a AND y.staff_id = p_b)
          -- One bank account: the same person entered twice can be on one sheet.
          AND NOT EXISTS (SELECT 1 FROM staff_bank_accounts a JOIN staff_bank_accounts b
                            ON b.account_number = a.account_number AND b.bank_id IS NOT DISTINCT FROM a.bank_id
                           WHERE a.staff_id = p_a AND b.staff_id = p_b AND a.is_active AND b.is_active))
      OR EXISTS (SELECT 1 FROM labour_work_entries x JOIN labour_work_entries y ON y.work_date = x.work_date
                  WHERE x.staff_id = p_a AND y.staff_id = p_b)
      OR EXISTS (SELECT 1 FROM timesheet_attendance x JOIN timesheet_attendance y ON y.work_date = x.work_date
                  WHERE x.staff_id = p_a AND y.staff_id = p_b)
      OR EXISTS (SELECT 1 FROM labour_day_workers x JOIN labour_days dx ON dx.id = x.day_id
                   JOIN labour_days dy ON dy.work_date = dx.work_date JOIN labour_day_workers y ON y.day_id = dy.id
                  WHERE x.staff_id = p_a AND y.staff_id = p_b);
$$;

SELECT pg_temp.patch('merge_workers(uuid, uuid)',
  '  -- Pay sheets keep each worker in their lines.
', '  -- Each day keeps the rate it was worked at (631).
  IF v_dup.day_rate > 0 AND v_dup.day_rate IS DISTINCT FROM v_keep.day_rate THEN
    UPDATE labour_day_workers SET day_rate = COALESCE(day_rate, v_dup.day_rate),
           paid_as = COALESCE(paid_as, NULLIF(v_dup.trade_tag, v_keep.trade_tag))
     WHERE staff_id = p_merge;
  END IF;
  UPDATE worker_other_rates d SET staff_id = p_keep
   WHERE d.staff_id = p_merge AND d.trade_tag IS DISTINCT FROM v_keep.trade_tag
     AND NOT EXISTS (SELECT 1 FROM worker_other_rates k WHERE k.staff_id = p_keep AND k.trade_tag = d.trade_tag);
  DELETE FROM worker_other_rates WHERE staff_id = p_merge;
  UPDATE labor_expense_workers SET gang_member_staff_ids = array_replace(gang_member_staff_ids, p_merge, p_keep)
   WHERE p_merge = ANY (gang_member_staff_ids);
  UPDATE labour_day_pay_runs
     SET lines = (SELECT jsonb_agg(CASE WHEN el->>''staff_id'' = p_merge::text
                                        THEN el || jsonb_build_object(''staff_id'', p_keep, ''worker_name'', v_keep.employee_name) ELSE el END ORDER BY ord)
                    FROM jsonb_array_elements(lines) WITH ORDINALITY t(el, ord))
   WHERE lines::text LIKE ''%'' || p_merge::text || ''%'';

  -- Pay sheets keep each worker in their lines.
', '1');
