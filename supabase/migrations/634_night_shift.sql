-- 634: a night shift on the day sheet.
--
-- A casual worker's day was a half or a whole day, with overtime on top, so a
-- night with no day work could only be entered as a day. The night rate for
-- hours after 10 pm was in the settings, but no sheet could enter such hours.
--
--   labour_day_workers.night_pay     null: a day. Otherwise a night, paid
--                                      hours   night_hours × rate ÷ 8 × the night rate
--                                              (the rest day or holiday rate if higher)
--                                      day     one normal day
--                                      amount  night_amount, agreed for that night
--
-- A night counts as one day of work and is allocated like one. It is its own
-- shift: a worker can be on one project by day and on another that night.
-- Someone who works the day and then the night on one project keeps the day
-- and has the night as overtime, with the hours after 10 pm entered.

ALTER TABLE labour_day_workers ADD COLUMN IF NOT EXISTS night_pay text CHECK (night_pay IN ('hours', 'day', 'amount'));
ALTER TABLE labour_day_workers ADD COLUMN IF NOT EXISTS night_hours numeric CHECK (night_hours > 0 AND night_hours <= 16);
ALTER TABLE labour_day_workers ADD COLUMN IF NOT EXISTS night_amount numeric CHECK (night_amount > 0);
ALTER TABLE labour_day_workers DROP CONSTRAINT IF EXISTS labour_day_workers_night_check;
ALTER TABLE labour_day_workers ADD CONSTRAINT labour_day_workers_night_check CHECK (
  CASE night_pay WHEN 'hours' THEN night_hours IS NOT NULL WHEN 'amount' THEN night_amount IS NOT NULL ELSE true END);
COMMENT ON COLUMN labour_day_workers.night_pay IS 'A night shift, and how it is paid: hours, day (one normal day) or amount. Null: a day (634).';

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

-- The night's pay stands in for the day rate, so days × rate still reads right
-- on every sheet, request and cost report that uses these lines.
SELECT pg_temp.patch('labour_day_costs(uuid, date, date, uuid)',
  'w.overtime_agreed_amount AS agreed,', 'w.overtime_agreed_amount AS agreed, w.night_pay, w.night_hours, w.night_amount,', '1',
  '    SELECT w.*,
', '    SELECT w.*,
           CASE w.night_pay WHEN ''hours'' THEN round(w.night_hours * w.rate / 8 * GREATEST(o.night_multiplier, m.mult), 2) / w.paid_days
                            WHEN ''amount'' THEN w.night_amount / w.paid_days ELSE w.rate END AS pay,
', '1',
  'p.rate', 'p.pay', '3');

SELECT pg_temp.patch('labour_day_get(uuid, date)',
  '''paid_days'', w.paid_days,', '''paid_days'', w.paid_days,
                ''night_pay'', w.night_pay, ''night_hours'', w.night_hours, ''night_amount'', w.night_amount,', '1',
  'd2.project_id <> p_project),
', 'd2.project_id <> p_project AND w2.night_pay IS NULL),
                ''elsewhere_night'', (SELECT COALESCE(sum(w2.paid_days), 0) FROM labour_day_workers w2 JOIN labour_days d2 ON d2.id = w2.day_id
                               WHERE w2.staff_id = w.staff_id AND d2.work_date = p_date AND d2.project_id <> p_project AND w2.night_pay IS NOT NULL),
', '1',
  '    ''starts_on'', s.starts_on,
', '    ''starts_on'', s.starts_on,
    ''night_multiplier'', (SELECT GREATEST(o.night_multiplier, CASE k.day_kind WHEN ''holiday'' THEN o.holiday_multiplier WHEN ''rest_day'' THEN o.rest_day_multiplier ELSE o.evening_multiplier END)
                            FROM labour_overtime_settings o, labour_overtime_day(p_project, p_date) k WHERE o.id),
', '1');

