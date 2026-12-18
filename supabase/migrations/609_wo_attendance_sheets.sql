-- 609: attendance for our staff on site goes through the site job order.
--
-- The site week sheet (608) stays, as an option, for Tier 2 (casual)
-- workers. Our own staff are on a site only through a site job order (JO):
-- they are on the crew of one of the project's site JOs. For each site JO
-- with our staff on its crew, as there is an overtime sheet, there is now an
-- attendance sheet: printed from the JO, ticked on site morning and
-- afternoon for the week, and signed by the PM, who enters it on the JO with
-- a photo of the signed sheet. Each day goes to the site attendance (as
-- record_site_staff does), merged with the project's other JOs that day.
--
--   wo_attendance_sheets        one per JO and week: the days, the photo, who signed
--   sign_wo_attendance_sheet    the PM signs the week; it goes to site attendance
--   record_site_staff           now needs the person on a site JO crew there
--   site_week_sheet_names       Tier 2 workers only
--   wo_attendance_status        every site JO with our staff, for the week
--   nudges                      Monday print the JO sheets, Saturday not signed;
--                               the site week sheet's own nudges stop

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
    -- 609: our staff are on a site through a site job order: they must be on
    -- the crew of one of this project's site job orders. HR and operations
    -- can still put right a day as it was.
    IF NOT att_can_manage() AND NOT EXISTS (
         SELECT 1 FROM work_order_crew c JOIN work_orders w ON w.id = c.work_order_id
          WHERE c.staff_id = v_staff AND w.project_id = p_project AND w.work_type = 'site' AND w.status <> 'cancelled'
            AND (c.removed_at IS NULL OR c.removed_at::date >= p_date)) THEN
      v_skipped := v_skipped || jsonb_build_object('staff_id', v_staff, 'why',
        'not on a site job order here: put them on the crew of one of this site''s job orders first');
      CONTINUE;
    END IF;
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

CREATE TABLE IF NOT EXISTS wo_attendance_sheets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id   uuid NOT NULL REFERENCES work_orders(id) ON DELETE CASCADE,
  week_of         date NOT NULL CHECK (extract(isodow FROM week_of) = 1),
  days            jsonb NOT NULL DEFAULT '[]'::jsonb,   -- [{staff_id, date, am, pm}]
  photo_path      text NOT NULL,
  signed_at       timestamptz NOT NULL DEFAULT now(),
  signed_by       uuid DEFAULT auth.uid(),
  signed_by_name  text,
  skipped         jsonb NOT NULL DEFAULT '[]'::jsonb,   -- days the site attendance didn't take, and why
  UNIQUE (work_order_id, week_of)
);
ALTER TABLE wo_attendance_sheets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS wo_attendance_sheets_read ON wo_attendance_sheets;
CREATE POLICY wo_attendance_sheets_read ON wo_attendance_sheets FOR SELECT TO authenticated USING (true);

