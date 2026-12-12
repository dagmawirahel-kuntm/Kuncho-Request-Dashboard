-- 593: the paper sign-in sheet and the paper overtime sheet, into the books.
--
-- Sign-in stays on paper: each day a sheet of names is printed; people sign
-- when they come in and again after lunch, and HR marks who was late on it
-- (no clock times). The signed pages are photographed or scanned onto the
-- day, HR marks each person from them, and approves the day. Each person's
-- record counts days, absences and late mornings / late afternoons, and
-- every day links back to the signed page. An approved day is HR's to change.
--
-- Overtime: PMs and the workshop lead write who stayed, for which project,
-- where, from when to when and doing what. It is typed in (by them or by
-- HR), submitted, and HR approves or rejects each line, and may cut hours.
-- Approved lines are each person's overtime record, and payroll can fill an
-- Overtime run from them (an extra way to fill it; the others stay).

-- ── Sign-in sheets ────────────────────────────────────────────────────────
ALTER TABLE attendance_sheets
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'week',
  ADD COLUMN IF NOT EXISTS approved_at timestamptz,
  ADD COLUMN IF NOT EXISTS approved_by uuid REFERENCES user_profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS approval_note text,
  ADD COLUMN IF NOT EXISTS photo_paths text[] NOT NULL DEFAULT '{}';
