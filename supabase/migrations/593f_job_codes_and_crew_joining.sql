-- 593f: jobs get a code (WO-0001…), an overtime group can say which job it
-- was for, and anyone who works on a job they weren't on (overtime or the
-- workshop day sheet) joins its crew on that day, with how and, optionally,
-- why. Sign-in sheets: a day's sheet can be printed ahead (power cuts), but
-- not uploaded or marked before the day.

-- ── Job codes ────────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS work_order_code_seq;
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS code text;
WITH o AS (SELECT id, row_number() OVER (ORDER BY created_at, id) AS n FROM work_orders)
UPDATE work_orders w SET code = 'WO-' || lpad(o.n::text, 4, '0') FROM o WHERE o.id = w.id AND w.code IS NULL;
SELECT setval('work_order_code_seq', GREATEST((SELECT count(*) FROM work_orders), 1));
ALTER TABLE work_orders ALTER COLUMN code SET DEFAULT ('WO-' || lpad(nextval('work_order_code_seq')::text, 4, '0'));
DO $$ BEGIN
  ALTER TABLE work_orders ADD CONSTRAINT work_orders_code_key UNIQUE (code);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;
GRANT USAGE ON SEQUENCE work_order_code_seq TO authenticated;

-- ── Joining a crew ───────────────────────────────────────────────────────
ALTER TABLE work_order_crew
  ADD COLUMN IF NOT EXISTS joined_via text,
  ADD COLUMN IF NOT EXISTS join_reason text;
ALTER TABLE overtime_lines
  ADD COLUMN IF NOT EXISTS work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS join_reason text;
CREATE INDEX IF NOT EXISTS overtime_lines_work_order_idx ON overtime_lines(work_order_id);

-- Someone working on a job they're not on joins its crew that day. A tier 2
-- worker without a labour allocation on the project is left off rather than
-- stopping the sheet.
CREATE OR REPLACE FUNCTION join_work_order_crew(p_wo uuid, p_staff uuid, p_on date, p_via text, p_reason text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF p_wo IS NULL OR p_staff IS NULL THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM work_order_crew WHERE work_order_id = p_wo AND staff_id = p_staff AND removed_at IS NULL)
     OR EXISTS (SELECT 1 FROM work_orders WHERE id = p_wo AND assigned_lead_staff_id = p_staff) THEN
    IF NULLIF(btrim(p_reason), '') IS NOT NULL THEN
      UPDATE work_order_crew SET join_reason = btrim(p_reason)
       WHERE work_order_id = p_wo AND staff_id = p_staff AND removed_at IS NULL AND joined_via IS NOT NULL AND join_reason IS NULL;
    END IF;
    RETURN;
  END IF;
  BEGIN
    INSERT INTO work_order_crew (work_order_id, staff_id, assigned_by_staff_id, assigned_at, joined_via, join_reason)
    VALUES (p_wo, p_staff, current_staff_id(), (COALESCE(p_on, addis_today()) + time '08:30') AT TIME ZONE 'Africa/Addis_Ababa',
            p_via, NULLIF(btrim(p_reason), ''));
  EXCEPTION WHEN OTHERS THEN NULL;
  END;
END $$;

CREATE OR REPLACE FUNCTION tg_overtime_line_joins_crew()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.work_order_id IS NOT NULL THEN
    PERFORM join_work_order_crew(NEW.work_order_id, NEW.staff_id, NEW.work_date,
      'Overtime ' || COALESCE((SELECT ref FROM overtime_sheets WHERE id = NEW.sheet_id), ''), NEW.join_reason);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_overtime_line_joins_crew ON overtime_lines;
CREATE TRIGGER trg_overtime_line_joins_crew AFTER INSERT OR UPDATE OF work_order_id, staff_id, join_reason ON overtime_lines
  FOR EACH ROW EXECUTE FUNCTION tg_overtime_line_joins_crew();

CREATE OR REPLACE FUNCTION tg_workshop_line_joins_crew()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.work_order_id IS NOT NULL THEN
    PERFORM join_work_order_crew(NEW.work_order_id, NEW.staff_id, (SELECT work_date FROM workshop_day_sheets WHERE id = NEW.sheet_id), 'Workshop day sheet', NULL);
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_workshop_line_joins_crew ON workshop_day_lines;
CREATE TRIGGER trg_workshop_line_joins_crew AFTER INSERT OR UPDATE OF work_order_id, staff_id ON workshop_day_lines
  FOR EACH ROW EXECUTE FUNCTION tg_workshop_line_joins_crew();

-- The overtime view carries the job.
DROP VIEW IF EXISTS v_overtime_lines;
CREATE VIEW v_overtime_lines WITH (security_invoker = true) AS
SELECT l.*, s.ref, s.status AS sheet_status, s.sheet_date, s.filled_by, s.written_by_name,
       ot_user_name(s.filled_by) AS filled_by_name, st.employee_name, st.staff_type,
       btrim(p.project_name) AS project_name, pr.payroll_record, wo.code AS work_order_code, wo.title AS work_order_title
  FROM overtime_lines l
  JOIN overtime_sheets s ON s.id = l.sheet_id
  LEFT JOIN staff st ON st.id = l.staff_id
  LEFT JOIN projects p ON p.id = l.project_id
  LEFT JOIN payroll pr ON pr.id = l.payroll_id
  LEFT JOIN work_orders wo ON wo.id = l.work_order_id;
GRANT SELECT ON v_overtime_lines TO authenticated;

-- ── Sign-in sheets printed ahead ─────────────────────────────────────────
CREATE OR REPLACE FUNCTION tg_sign_in_sheet_not_ahead()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.kind = 'day' AND NEW.week_start > addis_today()
     AND (COALESCE(array_length(NEW.photo_paths, 1), 0) > 0 OR NEW.entered_at IS NOT NULL OR NEW.approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'That day hasn''t come yet: its sheet can be printed now, but uploaded and marked only on the day or after';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_sign_in_sheet_not_ahead ON attendance_sheets;
CREATE TRIGGER trg_sign_in_sheet_not_ahead BEFORE INSERT OR UPDATE ON attendance_sheets
  FOR EACH ROW EXECUTE FUNCTION tg_sign_in_sheet_not_ahead();
