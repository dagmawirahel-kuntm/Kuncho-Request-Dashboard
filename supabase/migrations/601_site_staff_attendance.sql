-- Site attendance for our own (salaried) staff.
--
-- PMs already record casual workers on their sites every day. This lets the
-- project's PM (or operations, HR, admin) tick which of our own staff were on
-- the site that day, morning and/or after lunch. Each person's day is written
-- to staff_attendance as "out on work" (field) at place 'site' with the
-- project, so:
--   * the sign-in sheet shows them as on site instead of "not signed";
--   * the existing salary trigger puts that day of their salary on the project.
-- What the record said before is kept in site_info, so taking someone off
-- again puts it back (or removes the day if the site entry created it).

ALTER TABLE public.staff_attendance ADD COLUMN IF NOT EXISTS site_info jsonb;
COMMENT ON COLUMN public.staff_attendance.site_info IS
  'Set by record_site_staff: who recorded the site day, morning/afternoon, and what the row said before (prev_*).';

-- Who was recorded on any site on a day (to show on the page, with clashes).
CREATE OR REPLACE FUNCTION public.site_staff_day(p_project uuid, p_date date)
RETURNS TABLE (staff_id uuid, project_id uuid, project_name text, am boolean, pm boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT sa.staff_id, sa.project_id, p.project_name,
         coalesce((sa.site_info->>'am')::boolean, sa.status = 'field'),
         coalesce((sa.site_info->>'pm')::boolean, sa.pm_status = 'field')
    FROM staff_attendance sa JOIN projects p ON p.id = sa.project_id
   WHERE (manages_project(p_project) OR att_can_manage())
     AND sa.work_date = p_date AND sa.place = 'site' AND sa.project_id IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.site_staff_day(uuid, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.site_staff_day(uuid, date) TO authenticated;

-- Save who was on this project's site on this day. p_people:
-- [{"staff_id": "...", "am": true, "pm": true}, ...]. Anyone recorded on this
-- project that day but not in the list is taken off again.
CREATE OR REPLACE FUNCTION public.record_site_staff(p_project uuid, p_date date, p_people jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_name text; v_by text; v_reason text;
  v_saved int := 0; v_removed int := 0; v_skipped jsonb := '[]'::jsonb;
  e jsonb; v_staff uuid; v_am boolean; v_pm boolean; r staff_attendance%ROWTYPE; v_found boolean;
  v_prev jsonb; v_status text; v_pmst text;
BEGIN
  IF NOT (manages_project(p_project) OR att_can_manage()) THEN
    RAISE EXCEPTION 'Only the project''s PM, operations or HR can record who was on this site';
  END IF;
  IF p_date > addis_today() THEN RAISE EXCEPTION 'That day hasn''t come yet'; END IF;
  IF p_date < addis_today() - 7 AND NOT att_can_manage() THEN
    RAISE EXCEPTION 'More than a week ago: ask HR to record it';
  END IF;
  SELECT project_name INTO v_name FROM projects WHERE id = p_project;
  IF v_name IS NULL THEN RAISE EXCEPTION 'No such project'; END IF;
  SELECT coalesce(full_name, 'PM') INTO v_by FROM user_profiles WHERE id = auth.uid();
  v_reason := 'On site: ' || v_name || ' (recorded by ' || coalesce(v_by, 'PM') || ')';

  -- Taken off: on this project that day, not in the new list.
  FOR r IN SELECT * FROM staff_attendance sa
            WHERE sa.work_date = p_date AND sa.place = 'site' AND sa.project_id = p_project
              AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(coalesce(p_people, '[]'::jsonb)) x
                               WHERE (x->>'staff_id')::uuid = sa.staff_id AND (coalesce((x->>'am')::boolean, false) OR coalesce((x->>'pm')::boolean, false)))
  LOOP
    BEGIN
      v_prev := r.site_info;
      IF v_prev IS NULL OR v_prev->>'prev_status' IS NULL THEN
        DELETE FROM staff_attendance WHERE id = r.id;
      ELSE
        UPDATE staff_attendance SET status = v_prev->>'prev_status', pm_status = v_prev->>'prev_pm',
               place = v_prev->>'prev_place', project_id = (v_prev->>'prev_project')::uuid,
               site_info = NULL, change_reason = 'Taken off site ' || v_name
         WHERE id = r.id;
      END IF;
      v_removed := v_removed + 1;
    EXCEPTION WHEN others THEN
      v_skipped := v_skipped || jsonb_build_object('staff_id', r.staff_id, 'why', SQLERRM);
    END;
  END LOOP;

  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_people, '[]'::jsonb)) LOOP
    v_staff := (e->>'staff_id')::uuid;
    v_am := coalesce((e->>'am')::boolean, false); v_pm := coalesce((e->>'pm')::boolean, false);
    CONTINUE WHEN v_staff IS NULL OR NOT (v_am OR v_pm);
    BEGIN
      SELECT * INTO r FROM staff_attendance WHERE staff_id = v_staff AND work_date = p_date FOR UPDATE;
      v_found := FOUND;
      IF v_found AND r.place = 'site' AND r.project_id IS NOT NULL AND r.project_id <> p_project THEN
        v_skipped := v_skipped || jsonb_build_object('staff_id', v_staff, 'why',
          'already on site at ' || (SELECT project_name FROM projects WHERE id = r.project_id) || ' that day');
        CONTINUE;
      END IF;
      IF NOT v_found THEN
        INSERT INTO staff_attendance (staff_id, work_date, status, pm_status, place, project_id, source, note, site_info, change_reason)
        VALUES (v_staff, p_date, 'field', CASE WHEN v_pm THEN 'field' END, 'site', p_project, 'register',
                CASE WHEN v_am THEN v_reason ELSE v_reason || ': after lunch only, morning not recorded' END,
                jsonb_build_object('project', p_project, 'am', v_am, 'pm', v_pm, 'by', v_by),
                v_reason);
      ELSE
        -- Keep what it said before the site entry, once.
        v_prev := CASE WHEN r.site_info IS NOT NULL THEN r.site_info
                       ELSE jsonb_build_object('prev_status', r.status, 'prev_pm', r.pm_status, 'prev_place', r.place, 'prev_project', r.project_id) END;
        v_status := CASE WHEN v_am THEN 'field' WHEN r.site_info IS NOT NULL THEN coalesce(v_prev->>'prev_status', r.status) ELSE r.status END;
        v_pmst := CASE WHEN v_pm THEN 'field' WHEN r.site_info IS NOT NULL THEN v_prev->>'prev_pm' ELSE r.pm_status END;
        UPDATE staff_attendance
           SET status = v_status, pm_status = v_pmst, place = 'site', project_id = p_project,
               site_info = v_prev || jsonb_build_object('project', p_project, 'am', v_am, 'pm', v_pm, 'by', v_by),
               change_reason = v_reason
         WHERE id = r.id;
      END IF;
      v_saved := v_saved + 1;
    EXCEPTION WHEN others THEN
      v_skipped := v_skipped || jsonb_build_object('staff_id', v_staff, 'why', SQLERRM);
    END;
  END LOOP;
  RETURN jsonb_build_object('saved', v_saved, 'removed', v_removed, 'skipped', v_skipped);
END $$;
REVOKE ALL ON FUNCTION public.record_site_staff(uuid, date, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_site_staff(uuid, date, jsonb) TO authenticated;
