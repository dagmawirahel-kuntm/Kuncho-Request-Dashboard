-- 590: the daily workshop sheet.
--
-- The workshop lead fills one sheet a day for the workshop crew: for each
-- person, what they worked on (a project, a work order on it, or general
-- workshop work), how much of the day, and how it stands (started, going,
-- finished, held up and why). Most of the crew have no login, so one person
-- fills it for everyone, like the PMs' site crew sheets.
--
-- What it feeds:
-- * Salaries onto projects: sync_salary_allocation already spreads each
--   person's paid salary over the projects their days went to (crew sheets,
--   attendance). Submitted workshop lines are added to those days, so a
--   workshop carpenter's month lands on the jobs he built for. Days on
--   general workshop work go to the Workshop bucket, which is then spread
--   with the other workshop costs (part 4).
-- * Work orders: finished closes the work order at 100%, started/going moves
--   it to in progress, held up raises a blocker with the reason.
-- * The staff record: each person's days, from v_staff_workshop_days.

ALTER TABLE labour_day_settings ADD COLUMN IF NOT EXISTS workshop_sheet_staff_ids uuid[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS workshop_day_sheets (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_date      date NOT NULL UNIQUE,
  status         text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted')),
  filled_by      uuid DEFAULT auth.uid(),
  filled_by_name text,
  submitted_at   timestamptz,
  note           text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS workshop_day_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id       uuid NOT NULL REFERENCES workshop_day_sheets(id) ON DELETE CASCADE,
  staff_id       uuid NOT NULL REFERENCES staff(id),
  project_id     uuid REFERENCES projects(id),
  work_order_id  uuid REFERENCES work_orders(id) ON DELETE SET NULL,
  share          numeric(4,2) NOT NULL DEFAULT 1 CHECK (share > 0 AND share <= 1),
  task           text,
  progress       text NOT NULL DEFAULT 'going'
                 CHECK (progress IN ('started', 'going', 'finished', 'held_up', 'no_work', 'absent')),
  held_up_kind   text CHECK (held_up_kind IS NULL OR held_up_kind IN ('materials', 'labour', 'safety', 'client', 'design', 'equipment', 'access', 'other')),
  held_up_reason text,
  sort_order     int NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workshop_day_lines_sheet_idx ON workshop_day_lines (sheet_id);
CREATE INDEX IF NOT EXISTS workshop_day_lines_staff_idx ON workshop_day_lines (staff_id);
CREATE INDEX IF NOT EXISTS workshop_day_lines_project_idx ON workshop_day_lines (project_id);

-- Who may fill it: admin, operations managers, executives, and anyone named
-- in the settings (the workshop lead).
CREATE OR REPLACE FUNCTION can_fill_workshop_sheet()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text, '') IN ('admin', 'operations_manager', 'executive')
      OR EXISTS (SELECT 1 FROM labour_day_settings s WHERE current_staff_id() = ANY (s.workshop_sheet_staff_ids))
$$;
GRANT EXECUTE ON FUNCTION can_fill_workshop_sheet() TO authenticated;

ALTER TABLE workshop_day_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_day_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workshop_day_sheets_read ON workshop_day_sheets;
CREATE POLICY workshop_day_sheets_read ON workshop_day_sheets FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS workshop_day_sheets_write ON workshop_day_sheets;
CREATE POLICY workshop_day_sheets_write ON workshop_day_sheets FOR ALL TO authenticated
  USING (can_fill_workshop_sheet()) WITH CHECK (can_fill_workshop_sheet());
DROP POLICY IF EXISTS workshop_day_lines_read ON workshop_day_lines;
CREATE POLICY workshop_day_lines_read ON workshop_day_lines FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS workshop_day_lines_write ON workshop_day_lines;
CREATE POLICY workshop_day_lines_write ON workshop_day_lines FOR ALL TO authenticated
  USING (can_fill_workshop_sheet()) WITH CHECK (can_fill_workshop_sheet());
GRANT SELECT, INSERT, UPDATE, DELETE ON workshop_day_sheets, workshop_day_lines TO authenticated;

-- A line on a work order takes the work order's project; work with no
-- project is general workshop work; absent / no work carries no project.
CREATE OR REPLACE FUNCTION tg_workshop_line_tidy()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_total numeric;
BEGIN
  NEW.updated_at := now();
  NEW.task := NULLIF(btrim(COALESCE(NEW.task, '')), '');
  NEW.held_up_reason := NULLIF(btrim(COALESCE(NEW.held_up_reason, '')), '');
  IF NEW.progress IN ('absent', 'no_work') THEN
    NEW.project_id := NULL; NEW.work_order_id := NULL;
  ELSE
    IF NEW.work_order_id IS NOT NULL THEN
      NEW.project_id := (SELECT project_id FROM work_orders WHERE id = NEW.work_order_id);
    END IF;
    IF NEW.project_id IS NULL THEN NEW.project_id := workshop_project_id(); END IF;
  END IF;
  IF NEW.progress <> 'held_up' THEN NEW.held_up_kind := NULL; NEW.held_up_reason := NULL;
  ELSIF NEW.held_up_reason IS NULL THEN RAISE EXCEPTION 'Say what is holding the work up';
  END IF;
  SELECT COALESCE(sum(share), 0) INTO v_total FROM workshop_day_lines
   WHERE sheet_id = NEW.sheet_id AND staff_id = NEW.staff_id AND id IS DISTINCT FROM NEW.id;
  IF v_total + NEW.share > 1.001 THEN
    RAISE EXCEPTION 'That is more than a full day for one person (% + %)', v_total, NEW.share;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS workshop_line_tidy ON workshop_day_lines;
CREATE TRIGGER workshop_line_tidy BEFORE INSERT OR UPDATE ON workshop_day_lines
  FOR EACH ROW EXECUTE FUNCTION tg_workshop_line_tidy();

-- A submitted day can't be changed except by admin (it has fed salaries).
CREATE OR REPLACE FUNCTION tg_workshop_sheet_lock()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM workshop_day_sheets WHERE id = COALESCE(NEW.sheet_id, OLD.sheet_id);
  IF v_status = 'submitted' AND COALESCE(get_user_role()::text, '') <> 'admin'
     AND COALESCE(current_setting('kuncho.workshop_submit', true), '') <> 'on' THEN
    RAISE EXCEPTION 'This day''s sheet is submitted. Ask an admin to reopen it.';
  END IF;
  RETURN COALESCE(NEW, OLD);
END $$;

DROP TRIGGER IF EXISTS workshop_sheet_lock ON workshop_day_lines;
CREATE TRIGGER workshop_sheet_lock BEFORE INSERT OR UPDATE OR DELETE ON workshop_day_lines
  FOR EACH ROW EXECUTE FUNCTION tg_workshop_sheet_lock();

-- ── Salaries follow the workshop days ───────────────────────────────────
DO $patch$
DECLARE
  d text := pg_get_functiondef('public.sync_salary_allocation'::regproc);
  anchor text := $a$        UNION ALL
        SELECT sa.staff_id, sa.project_id, 1
$a$;
  addition text := $a$        UNION ALL
        -- 590: days on the daily workshop sheet
        SELECT wl.staff_id, wl.project_id, wl.share
          FROM workshop_day_lines wl JOIN workshop_day_sheets ws ON ws.id = wl.sheet_id
         WHERE ws.status = 'submitted' AND wl.project_id IS NOT NULL
           AND ws.work_date BETWEEN v_from AND v_to
        UNION ALL
        SELECT sa.staff_id, sa.project_id, 1
$a$;
BEGIN
  IF position('590: days on the daily workshop sheet' IN d) > 0 THEN RETURN; END IF;
  IF position(anchor IN d) = 0 THEN RAISE EXCEPTION 'sync_salary_allocation has changed; patch it by hand'; END IF;
  EXECUTE replace(d, anchor, addition);
END $patch$;

-- Submit: lock the day, move its work orders, and re-spread that month's salaries.
CREATE OR REPLACE FUNCTION submit_workshop_sheet(p_sheet uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s workshop_day_sheets;
  l record;
  t record;
  n_done int := 0; n_started int := 0; n_held int := 0;
BEGIN
  IF NOT can_fill_workshop_sheet() THEN RAISE EXCEPTION 'Only the workshop lead, operations or admin fills the workshop sheet'; END IF;
  SELECT * INTO s FROM workshop_day_sheets WHERE id = p_sheet FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sheet not found'; END IF;
  IF NOT EXISTS (SELECT 1 FROM workshop_day_lines WHERE sheet_id = p_sheet) THEN RAISE EXCEPTION 'The sheet is empty'; END IF;

  PERFORM set_config('kuncho.workshop_submit', 'on', true);
  UPDATE workshop_day_sheets SET status = 'submitted', submitted_at = now(), updated_at = now(),
         filled_by = auth.uid(), filled_by_name = (SELECT full_name FROM user_profiles WHERE id = auth.uid())
   WHERE id = p_sheet;

  FOR l IN SELECT * FROM workshop_day_lines WHERE sheet_id = p_sheet AND work_order_id IS NOT NULL LOOP
    IF l.progress = 'finished' THEN
      UPDATE work_orders SET status = 'completed', current_progress_pct = 100
       WHERE id = l.work_order_id AND status <> 'completed';
      n_done := n_done + 1;
    ELSIF l.progress IN ('started', 'going') THEN
      UPDATE work_orders SET status = 'in_progress' WHERE id = l.work_order_id AND status = 'requested';
      n_started := n_started + 1;
    ELSIF l.progress = 'held_up' THEN
      INSERT INTO work_order_blockers (work_order_id, kind, description, stops_work, raised_at, raised_by)
      SELECT l.work_order_id, COALESCE(l.held_up_kind, 'other'), l.held_up_reason, true, now(), auth.uid()
       WHERE NOT EXISTS (SELECT 1 FROM work_order_blockers b WHERE b.work_order_id = l.work_order_id
                           AND b.cleared_at IS NULL AND lower(btrim(b.description)) = lower(l.held_up_reason));
      n_held := n_held + 1;
    END IF;
  END LOOP;
  PERFORM set_config('kuncho.workshop_submit', '', true);

  SELECT * INTO t FROM tax_period_for_date(s.work_date) x(ec_year, ec_month);
  PERFORM sync_salary_allocation(t.ec_year, t.ec_month);
  RETURN jsonb_build_object('finished', n_done, 'moving', n_started, 'held_up', n_held);
END $$;
REVOKE ALL ON FUNCTION submit_workshop_sheet(uuid) FROM public;
GRANT EXECUTE ON FUNCTION submit_workshop_sheet(uuid) TO authenticated;

-- Admin reopens a submitted day.
CREATE OR REPLACE FUNCTION reopen_workshop_sheet(p_sheet uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE d date; t record;
BEGIN
  IF COALESCE(get_user_role()::text, '') <> 'admin' THEN RAISE EXCEPTION 'Only admin reopens a submitted sheet'; END IF;
  UPDATE workshop_day_sheets SET status = 'draft', submitted_at = NULL, updated_at = now() WHERE id = p_sheet RETURNING work_date INTO d;
  IF d IS NOT NULL THEN
    SELECT * INTO t FROM tax_period_for_date(d) x(ec_year, ec_month);
    PERFORM sync_salary_allocation(t.ec_year, t.ec_month);
  END IF;
END $$;
REVOKE ALL ON FUNCTION reopen_workshop_sheet(uuid) FROM public;
GRANT EXECUTE ON FUNCTION reopen_workshop_sheet(uuid) TO authenticated;

-- A quick workshop work order from the sheet, when the job has none yet.
CREATE OR REPLACE FUNCTION create_workshop_work_order(p_project uuid, p_title text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT can_fill_workshop_sheet() THEN RAISE EXCEPTION 'Only the workshop lead, operations or admin can add a work order here'; END IF;
  IF p_project IS NULL OR NULLIF(btrim(COALESCE(p_title, '')), '') IS NULL THEN RAISE EXCEPTION 'Give the project and what the job is'; END IF;
  INSERT INTO work_orders (project_id, work_type, scope_of_work, title, requested_by, status)
  VALUES (p_project, 'workshop', btrim(p_title), btrim(p_title), auth.uid(), 'in_progress')
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION create_workshop_work_order(uuid, text) FROM public;
GRANT EXECUTE ON FUNCTION create_workshop_work_order(uuid, text) TO authenticated;

-- Admin names who fills the sheet.
CREATE OR REPLACE FUNCTION set_workshop_sheet_staff(p_staff uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF COALESCE(get_user_role()::text, '') NOT IN ('admin', 'operations_manager') THEN
    RAISE EXCEPTION 'Only admin or operations names the workshop lead';
  END IF;
  UPDATE labour_day_settings SET workshop_sheet_staff_ids = COALESCE(p_staff, '{}'), updated_at = now(), updated_by = auth.uid() WHERE id IS NOT NULL;
END $$;
REVOKE ALL ON FUNCTION set_workshop_sheet_staff(uuid[]) FROM public;
GRANT EXECUTE ON FUNCTION set_workshop_sheet_staff(uuid[]) TO authenticated;

-- Each person's workshop days, for their staff record.
CREATE OR REPLACE VIEW v_staff_workshop_days WITH (security_invoker = true) AS
SELECT wl.id, wl.staff_id, ws.work_date, ws.status AS sheet_status, wl.share, wl.progress,
       wl.project_id, btrim(p.project_name) AS project_name, p.is_internal,
       wl.work_order_id, COALESCE(wo.title, wo.scope_of_work) AS work_order_title,
       wl.task, wl.held_up_kind, wl.held_up_reason
  FROM workshop_day_lines wl
  JOIN workshop_day_sheets ws ON ws.id = wl.sheet_id
  LEFT JOIN projects p ON p.id = wl.project_id
  LEFT JOIN work_orders wo ON wo.id = wl.work_order_id;
GRANT SELECT ON v_staff_workshop_days TO authenticated;