UPDATE attendance_sheets SET photo_paths = ARRAY[photo_path] WHERE photo_path IS NOT NULL AND photo_paths = '{}';
DO $$ BEGIN
  ALTER TABLE attendance_sheets ADD CONSTRAINT attendance_sheets_kind_check CHECK (kind IN ('week', 'day'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
COMMENT ON COLUMN attendance_sheets.week_start IS 'Monday of the week for a weekly sheet; the day itself for a daily sign-in sheet (kind = day).';
ALTER TABLE attendance_sheets DROP CONSTRAINT IF EXISTS attendance_sheets_group_name_week_start_key;
DO $$ BEGIN
  ALTER TABLE attendance_sheets ADD CONSTRAINT attendance_sheets_kind_group_date_key UNIQUE (kind, group_name, week_start);
EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $$;

ALTER TABLE staff_attendance ADD COLUMN IF NOT EXISTS sheet_id uuid REFERENCES attendance_sheets(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS staff_attendance_sheet_idx ON staff_attendance(sheet_id);

CREATE OR REPLACE FUNCTION is_hr()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'hr_officer'), false)
$$;

-- A day on an approved sheet is HR's to change.
CREATE OR REPLACE FUNCTION staff_attendance_sheet_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_ref text;
BEGIN
  IF auth.uid() IS NULL OR is_hr() THEN RETURN COALESCE(NEW, OLD); END IF;
  SELECT ref INTO v_ref FROM attendance_sheets
   WHERE id = CASE WHEN TG_OP = 'INSERT' THEN NEW.sheet_id ELSE OLD.sheet_id END AND approved_at IS NOT NULL;
  IF FOUND THEN
    RAISE EXCEPTION 'HR has approved sheet %: only HR can change this day', v_ref USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'UPDATE' AND NEW.sheet_id IS DISTINCT FROM OLD.sheet_id
     AND EXISTS (SELECT 1 FROM attendance_sheets WHERE id = NEW.sheet_id AND approved_at IS NOT NULL) THEN
    RAISE EXCEPTION 'That sheet is already approved by HR' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;
DROP TRIGGER IF EXISTS trg_staff_attendance_sheet_guard ON staff_attendance;
CREATE TRIGGER trg_staff_attendance_sheet_guard BEFORE INSERT OR UPDATE OR DELETE ON staff_attendance
  FOR EACH ROW EXECUTE FUNCTION staff_attendance_sheet_guard();

CREATE OR REPLACE FUNCTION approve_attendance_sheet(p_sheet uuid, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s attendance_sheets;
BEGIN
  IF NOT is_hr() THEN RAISE EXCEPTION 'Only HR approves a sign-in sheet'; END IF;
  SELECT * INTO s FROM attendance_sheets WHERE id = p_sheet FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such sheet'; END IF;
  IF s.entered_at IS NULL THEN RAISE EXCEPTION 'Type the sheet in before approving it'; END IF;
  UPDATE attendance_sheets SET approved_at = now(), approved_by = auth.uid(), approval_note = NULLIF(btrim(p_note), '')
   WHERE id = p_sheet;
END $$;

CREATE OR REPLACE FUNCTION unapprove_attendance_sheet(p_sheet uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT is_hr() THEN RAISE EXCEPTION 'Only HR reopens a sign-in sheet'; END IF;
  UPDATE attendance_sheets SET approved_at = NULL, approved_by = NULL WHERE id = p_sheet;
END $$;
REVOKE ALL ON FUNCTION approve_attendance_sheet(uuid, text), unapprove_attendance_sheet(uuid) FROM public;
GRANT EXECUTE ON FUNCTION approve_attendance_sheet(uuid, text), unapprove_attendance_sheet(uuid) TO authenticated;

-- ── Overtime sheets ───────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS overtime_sheet_seq;

CREATE TABLE IF NOT EXISTS overtime_sheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ref text UNIQUE NOT NULL DEFAULT ('OT-' || lpad(nextval('overtime_sheet_seq')::text, 4, '0')),
  sheet_date date NOT NULL DEFAULT addis_today(),
  filled_by uuid REFERENCES user_profiles(id) ON DELETE SET NULL DEFAULT auth.uid(),
  written_by_name text,          -- who wrote the paper, when someone else types it in
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'decided')),
  photo_paths text[] NOT NULL DEFAULT '{}',   -- the paper, photographed or scanned
  note text,
  submitted_at timestamptz,
  decided_at timestamptz,
  decided_by uuid REFERENCES user_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS overtime_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id uuid NOT NULL REFERENCES overtime_sheets(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  staff_id uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  place text,
  start_time time,
  end_time time,
  hours numeric(5,2) NOT NULL CHECK (hours > 0 AND hours <= 16),
  night_hours numeric(5,2) NOT NULL DEFAULT 0 CHECK (night_hours >= 0),
  task text,
  decision text NOT NULL DEFAULT 'pending' CHECK (decision IN ('pending', 'approved', 'rejected')),
  approved_hours numeric(5,2) CHECK (approved_hours IS NULL OR (approved_hours >= 0 AND approved_hours <= hours)),
  decision_note text,
  payroll_id uuid REFERENCES payroll(id) ON DELETE SET NULL,
  sort_order integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS overtime_lines_sheet_idx ON overtime_lines(sheet_id);
CREATE INDEX IF NOT EXISTS overtime_lines_staff_date_idx ON overtime_lines(staff_id, work_date);

-- Who writes overtime sheets: PMs, the workshop lead, operations, HR, admin.
CREATE OR REPLACE FUNCTION can_file_overtime()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'hr_officer', 'executive', 'operations_manager', 'project_manager'), false)
      OR is_ops_manager()
      OR EXISTS (SELECT 1 FROM labour_day_settings WHERE current_staff_id() = ANY (workshop_sheet_staff_ids))
$$;
CREATE OR REPLACE FUNCTION can_see_all_overtime()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'hr_officer', 'executive', 'operations_manager', 'finance'), false) OR is_ops_manager()
$$;