SELECT pg_temp.patch('labour_day_snapshot(uuid)',
  '''paid_days'', w.paid_days,', '''paid_days'', w.paid_days, ''night_pay'', w.night_pay, ''night_hours'', w.night_hours, ''night_amount'', w.night_amount,', '1');

SELECT pg_temp.patch('labour_day_save(uuid, date, jsonb, boolean, text, jsonb)',
  'v_as text; v_rate numeric;', 'v_as text; v_rate numeric; v_np text; v_nh numeric; v_na numeric;', '1',
  'jsonb_build_object(''as'', x.paid_as, ''rate'', x.day_rate))', 'jsonb_build_object(''as'', x.paid_as, ''rate'', x.day_rate, ''np'', x.night_pay, ''nh'', x.night_hours, ''na'', x.night_amount))', '1',
  'x.paid_as IS NOT NULL;', '(x.paid_as IS NOT NULL OR x.night_pay IS NOT NULL);', '1',
  '    SELECT COALESCE(sum(w2.paid_days), 0), string_agg', '    -- A night shift. A screen that does not send it keeps what was saved.
    IF w ? ''night_pay'' THEN
      v_np := NULLIF(w->>''night_pay'', ''''); v_nh := NULLIF(w->>''night_hours'', '''')::numeric; v_na := NULLIF(w->>''night_amount'', '''')::numeric;
    ELSE
      v_np := v_prev->(v_staff::text)->>''np''; v_nh := (v_prev->(v_staff::text)->>''nh'')::numeric; v_na := (v_prev->(v_staff::text)->>''na'')::numeric;
    END IF;
    IF v_np IS NOT NULL AND v_np NOT IN (''hours'', ''day'', ''amount'') THEN RAISE EXCEPTION ''%: a night is paid by the hour, as a day, or a fixed amount'', st.employee_name; END IF;
    IF v_np IS DISTINCT FROM ''hours'' THEN v_nh := NULL; ELSIF COALESCE(v_nh, 0) <= 0 OR v_nh > 16 THEN
      RAISE EXCEPTION ''%: enter the hours worked that night (up to 16)'', st.employee_name; END IF;
    IF v_np IS DISTINCT FROM ''amount'' THEN v_na := NULL; ELSIF COALESCE(v_na, 0) <= 0 THEN
      RAISE EXCEPTION ''%: enter the amount agreed for the night'', st.employee_name; END IF;
    SELECT COALESCE(sum(w2.paid_days), 0), string_agg', '1',
  'AND d2.id <> d.id;
', 'AND d2.id <> d.id
       AND (w2.night_pay IS NOT NULL) = (v_np IS NOT NULL);
', '1',
  '    IF v_other + v_paid > 1 THEN
', '    IF v_other + v_paid > 1 AND v_np IS NOT NULL THEN
      RAISE EXCEPTION ''% is already on the % sheet for the night of %'', st.employee_name, v_elsewhere, to_char(p_date, ''DD Mon'');
    END IF;
    IF v_other + v_paid > 1 THEN
', '1',
  '    -- Paid as another of their trades.', '    IF v_np IS NOT NULL THEN v_ot := 0; v_night := 0; END IF;
    -- Paid as another of their trades.', '1',
  'note, paid_as, day_rate, overtime_agreed_amount)', 'note, paid_as, day_rate, night_pay, night_hours, night_amount, overtime_agreed_amount)', '1',
  'v_as, v_rate,
', 'v_as, v_rate, v_np, v_nh, v_na,
', '1',
  'CASE WHEN NULLIF(w->>''overtime_amount'', '''') IS NOT NULL THEN', 'CASE WHEN v_np IS NULL AND NULLIF(w->>''overtime_amount'', '''') IS NOT NULL THEN', '1');

-- A fixed amount needs no day rate; the pay sheet says how many were nights.
SELECT pg_temp.patch('confirm_labour_day_pay(uuid, date, text, date)',
  'COALESCE(w.day_rate, s.day_rate, 0) <= 0', 'COALESCE(w.day_rate, s.day_rate, 0) <= 0 AND w.night_pay IS DISTINCT FROM ''amount''', '1',
  '''hours'', x.days * 8,', '''hours'', CASE WHEN x.nights IS NULL THEN x.days * 8 END, ''nights'', x.nights,', '1',
  'sum(c.days) FILTER (WHERE c.bucket NOT IN (''build'', ''repair'')) AS other', 'sum(c.days) FILTER (WHERE c.bucket NOT IN (''build'', ''repair'')) AS other,
                   sum(c.days) FILTER (WHERE EXISTS (SELECT 1 FROM labour_day_workers nw WHERE nw.day_id = c.day_id AND nw.staff_id = c.staff_id AND nw.night_pay IS NOT NULL)) AS nights', '1');

SELECT pg_temp.patch('labour_desk_attendance(uuid, date)',
  '''date'', c.work_date, ''days'', c.days,', '''date'', c.work_date, ''days'', c.days,
                                                       ''night'', EXISTS (SELECT 1 FROM labour_day_workers nw WHERE nw.day_id = c.day_id AND nw.staff_id = c.staff_id AND nw.night_pay IS NOT NULL),', '1');