-- Who signs a JO's attendance sheet: the project's PM, or operations and admin for them.
CREATE OR REPLACE FUNCTION can_sign_wo_attendance(p_project uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(manages_project(p_project), false)
      OR COALESCE(get_user_role()::text IN ('admin', 'operations_manager'), false) OR COALESCE(is_ops_manager(), false)
$$;

-- The PM signs a JO's week: p_days [{staff_id, date, am, pm}] for our staff
-- on its crew. Each day of the week up to today goes to the site attendance:
-- the project's people that day from its other JOs stay, this JO's crew
-- takes what the sheet says.
CREATE OR REPLACE FUNCTION sign_wo_attendance_sheet(p_wo uuid, p_week date, p_days jsonb, p_photo text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  w work_orders%ROWTYPE; v_week date := p_week - (extract(isodow FROM p_week)::int - 1);
  v_crew uuid[]; d date; v_people jsonb; v_res jsonb; v_skipped jsonb := '[]'::jsonb; v_days int := 0; v_name text;
BEGIN
  SELECT * INTO w FROM work_orders WHERE id = p_wo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Job order not found'; END IF;
  IF w.work_type <> 'site' THEN RAISE EXCEPTION 'The attendance sheet is for site job orders'; END IF;
  IF w.status = 'cancelled' THEN RAISE EXCEPTION 'This job order is cancelled'; END IF;
  IF NOT can_sign_wo_attendance(w.project_id) THEN RAISE EXCEPTION 'Only the project''s PM (or operations) signs the attendance sheet'; END IF;
  IF p_photo IS NULL OR p_photo !~ ('^site-week-sheets/' || w.project_id::text || '/') THEN
    RAISE EXCEPTION 'Add the photo of the signed sheet';
  END IF;
  -- Our staff on its crew in that week (not casual workers: they are paid from day sheets).
  SELECT array_agg(DISTINCT c.staff_id) INTO v_crew
    FROM work_order_crew c JOIN staff s ON s.id = c.staff_id
   WHERE c.work_order_id = p_wo AND COALESCE(s.employment_type, '') <> 'tier_2_casual'
     AND (c.removed_at IS NULL OR c.removed_at::date >= v_week);
  IF v_crew IS NULL THEN RAISE EXCEPTION 'None of our staff is on this job order''s crew: add them first'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_days, '[]'::jsonb)) x
              WHERE NOT ((x->>'staff_id')::uuid = ANY (v_crew))
                 OR (x->>'date')::date NOT BETWEEN v_week AND v_week + 5) THEN
    RAISE EXCEPTION 'The sheet has someone not on the crew, or a day outside Monday to Saturday of that week';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_days, '[]'::jsonb)) x WHERE (x->>'date')::date > addis_today()) THEN
    RAISE EXCEPTION 'A day on the sheet hasn''t come yet';
  END IF;
  FOR d IN SELECT generate_series(v_week, LEAST(v_week + 5, addis_today()), interval '1 day')::date LOOP
    SELECT COALESCE(jsonb_agg(p), '[]'::jsonb) INTO v_people FROM (
      SELECT jsonb_build_object('staff_id', sa.staff_id,
               'am', COALESCE((sa.site_info->>'am')::boolean, sa.status = 'field'),
               'pm', COALESCE((sa.site_info->>'pm')::boolean, sa.pm_status = 'field')) AS p
        FROM staff_attendance sa
       WHERE sa.work_date = d AND sa.place = 'site' AND sa.project_id = w.project_id AND NOT (sa.staff_id = ANY (v_crew))
      UNION ALL
      SELECT jsonb_build_object('staff_id', x->>'staff_id', 'am', COALESCE((x->>'am')::boolean, false), 'pm', COALESCE((x->>'pm')::boolean, false))
        FROM jsonb_array_elements(COALESCE(p_days, '[]'::jsonb)) x WHERE (x->>'date')::date = d
    ) q;
    v_res := record_site_staff(w.project_id, d, v_people);
    v_days := v_days + 1;
    v_skipped := v_skipped || COALESCE((SELECT jsonb_agg(s || jsonb_build_object('date', d)) FROM jsonb_array_elements(v_res->'skipped') s), '[]'::jsonb);
  END LOOP;
  SELECT full_name INTO v_name FROM user_profiles WHERE id = auth.uid();
  INSERT INTO wo_attendance_sheets (work_order_id, week_of, days, photo_path, signed_by_name, skipped)
  VALUES (p_wo, v_week, COALESCE(p_days, '[]'::jsonb), p_photo, v_name, v_skipped)
  ON CONFLICT (work_order_id, week_of) DO UPDATE
    SET days = EXCLUDED.days, photo_path = EXCLUDED.photo_path, signed_at = now(), signed_by = auth.uid(),
        signed_by_name = EXCLUDED.signed_by_name, skipped = EXCLUDED.skipped;
  RETURN jsonb_build_object('days', v_days, 'skipped', v_skipped);
END $$;