-- Hours from the times written (a shift past midnight runs into the next
-- day); the part between 22:00 and 06:00 is night work.
CREATE OR REPLACE FUNCTION tg_overtime_line_tidy()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s_min int; e_min int; n numeric := 0; m int; clash record; v_status text;
BEGIN
  SELECT status INTO v_status FROM overtime_sheets WHERE id = NEW.sheet_id;
  IF TG_OP = 'UPDATE' AND current_setting('overtime.deciding', true) = 'on' THEN RETURN NEW; END IF;
  IF v_status <> 'draft' AND NOT is_hr() THEN
    RAISE EXCEPTION 'This overtime sheet is with HR: ask HR to reopen it to change it';
  END IF;
  IF current_setting('overtime.deciding', true) IS DISTINCT FROM 'on' THEN
    IF TG_OP = 'INSERT' THEN
      NEW.decision := 'pending'; NEW.approved_hours := NULL; NEW.decision_note := NULL; NEW.payroll_id := NULL;
    ELSE
      NEW.decision := OLD.decision; NEW.approved_hours := OLD.approved_hours;
      NEW.decision_note := OLD.decision_note; NEW.payroll_id := OLD.payroll_id;
    END IF;
  END IF;
  IF NEW.work_date > addis_today() THEN RAISE EXCEPTION 'Overtime can''t be written ahead of the day'; END IF;

  IF NEW.start_time IS NOT NULL AND NEW.end_time IS NOT NULL THEN
    s_min := extract(hour FROM NEW.start_time)::int * 60 + extract(minute FROM NEW.start_time)::int;
    e_min := extract(hour FROM NEW.end_time)::int * 60 + extract(minute FROM NEW.end_time)::int;
    IF e_min <= s_min THEN e_min := e_min + 1440; END IF;
    NEW.hours := round((e_min - s_min) / 60.0, 2);
    -- minutes inside 22:00–06:00 (and the same window a day later)
    FOR m IN SELECT generate_series(s_min, e_min - 1, 15) LOOP
      IF (m % 1440) >= 1320 OR (m % 1440) < 360 THEN n := n + 0.25; END IF;
    END LOOP;
    NEW.night_hours := LEAST(n, NEW.hours);
  END IF;
  NEW.night_hours := LEAST(COALESCE(NEW.night_hours, 0), NEW.hours);
  NEW.place := NULLIF(btrim(NEW.place), '');
  NEW.task := NULLIF(btrim(NEW.task), '');

  -- One person can't be on two overtimes at the same time.
  IF NEW.start_time IS NOT NULL AND NEW.end_time IS NOT NULL THEN
    SELECT os.ref, l.start_time, l.end_time INTO clash
      FROM overtime_lines l JOIN overtime_sheets os ON os.id = l.sheet_id
     WHERE l.staff_id = NEW.staff_id AND l.work_date = NEW.work_date AND l.id <> NEW.id
       AND l.decision <> 'rejected' AND l.start_time IS NOT NULL AND l.end_time IS NOT NULL
       AND tsrange(NEW.work_date + NEW.start_time, NEW.work_date + NEW.start_time + make_interval(mins => (NEW.hours * 60)::int))
           && tsrange(l.work_date + l.start_time,
                      l.work_date + l.start_time + make_interval(mins => (l.hours * 60)::int))
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION '% already has overtime % – % that day (sheet %)',
        (SELECT employee_name FROM staff WHERE id = NEW.staff_id), to_char(clash.start_time, 'HH24:MI'), to_char(clash.end_time, 'HH24:MI'), clash.ref;
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_overtime_line_tidy ON overtime_lines;
CREATE TRIGGER trg_overtime_line_tidy BEFORE INSERT OR UPDATE ON overtime_lines
  FOR EACH ROW EXECUTE FUNCTION tg_overtime_line_tidy();

CREATE OR REPLACE FUNCTION tg_overtime_line_delete_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF OLD.payroll_id IS NOT NULL THEN RAISE EXCEPTION 'This overtime is already in a payroll run'; END IF;
  IF (SELECT status FROM overtime_sheets WHERE id = OLD.sheet_id) <> 'draft' AND NOT is_hr() THEN
    RAISE EXCEPTION 'This overtime sheet is with HR: ask HR to reopen it to change it';
  END IF;
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_overtime_line_delete_guard ON overtime_lines;
CREATE TRIGGER trg_overtime_line_delete_guard BEFORE DELETE ON overtime_lines
  FOR EACH ROW EXECUTE FUNCTION tg_overtime_line_delete_guard();

