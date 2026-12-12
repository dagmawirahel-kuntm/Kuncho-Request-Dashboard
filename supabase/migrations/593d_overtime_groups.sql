-- 593d: the overtime sheet as PMs fill it: groups of workers ticked on a
-- list, each group with its date, project, kind of time (morning, night,
-- Sunday, holiday) and how many hours. Each ticked worker is still one line,
-- so HR approves or cuts each person. Night ticked: the hours are night hours.
ALTER TABLE overtime_lines
  ADD COLUMN IF NOT EXISTS kinds text[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS group_no integer NOT NULL DEFAULT 1;
DO $$ BEGIN
  ALTER TABLE overtime_lines ADD CONSTRAINT overtime_lines_kinds_check
    CHECK (kinds <@ ARRAY['morning', 'night', 'sunday', 'holiday']::text[]);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$
DECLARE v text;
BEGIN
  SELECT pg_get_functiondef('tg_overtime_line_tidy()'::regprocedure) INTO v;
  IF position('593d' IN v) = 0 THEN
    v := replace(v, '  NEW.night_hours := LEAST(COALESCE(NEW.night_hours, 0), NEW.hours);',
'  -- 593d: no clock times: ticking Night makes the hours night hours.
  IF NEW.start_time IS NULL OR NEW.end_time IS NULL THEN
    NEW.night_hours := CASE WHEN ''night'' = ANY (NEW.kinds) THEN NEW.hours ELSE 0 END;
  END IF;
  NEW.night_hours := LEAST(COALESCE(NEW.night_hours, 0), NEW.hours);');
    IF position('593d' IN v) = 0 THEN RAISE EXCEPTION 'tidy patch did not apply'; END IF;
    EXECUTE v;
  END IF;
END $$;

DROP VIEW IF EXISTS v_overtime_lines;
CREATE VIEW v_overtime_lines WITH (security_invoker = true) AS
SELECT l.*, s.ref, s.status AS sheet_status, s.sheet_date, s.filled_by, s.written_by_name,
       ot_user_name(s.filled_by) AS filled_by_name, st.employee_name, st.staff_type,
       btrim(p.project_name) AS project_name, pr.payroll_record
  FROM overtime_lines l
  JOIN overtime_sheets s ON s.id = l.sheet_id
  LEFT JOIN staff st ON st.id = l.staff_id
  LEFT JOIN projects p ON p.id = l.project_id
  LEFT JOIN payroll pr ON pr.id = l.payroll_id;
GRANT SELECT ON v_overtime_lines TO authenticated;
