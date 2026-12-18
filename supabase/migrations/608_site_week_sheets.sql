-- 608: the site week sheet — a paper sheet for each site, every week.
--
-- Nothing told anyone who was on which site: no site attendance, no daily
-- reports, while labour was paid every week. Now, each Monday, the office or
-- the PM prints the site's sheet: the names of the people who work there
-- (casual workers on its day sheets lately, and our staff assigned to it or
-- on it lately) and a Monday-to-Saturday table, morning and afternoon. It goes
-- to the site, comes back filled, and the PM enters it on the week sheet
-- (Labour → Week sheet) and keeps a photo of it here. Pay follows the sheet:
-- a casual worker's day that isn't on it isn't on a day sheet, so it isn't
-- paid.
--
--   site_week_sheets       one per site and week: printed, returned (photo)
--   site_week_sheet_names  the names to print
--   mark_site_week_sheet   printed / returned with its photo
--   site_week_sheets_status  every site's sheet this week, for the office
--   nudges: Monday "print this week's sheet", Saturday "the sheet isn't back"

CREATE TABLE IF NOT EXISTS site_week_sheets (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id        uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  week_of           date NOT NULL CHECK (extract(isodow FROM week_of) = 1),
  printed_at        timestamptz,
  printed_by_name   text,
  photo_path        text,
  returned_at       timestamptz,
  returned_by_name  text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, week_of)
);
ALTER TABLE site_week_sheets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS site_week_sheets_read ON site_week_sheets;
CREATE POLICY site_week_sheets_read ON site_week_sheets FOR SELECT TO authenticated
  USING (manages_project(project_id) OR att_can_manage() OR COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance'), false));

-- Who keeps a site's sheet: its PM, or whoever keeps attendance (HR, operations, admin).
CREATE OR REPLACE FUNCTION can_keep_site_sheet(p_project uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(manages_project(p_project), false) OR COALESCE(att_can_manage(), false)
$$;

-- A photo's path is site-week-sheets/<project id>/<file>: whoever keeps that site's sheet.
CREATE OR REPLACE FUNCTION site_sheet_photo_ok(p_name text)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN p_name ~ '^site-week-sheets/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[^/]+$'
              THEN can_keep_site_sheet(split_part(p_name, '/', 2)::uuid) ELSE false END
$$;
DROP POLICY IF EXISTS site_week_sheet_photos_insert ON storage.objects;
CREATE POLICY site_week_sheet_photos_insert ON storage.objects FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'staff-documents' AND site_sheet_photo_ok(name));
DROP POLICY IF EXISTS site_week_sheet_photos_select ON storage.objects;
CREATE POLICY site_week_sheet_photos_select ON storage.objects FOR SELECT TO authenticated
  USING (bucket_id = 'staff-documents' AND site_sheet_photo_ok(name));
DROP POLICY IF EXISTS site_week_sheet_photos_delete ON storage.objects;
CREATE POLICY site_week_sheet_photos_delete ON storage.objects FOR DELETE TO authenticated
  USING (bucket_id = 'staff-documents' AND site_sheet_photo_ok(name));

-- The names to print on a site's sheet for a week: casual workers on its day
-- sheets in the four weeks before, and our staff assigned to the site or on
-- it in that time. Piece-work crews are on it too: they come and go like anyone.
CREATE OR REPLACE FUNCTION site_week_sheet_names(p_project uuid, p_week date)
RETURNS TABLE (kind text, staff_id uuid, name text, trade text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_keep_site_sheet(p_project) THEN RAISE EXCEPTION 'Only the site''s PM, HR or operations print its sheet'; END IF;
  RETURN QUERY
  WITH ours AS (
    SELECT sa.staff_id FROM staff_assignments sa WHERE sa.project_id = p_project AND sa.active
    UNION SELECT a.staff_id FROM staff_attendance a
     WHERE a.project_id = p_project AND a.place = 'site' AND a.work_date >= p_week - 28 AND a.work_date < p_week + 7
  ), casual AS (
    SELECT DISTINCT w.staff_id FROM labour_day_workers w JOIN labour_days d ON d.id = w.day_id
     WHERE d.project_id = p_project AND d.work_date >= p_week - 28 AND d.work_date < p_week + 7
  )
  SELECT 'staff'::text, s.id, s.employee_name, s.trade_tag FROM staff s JOIN ours o ON o.staff_id = s.id
   WHERE COALESCE(s.status, 'active') <> 'terminated'
  UNION ALL
  SELECT 'casual'::text, s.id, s.employee_name, s.trade_tag FROM staff s JOIN casual c ON c.staff_id = s.id
   WHERE NOT EXISTS (SELECT 1 FROM ours o2 WHERE o2.staff_id = s.id)
  ORDER BY 1 DESC, 3;
END $$;

-- The sheet was printed, or came back (with the photo of it filled in).
CREATE OR REPLACE FUNCTION mark_site_week_sheet(p_project uuid, p_week date, p_event text, p_photo text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_week date := p_week - (extract(isodow FROM p_week)::int - 1); v_name text;
BEGIN
  IF NOT can_keep_site_sheet(p_project) THEN RAISE EXCEPTION 'Only the site''s PM, HR or operations keep its sheet'; END IF;
  IF p_event NOT IN ('printed', 'returned', 'unreturned') THEN RAISE EXCEPTION 'Unknown sheet event'; END IF;
  IF p_event = 'returned' AND (p_photo IS NULL OR p_photo !~ ('^site-week-sheets/' || p_project::text || '/')) THEN
    RAISE EXCEPTION 'Add the photo of the filled sheet';
  END IF;
  SELECT full_name INTO v_name FROM user_profiles WHERE id = auth.uid();
  INSERT INTO site_week_sheets (project_id, week_of) VALUES (p_project, v_week) ON CONFLICT (project_id, week_of) DO NOTHING;
  UPDATE site_week_sheets SET
    printed_at = CASE WHEN p_event = 'printed' THEN COALESCE(printed_at, now()) ELSE printed_at END,
    printed_by_name = CASE WHEN p_event = 'printed' THEN COALESCE(printed_by_name, v_name) ELSE printed_by_name END,
    photo_path = CASE WHEN p_event = 'returned' THEN p_photo WHEN p_event = 'unreturned' THEN NULL ELSE photo_path END,
    returned_at = CASE WHEN p_event = 'returned' THEN now() WHEN p_event = 'unreturned' THEN NULL ELSE returned_at END,
    returned_by_name = CASE WHEN p_event = 'returned' THEN v_name WHEN p_event = 'unreturned' THEN NULL ELSE returned_by_name END
   WHERE project_id = p_project AND week_of = v_week;
END $$;

-- The sites that have people on them: open approved labour, our staff
-- assigned, or a day sheet in the last two weeks.
CREATE OR REPLACE FUNCTION active_site_projects(p_week date)
RETURNS TABLE (project_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT p.id FROM projects p
   WHERE COALESCE(p.is_internal, false) = false AND p.costing_closed_at IS NULL
     AND (EXISTS (SELECT 1 FROM labor_requisitions r WHERE r.project_id = p.id AND r.status = 'approved' AND r.closed_at IS NULL)
       OR EXISTS (SELECT 1 FROM staff_assignments sa WHERE sa.project_id = p.id AND sa.active)
       OR EXISTS (SELECT 1 FROM labour_days d WHERE d.project_id = p.id AND d.work_date >= p_week - 14 AND d.work_date < p_week + 7))
$$;

-- Every site's sheet for a week, for the office: printed, back, and how many
-- of the week's days are on a day sheet or the site attendance.
CREATE OR REPLACE FUNCTION site_week_sheets_status(p_week date)
RETURNS TABLE (project_id uuid, project_name text, pm_name text, printed_at timestamptz, returned_at timestamptz, returned_by_name text,
               photo_path text, days_entered int, casual_days numeric, staff_days int)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_week date := p_week - (extract(isodow FROM p_week)::int - 1);
BEGIN
  RETURN QUERY
  SELECT p.id, btrim(p.project_name), pm.employee_name, w.printed_at, w.returned_at, w.returned_by_name, w.photo_path,
         (SELECT count(DISTINCT x.d)::int FROM (
            SELECT d.work_date AS d FROM labour_days d WHERE d.project_id = p.id AND d.work_date BETWEEN v_week AND v_week + 6 AND d.saved_at IS NOT NULL
            UNION SELECT a.work_date FROM staff_attendance a WHERE a.project_id = p.id AND a.place = 'site' AND a.work_date BETWEEN v_week AND v_week + 6) x),
         (SELECT COALESCE(sum(lw.paid_days), 0) FROM labour_day_workers lw JOIN labour_days d ON d.id = lw.day_id
           WHERE d.project_id = p.id AND d.work_date BETWEEN v_week AND v_week + 6),
         (SELECT count(*)::int FROM staff_attendance a WHERE a.project_id = p.id AND a.place = 'site' AND a.work_date BETWEEN v_week AND v_week + 6)
    FROM active_site_projects(v_week) s
    JOIN projects p ON p.id = s.project_id
    LEFT JOIN staff pm ON pm.id = p.project_manager_id
    LEFT JOIN site_week_sheets w ON w.project_id = p.id AND w.week_of = v_week
   WHERE manages_project(p.id) OR att_can_manage() OR COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance'), false)
   ORDER BY (w.returned_at IS NULL) DESC, btrim(p.project_name);
END $$;

REVOKE ALL ON FUNCTION site_week_sheet_names(uuid, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION mark_site_week_sheet(uuid, date, text, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION site_week_sheets_status(date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION active_site_projects(date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION site_week_sheet_names(uuid, date) TO authenticated;
GRANT EXECUTE ON FUNCTION mark_site_week_sheet(uuid, date, text, text) TO authenticated;
GRANT EXECUTE ON FUNCTION site_week_sheets_status(date) TO authenticated;

-- ── Nudges ──────────────────────────────────────────────────────────
INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order)
VALUES ('site_sheet.print', 'Projects', 'Print the site sheets',
        'Monday: print each of your sites'' week sheet and send it to the site', 'normal', 42),
       ('site_sheet.back', 'Projects', 'Site sheets not back',
        'Saturday: your sites whose week sheet hasn''t come back yet', 'high', 43)
ON CONFLICT (kind) DO NOTHING;

-- Monday: each PM, their sites with people on them. Saturday: the ones whose sheet isn't back.
CREATE OR REPLACE FUNCTION site_week_sheet_nudge(p_kind text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n int := 0; v_today date := addis_today();
        v_week date := addis_today() - (extract(isodow FROM addis_today())::int - 1);
BEGIN
  FOR r IN
    SELECT s.user_id, count(*) AS n, string_agg(btrim(p.project_name), ', ' ORDER BY btrim(p.project_name)) AS sites
      FROM active_site_projects(v_week) a
      JOIN projects p ON p.id = a.project_id
      JOIN staff s ON s.id = p.project_manager_id
      LEFT JOIN site_week_sheets w ON w.project_id = p.id AND w.week_of = v_week
     WHERE s.user_id IS NOT NULL AND (p_kind = 'print' OR w.returned_at IS NULL)
     GROUP BY s.user_id
  LOOP
    v_n := v_n + notify(ARRAY[r.user_id], 'site_sheet.' || p_kind,
      CASE WHEN p_kind = 'print'
        THEN 'Print this week''s site sheet' || CASE WHEN r.n = 1 THEN '' ELSE 's (' || r.n || ')' END
        ELSE r.n || ' site sheet' || CASE WHEN r.n = 1 THEN ' isn''t' ELSE 's aren''t' END || ' back' END,
      CASE WHEN p_kind = 'print'
        THEN r.sites || '. Send it to the site; it comes back filled on Saturday. Days not on the sheet aren''t paid.'
        ELSE r.sites || '. Enter the week and add the photo of the sheet, so the workers are paid.' END,
      '/labour/site-sheets?week=' || v_week, NULL, NULL, CASE WHEN p_kind = 'print' THEN 'normal' ELSE 'high' END,
      'site_sheet.' || p_kind || ':' || r.user_id || ':' || v_week, '{}'::jsonb, true);
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION site_week_sheet_nudge(text) FROM PUBLIC, anon, authenticated;

DO $$ BEGIN PERFORM cron.unschedule('kuncho-site-sheet-print'); EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN PERFORM cron.unschedule('kuncho-site-sheet-back'); EXCEPTION WHEN others THEN NULL; END $$;
-- 06:17 Addis on Monday; 14:23 Addis on Saturday (UTC+3).
SELECT cron.schedule('kuncho-site-sheet-print', '17 3 * * 1', $$SELECT public.site_week_sheet_nudge('print')$$);
SELECT cron.schedule('kuncho-site-sheet-back', '23 11 * * 6', $$SELECT public.site_week_sheet_nudge('back')$$);

-- 608b: the sheets start the week of 21 Dec 2026; the week before was taken
-- by hand from the sites' own lists, so no "isn't back" for it.
CREATE OR REPLACE FUNCTION site_week_sheet_nudge(p_kind text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n int := 0;
        v_week date := addis_today() - (extract(isodow FROM addis_today())::int - 1);
BEGIN
  IF v_week < DATE '2026-12-21' THEN RETURN 0; END IF;
  FOR r IN
    SELECT s.user_id, count(*) AS n, string_agg(btrim(p.project_name), ', ' ORDER BY btrim(p.project_name)) AS sites
      FROM active_site_projects(v_week) a
      JOIN projects p ON p.id = a.project_id
      JOIN staff s ON s.id = p.project_manager_id
      LEFT JOIN site_week_sheets w ON w.project_id = p.id AND w.week_of = v_week
     WHERE s.user_id IS NOT NULL AND (p_kind = 'print' OR w.returned_at IS NULL)
     GROUP BY s.user_id
  LOOP
    v_n := v_n + notify(ARRAY[r.user_id], 'site_sheet.' || p_kind,
      CASE WHEN p_kind = 'print'
        THEN 'Print this week''s site sheet' || CASE WHEN r.n = 1 THEN '' ELSE 's (' || r.n || ')' END
        ELSE r.n || ' site sheet' || CASE WHEN r.n = 1 THEN ' isn''t' ELSE 's aren''t' END || ' back' END,
      CASE WHEN p_kind = 'print'
        THEN r.sites || '. Send it to the site; it comes back filled on Saturday. Days not on the sheet aren''t paid.'
        ELSE r.sites || '. Enter the week and add the photo of the sheet, so the workers are paid.' END,
      '/labour/site-sheets?week=' || v_week, NULL, NULL, CASE WHEN p_kind = 'print' THEN 'normal' ELSE 'high' END,
      'site_sheet.' || p_kind || ':' || r.user_id || ':' || v_week, '{}'::jsonb, true);
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION site_week_sheet_nudge(text) FROM PUBLIC, anon, authenticated;