-- Status, dates and deciders move only through the functions below.
CREATE OR REPLACE FUNCTION tg_overtime_sheet_guard()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF current_setting('overtime.deciding', true) = 'on' THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'draft'; NEW.submitted_at := NULL; NEW.decided_at := NULL; NEW.decided_by := NULL;
    NEW.filled_by := COALESCE(auth.uid(), NEW.filled_by);
  ELSE
    NEW.status := OLD.status; NEW.submitted_at := OLD.submitted_at;
    NEW.decided_at := OLD.decided_at; NEW.decided_by := OLD.decided_by; NEW.filled_by := OLD.filled_by; NEW.ref := OLD.ref;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_overtime_sheet_guard ON overtime_sheets;
CREATE TRIGGER trg_overtime_sheet_guard BEFORE INSERT OR UPDATE ON overtime_sheets
  FOR EACH ROW EXECUTE FUNCTION tg_overtime_sheet_guard();

-- Row checks that look at the other table, outside RLS (no policy loops).
CREATE OR REPLACE FUNCTION ot_sheet_names_me(p_sheet uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM overtime_lines l WHERE l.sheet_id = p_sheet AND l.staff_id = current_staff_id())
$$;
CREATE OR REPLACE FUNCTION ot_sheet_editable_by_me(p_sheet uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT is_hr() OR EXISTS (SELECT 1 FROM overtime_sheets s WHERE s.id = p_sheet AND s.filled_by = auth.uid() AND s.status = 'draft')
$$;
CREATE OR REPLACE FUNCTION ot_sheet_filled_by_me(p_sheet uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM overtime_sheets s WHERE s.id = p_sheet AND s.filled_by = auth.uid())
$$;
CREATE OR REPLACE FUNCTION ot_sheet_paid(p_sheet uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM overtime_lines l WHERE l.sheet_id = p_sheet AND l.payroll_id IS NOT NULL)
$$;

ALTER TABLE overtime_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE overtime_lines ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS overtime_sheets_read ON overtime_sheets;
CREATE POLICY overtime_sheets_read ON overtime_sheets FOR SELECT TO authenticated
  USING (filled_by = auth.uid() OR can_see_all_overtime()
         OR ot_sheet_names_me(id));
DROP POLICY IF EXISTS overtime_sheets_insert ON overtime_sheets;
CREATE POLICY overtime_sheets_insert ON overtime_sheets FOR INSERT TO authenticated
  WITH CHECK (can_file_overtime());
DROP POLICY IF EXISTS overtime_sheets_update ON overtime_sheets;
CREATE POLICY overtime_sheets_update ON overtime_sheets FOR UPDATE TO authenticated
  USING ((filled_by = auth.uid() AND status = 'draft') OR is_hr())
  WITH CHECK ((filled_by = auth.uid() AND status = 'draft') OR is_hr());
DROP POLICY IF EXISTS overtime_sheets_delete ON overtime_sheets;
CREATE POLICY overtime_sheets_delete ON overtime_sheets FOR DELETE TO authenticated
  USING (((filled_by = auth.uid() AND status = 'draft') OR is_hr())
         AND NOT ot_sheet_paid(id));

DROP POLICY IF EXISTS overtime_lines_read ON overtime_lines;
CREATE POLICY overtime_lines_read ON overtime_lines FOR SELECT TO authenticated
  USING (staff_id = current_staff_id() OR can_see_all_overtime()
         OR ot_sheet_filled_by_me(sheet_id));
DROP POLICY IF EXISTS overtime_lines_write ON overtime_lines;
CREATE POLICY overtime_lines_write ON overtime_lines FOR ALL TO authenticated
  USING (ot_sheet_editable_by_me(sheet_id))
  WITH CHECK (ot_sheet_editable_by_me(sheet_id));

GRANT SELECT, INSERT, UPDATE, DELETE ON overtime_sheets, overtime_lines TO authenticated;
GRANT USAGE ON SEQUENCE overtime_sheet_seq TO authenticated;

CREATE OR REPLACE FUNCTION submit_overtime_sheet(p_sheet uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE s overtime_sheets;
BEGIN
  SELECT * INTO s FROM overtime_sheets WHERE id = p_sheet FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such sheet'; END IF;
  IF s.filled_by IS DISTINCT FROM auth.uid() AND NOT is_hr() THEN RAISE EXCEPTION 'Only whoever filled it, or HR, submits this sheet'; END IF;
  IF s.status <> 'draft' THEN RAISE EXCEPTION 'Already submitted'; END IF;
  IF NOT EXISTS (SELECT 1 FROM overtime_lines WHERE sheet_id = p_sheet) THEN RAISE EXCEPTION 'The sheet has nobody on it'; END IF;
  IF EXISTS (SELECT 1 FROM overtime_lines WHERE sheet_id = p_sheet AND project_id IS NULL AND place IS NULL) THEN
    RAISE EXCEPTION 'Each line needs a project or a place';
  END IF;
  PERFORM set_config('overtime.deciding', 'on', true);
  UPDATE overtime_sheets SET status = 'submitted', submitted_at = now() WHERE id = p_sheet;
  PERFORM set_config('overtime.deciding', 'off', true);
END $$;

-- HR's decision on each line: [{id, decision, approved_hours, note}]
CREATE OR REPLACE FUNCTION decide_overtime_lines(p_sheet uuid, p_lines jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE x jsonb; v_left int; v_ok int; v_no int;
BEGIN
  IF NOT is_hr() THEN RAISE EXCEPTION 'Only HR approves overtime'; END IF;
  IF (SELECT status FROM overtime_sheets WHERE id = p_sheet) = 'draft' THEN RAISE EXCEPTION 'The sheet hasn''t been submitted yet'; END IF;
  PERFORM set_config('overtime.deciding', 'on', true);
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) LOOP
    IF x->>'decision' NOT IN ('approved', 'rejected', 'pending') THEN RAISE EXCEPTION 'Unknown decision %', x->>'decision'; END IF;
    UPDATE overtime_lines SET
      decision = x->>'decision',
      approved_hours = CASE WHEN x->>'decision' = 'approved' THEN LEAST(COALESCE(NULLIF(x->>'approved_hours', '')::numeric, hours), hours) END,
      decision_note = NULLIF(btrim(x->>'note'), '')
     WHERE id = (x->>'id')::uuid AND sheet_id = p_sheet AND payroll_id IS NULL;
  END LOOP;
  SELECT count(*) FILTER (WHERE decision = 'pending'), count(*) FILTER (WHERE decision = 'approved'), count(*) FILTER (WHERE decision = 'rejected')
    INTO v_left, v_ok, v_no FROM overtime_lines WHERE sheet_id = p_sheet;
  UPDATE overtime_sheets SET status = CASE WHEN v_left = 0 THEN 'decided' ELSE 'submitted' END,
         decided_at = CASE WHEN v_left = 0 THEN now() END, decided_by = CASE WHEN v_left = 0 THEN auth.uid() END
   WHERE id = p_sheet;
  PERFORM set_config('overtime.deciding', 'off', true);
  RETURN jsonb_build_object('approved', v_ok, 'rejected', v_no, 'pending', v_left);
END $$;

-- Back to whoever filled it (HR): decisions are cleared unless already paid.
CREATE OR REPLACE FUNCTION reopen_overtime_sheet(p_sheet uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT is_hr() THEN RAISE EXCEPTION 'Only HR reopens an overtime sheet'; END IF;
  IF EXISTS (SELECT 1 FROM overtime_lines WHERE sheet_id = p_sheet AND payroll_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Some of this overtime is already in a payroll run';
  END IF;
  PERFORM set_config('overtime.deciding', 'on', true);
  UPDATE overtime_lines SET decision = 'pending', approved_hours = NULL WHERE sheet_id = p_sheet;
  UPDATE overtime_sheets SET status = 'draft', submitted_at = NULL, decided_at = NULL, decided_by = NULL WHERE id = p_sheet;
  PERFORM set_config('overtime.deciding', 'off', true);
END $$;

-- An Overtime run took these lines in.
CREATE OR REPLACE FUNCTION mark_overtime_in_payroll(p_lines uuid[], p_payroll uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE n int;
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'hr_officer', 'finance'), false) THEN
    RAISE EXCEPTION 'Only payroll marks overtime as paid';
  END IF;
  PERFORM set_config('overtime.deciding', 'on', true);
  UPDATE overtime_lines SET payroll_id = p_payroll
   WHERE id = ANY (p_lines) AND decision = 'approved' AND (payroll_id IS NULL OR payroll_id = p_payroll);
  GET DIAGNOSTICS n = ROW_COUNT;
  PERFORM set_config('overtime.deciding', 'off', true);
  RETURN n;
END $$;

REVOKE ALL ON FUNCTION submit_overtime_sheet(uuid), decide_overtime_lines(uuid, jsonb), reopen_overtime_sheet(uuid),
  mark_overtime_in_payroll(uuid[], uuid) FROM public;
GRANT EXECUTE ON FUNCTION submit_overtime_sheet(uuid), decide_overtime_lines(uuid, jsonb), reopen_overtime_sheet(uuid),
  mark_overtime_in_payroll(uuid[], uuid), can_file_overtime(), can_see_all_overtime(), is_hr() TO authenticated;

-- Every overtime line with its names, for the pages and each person's record.
CREATE OR REPLACE VIEW v_overtime_lines WITH (security_invoker = true) AS
SELECT l.*, s.ref, s.status AS sheet_status, s.sheet_date, s.filled_by, s.written_by_name,
       up.full_name AS filled_by_name, st.employee_name, st.staff_type,
       btrim(p.project_name) AS project_name, pr.payroll_record
  FROM overtime_lines l
  JOIN overtime_sheets s ON s.id = l.sheet_id
  LEFT JOIN user_profiles up ON up.id = s.filled_by
  LEFT JOIN staff st ON st.id = l.staff_id
  LEFT JOIN projects p ON p.id = l.project_id
  LEFT JOIN payroll pr ON pr.id = l.payroll_id;
GRANT SELECT ON v_overtime_lines TO authenticated;

-- Each person's month from the sign-in sheets: days, absences, and how many
-- times late in the morning and after lunch (Ethiopian months).
CREATE OR REPLACE VIEW v_staff_attendance_month WITH (security_invoker = true) AS
SELECT a.staff_id, t.ec_year, t.ec_month,
       count(*) FILTER (WHERE a.status IN ('present', 'late', 'field'))                 AS days_in,
       count(*) FILTER (WHERE a.status = 'half_day')                                    AS half_days,
       count(*) FILTER (WHERE a.status = 'absent')                                      AS absent_days,
       count(*) FILTER (WHERE a.status = 'excused')                                     AS excused_days,
       count(*) FILTER (WHERE a.status = 'late')                                        AS late_mornings,
       count(*) FILTER (WHERE a.pm_status = 'late')                                     AS late_afternoons,
       count(*) FILTER (WHERE a.pm_status = 'absent' AND a.status <> 'absent')          AS left_at_lunch,
       count(*) FILTER (WHERE a.sheet_id IS NOT NULL)                                   AS from_sheets,
       count(*) FILTER (WHERE s.approved_at IS NOT NULL)                                AS approved_days
  FROM staff_attendance a
  CROSS JOIN LATERAL tax_period_for_date(a.work_date) t(ec_year, ec_month)
  LEFT JOIN attendance_sheets s ON s.id = a.sheet_id
 GROUP BY 1, 2, 3;
GRANT SELECT ON v_staff_attendance_month TO authenticated;
