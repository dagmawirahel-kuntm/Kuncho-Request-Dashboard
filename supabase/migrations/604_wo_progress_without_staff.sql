-- 604: work order progress from someone with no staff record.
--
-- Every write to wo_progress_updates records the writer as
-- current_staff_id(). An account with no staff record (an admin, an
-- executive, finance) got NULL there, and the NOT NULL on
-- updated_by_staff_id refused the row: "null value in column
-- updated_by_staff_id ... violates not-null constraint" on Update
-- progress, and the same in set_work_order_status, wo_timeline_note and
-- site_report_apply_work_items.
--
-- The staff link is now optional, and every row also keeps the login that
-- wrote it and that person's name, so the timeline can still say who.

ALTER TABLE wo_progress_updates ALTER COLUMN updated_by_staff_id DROP NOT NULL;
ALTER TABLE wo_progress_updates ADD COLUMN IF NOT EXISTS updated_by_user_id uuid DEFAULT auth.uid();
ALTER TABLE wo_progress_updates ADD COLUMN IF NOT EXISTS updated_by_name text;

CREATE OR REPLACE FUNCTION wo_progress_stamp_writer()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  NEW.updated_by_user_id := COALESCE(NEW.updated_by_user_id, auth.uid());
  IF NEW.updated_by_name IS NULL THEN
    NEW.updated_by_name := COALESCE(
      (SELECT s.employee_name FROM staff s WHERE s.id = NEW.updated_by_staff_id),
      (SELECT p.full_name FROM user_profiles p WHERE p.id = NEW.updated_by_user_id));
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_wo_progress_stamp_writer ON wo_progress_updates;
CREATE TRIGGER trg_wo_progress_stamp_writer
  BEFORE INSERT ON wo_progress_updates
  FOR EACH ROW EXECUTE FUNCTION wo_progress_stamp_writer();

-- Name the writers of the rows already there.
UPDATE wo_progress_updates u
   SET updated_by_name = s.employee_name
  FROM staff s
 WHERE s.id = u.updated_by_staff_id AND u.updated_by_name IS NULL;