-- Every open site JO with our staff on its crew, and its sheet for the week.
CREATE OR REPLACE FUNCTION wo_attendance_status(p_week date)
RETURNS TABLE (work_order_id uuid, code text, title text, project_id uuid, project_name text, pm_name text,
               staff_on_crew int, signed_at timestamptz, signed_by_name text, photo_path text, skipped int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_week date := p_week - (extract(isodow FROM p_week)::int - 1);
BEGIN
  RETURN QUERY
  SELECT w.id, w.code, COALESCE(NULLIF(btrim(w.title), ''), left(w.scope_of_work, 80)), p.id, btrim(p.project_name), pm.employee_name,
         c.n, a.signed_at, a.signed_by_name, a.photo_path, jsonb_array_length(COALESCE(a.skipped, '[]'::jsonb))
    FROM work_orders w
    JOIN projects p ON p.id = w.project_id
    LEFT JOIN staff pm ON pm.id = p.project_manager_id
    JOIN LATERAL (SELECT count(DISTINCT cr.staff_id)::int AS n FROM work_order_crew cr JOIN staff s ON s.id = cr.staff_id
                   WHERE cr.work_order_id = w.id AND COALESCE(s.employment_type, '') <> 'tier_2_casual'
                     AND (cr.removed_at IS NULL OR cr.removed_at::date >= v_week)) c ON c.n > 0
    LEFT JOIN wo_attendance_sheets a ON a.work_order_id = w.id AND a.week_of = v_week
   WHERE w.work_type = 'site' AND (w.status IN ('requested', 'in_progress') OR a.id IS NOT NULL)
     AND (manages_project(p.id) OR att_can_manage() OR COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance'), false))
   ORDER BY (a.signed_at IS NULL) DESC, btrim(p.project_name), w.code;
END $$;

-- The site week sheet is now for Tier 2 workers only, as an option.
CREATE OR REPLACE FUNCTION site_week_sheet_names(p_project uuid, p_week date)
RETURNS TABLE (kind text, staff_id uuid, name text, trade text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_keep_site_sheet(p_project) THEN RAISE EXCEPTION 'Only the site''s PM, HR or operations print its sheet'; END IF;
  RETURN QUERY
  SELECT DISTINCT 'casual'::text, s.id, s.employee_name, s.trade_tag
    FROM labour_day_workers lw JOIN labour_days d ON d.id = lw.day_id JOIN staff s ON s.id = lw.staff_id
   WHERE d.project_id = p_project AND d.work_date >= p_week - 28 AND d.work_date < p_week + 7
     AND COALESCE(s.employment_type, 'tier_2_casual') = 'tier_2_casual'
   ORDER BY 3;
END $$;

REVOKE ALL ON FUNCTION sign_wo_attendance_sheet(uuid, date, jsonb, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION wo_attendance_status(date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION sign_wo_attendance_sheet(uuid, date, jsonb, text) TO authenticated;
GRANT EXECUTE ON FUNCTION wo_attendance_status(date) TO authenticated;

-- ── Nudges: the JO attendance sheets take over from the site week sheet's ──
INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order)
VALUES ('wo_attendance.print', 'Projects', 'Print the job order attendance sheets',
        'Monday: print the attendance sheet of each site job order with our staff on its crew', 'normal', 44),
       ('wo_attendance.sign', 'Projects', 'Attendance sheets to sign',
        'Saturday: site job orders whose attendance sheet you haven''t signed this week', 'high', 45)
ON CONFLICT (kind) DO NOTHING;

CREATE OR REPLACE FUNCTION wo_attendance_nudge(p_kind text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n int := 0;
        v_week date := addis_today() - (extract(isodow FROM addis_today())::int - 1);
BEGIN
  IF v_week < DATE '2026-12-21' THEN RETURN 0; END IF;
  FOR r IN
    SELECT s.user_id, count(*) AS n, string_agg(w.code, ', ' ORDER BY w.code) AS codes
      FROM work_orders w
      JOIN projects p ON p.id = w.project_id
      JOIN staff s ON s.id = p.project_manager_id
      LEFT JOIN wo_attendance_sheets a ON a.work_order_id = w.id AND a.week_of = v_week
     WHERE w.work_type = 'site' AND w.status IN ('requested', 'in_progress') AND s.user_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM work_order_crew cr JOIN staff st ON st.id = cr.staff_id
                    WHERE cr.work_order_id = w.id AND cr.removed_at IS NULL AND COALESCE(st.employment_type, '') <> 'tier_2_casual')
       AND (p_kind = 'print' OR a.id IS NULL)
     GROUP BY s.user_id
  LOOP
    v_n := v_n + notify(ARRAY[r.user_id], 'wo_attendance.' || p_kind,
      CASE WHEN p_kind = 'print'
        THEN 'Print this week''s attendance sheet' || CASE WHEN r.n = 1 THEN '' ELSE 's (' || r.n || ' job orders)' END
        ELSE r.n || ' attendance sheet' || CASE WHEN r.n = 1 THEN '' ELSE 's' END || ' to sign' END,
      CASE WHEN p_kind = 'print'
        THEN r.codes || '. One per site job order with our staff on it, like the overtime sheet. It comes back to you to sign on Saturday.'
        ELSE r.codes || '. Sign each one on its job order with a photo of the sheet, so our staff''s days on site count.' END,
      '/labour/site-sheets?week=' || v_week, NULL, NULL, CASE WHEN p_kind = 'print' THEN 'normal' ELSE 'high' END,
      'wo_attendance.' || p_kind || ':' || r.user_id || ':' || v_week, '{}'::jsonb, true);
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION wo_attendance_nudge(text) FROM PUBLIC, anon, authenticated;

DO $$ BEGIN PERFORM cron.unschedule('kuncho-site-sheet-print'); EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('kuncho-site-sheet-back'); EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('kuncho-wo-attendance-print'); EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('kuncho-wo-attendance-sign'); EXCEPTION WHEN others THEN NULL; END $$;
-- 06:17 Addis on Monday; 14:23 Addis on Saturday (UTC+3).
SELECT cron.schedule('kuncho-wo-attendance-print', '17 3 * * 1', $$SELECT public.wo_attendance_nudge('print')$$);
SELECT cron.schedule('kuncho-wo-attendance-sign', '23 11 * * 6', $$SELECT public.wo_attendance_nudge('sign')$$);
