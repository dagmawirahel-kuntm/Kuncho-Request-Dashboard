-- 605: site jobs run by our own crews.
--
-- What the data showed (Dec 2026): 109 site job orders, 87 open, 62 of them
-- past their due date. Only 14 had a crew on record, all casual workers: no
-- salaried person was on any site job's crew, though 31 jobs had one as lead.
-- Progress updates stopped on 29 Oct, the daily site report was used once,
-- and no job had materials linked. The job's labour cost left out our own
-- staff's days entirely, so a job done by our own crew looked almost free.
--
-- Now:
--   1. A day on the job (job_days): the lead ticks who was on site (our own
--      staff and casual workers, morning and/or afternoon), how much of each
--      part got done that day, and anything holding it up. Our own staff are
--      put on site for the project that day the same way the PM's site page
--      does (601), so the sign-in sheet and the salary split agree.
--   2. The job's labour cost counts our own staff's days on it (their last
--      paid month / 26, as the salary split does) and casual days not already
--      costed through a labour request. job_part_costs() spreads a job's
--      labour over its parts, so a part shows what a unit of it cost us, next
--      to what subcontractors charge for similar work.
--   3. A weekly list, to each lead and PM, of their site jobs that are past
--      due, quiet for a week, or done but not closed.
--   4. Materials against the job: a material request can say which job it is
--      for (what arrives on site for it counts), and the store can give out
--      stock to a job.

-- Material requests can name their job (used by the cost functions below; see 4).
ALTER TABLE public.orders ADD COLUMN IF NOT EXISTS work_order_id uuid REFERENCES public.work_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS orders_work_order_idx ON public.orders(work_order_id) WHERE work_order_id IS NOT NULL;
COMMENT ON COLUMN public.orders.work_order_id IS 'The job this material request is for (605): what arrives on site for it counts on the job.';

-- ═══ 1. A day on the job ═══════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.job_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  work_order_id uuid NOT NULL REFERENCES public.work_orders(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  note text,
  held_up text,
  photo text,
  progress_update_id uuid REFERENCES public.wo_progress_updates(id) ON DELETE SET NULL,
  recorded_by uuid DEFAULT auth.uid(),
  recorded_by_name text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (work_order_id, work_date)
);
CREATE INDEX IF NOT EXISTS job_days_date_idx ON public.job_days(work_date);

CREATE TABLE IF NOT EXISTS public.job_day_people (
  job_day_id uuid NOT NULL REFERENCES public.job_days(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  am boolean NOT NULL DEFAULT true,
  pm boolean NOT NULL DEFAULT true,
  own boolean NOT NULL,
  PRIMARY KEY (job_day_id, staff_id),
  CHECK (am OR pm)
);
CREATE INDEX IF NOT EXISTS job_day_people_staff_idx ON public.job_day_people(staff_id);

CREATE TABLE IF NOT EXISTS public.job_day_parts (
  job_day_id uuid NOT NULL REFERENCES public.job_days(id) ON DELETE CASCADE,
  work_order_item_id uuid NOT NULL REFERENCES public.work_order_items(id) ON DELETE CASCADE,
  quantity numeric NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (job_day_id, work_order_item_id)
);

ALTER TABLE public.job_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_day_people ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.job_day_parts ENABLE ROW LEVEL SECURITY;
-- Read like work orders; written only through record_job_day.
DROP POLICY IF EXISTS job_days_read ON public.job_days;
CREATE POLICY job_days_read ON public.job_days FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL);
DROP POLICY IF EXISTS job_day_people_read ON public.job_day_people;
CREATE POLICY job_day_people_read ON public.job_day_people FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL);
DROP POLICY IF EXISTS job_day_parts_read ON public.job_day_parts;
CREATE POLICY job_day_parts_read ON public.job_day_parts FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL);

-- Who to offer on a job's day: the crew and lead, our staff already on this
-- site that day, the project's casual workers (on the PM's day sheet, or
-- with an active allocation here), and whoever was saved on it before.
CREATE OR REPLACE FUNCTION public.job_day_options(p_wo uuid, p_date date)
RETURNS TABLE (staff_id uuid, employee_name text, own boolean, on_crew boolean, on_labour_day boolean,
               am boolean, pm boolean, elsewhere text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH w AS (SELECT * FROM work_orders WHERE id = p_wo AND (can_run_work_order(p_wo) OR works_on_work_order(p_wo))),
  d AS (SELECT jd.id FROM job_days jd JOIN w ON w.id = jd.work_order_id WHERE jd.work_date = p_date),
  saved AS (SELECT jp.staff_id, jp.am, jp.pm FROM job_day_people jp JOIN d ON d.id = jp.job_day_id),
  crew AS (
    SELECT c.staff_id FROM work_order_crew c JOIN w ON w.id = c.work_order_id WHERE c.removed_at IS NULL
    UNION SELECT w.assigned_lead_staff_id FROM w WHERE w.assigned_lead_staff_id IS NOT NULL
  ),
  day_sheet AS (
    SELECT ldw.staff_id FROM labour_day_workers ldw JOIN labour_days ld ON ld.id = ldw.day_id JOIN w ON w.project_id = ld.project_id
    WHERE ld.work_date = p_date
  ),
  cand AS (
    SELECT staff_id FROM saved
    UNION SELECT staff_id FROM crew
    UNION SELECT sa.staff_id FROM staff_attendance sa JOIN w ON w.project_id = sa.project_id
          WHERE sa.work_date = p_date AND sa.place = 'site'
    UNION SELECT staff_id FROM day_sheet
    UNION SELECT la.staff_id FROM labor_allocations la JOIN w ON w.project_id = la.project_id
          WHERE la.status = 'active' AND la.staff_id IS NOT NULL
  ),
  other_job AS (
    SELECT jp.staff_id, string_agg(coalesce(ow.code, 'another job') ||
             CASE WHEN jp.am AND jp.pm THEN '' WHEN jp.am THEN ' (morning)' ELSE ' (afternoon)' END, ', ') AS what
    FROM job_day_people jp JOIN job_days od ON od.id = jp.job_day_id JOIN work_orders ow ON ow.id = od.work_order_id
    WHERE od.work_date = p_date AND od.work_order_id <> p_wo
    GROUP BY jp.staff_id
  ),
  other_site AS (
    SELECT sa.staff_id, p.project_name FROM staff_attendance sa JOIN projects p ON p.id = sa.project_id, w
    WHERE sa.work_date = p_date AND sa.place = 'site' AND sa.project_id <> w.project_id
  )
  SELECT s.id, s.employee_name, coalesce(s.employment_type, '') <> 'tier_2_casual',
         EXISTS (SELECT 1 FROM crew c WHERE c.staff_id = s.id),
         EXISTS (SELECT 1 FROM day_sheet ds WHERE ds.staff_id = s.id),
         sv.am, sv.pm,
         coalesce('On site at ' || os.project_name, 'On ' || oj.what)
  FROM cand JOIN staff s ON s.id = cand.staff_id
  LEFT JOIN saved sv ON sv.staff_id = s.id
  LEFT JOIN other_job oj ON oj.staff_id = s.id
  LEFT JOIN other_site os ON os.staff_id = s.id
  WHERE EXISTS (SELECT 1 FROM w)
  ORDER BY 3 DESC, 2
$$;
REVOKE ALL ON FUNCTION public.job_day_options(uuid, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.job_day_options(uuid, date) TO authenticated;

-- Save a job's day. p_people: [{"staff_id", "am", "pm"}]; p_parts:
-- [{"item_id", "quantity"}] = how much of each part was done that day (the
-- part's total moves by the change). p_held_up / p_held_up_kind raise a
-- blocker the first time they are given.
CREATE OR REPLACE FUNCTION public.record_job_day(p_wo uuid, p_date date, p_people jsonb, p_parts jsonb,
  p_note text DEFAULT NULL, p_held_up text DEFAULT NULL, p_held_up_kind text DEFAULT 'other', p_photo text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  w work_orders%ROWTYPE; d job_days%ROWTYPE; v_new boolean;
  v_by text; v_reason text; v_project text;
  e jsonb; v_staff uuid; v_am boolean; v_pm boolean; v_own boolean;
  r staff_attendance%ROWTYPE; v_found boolean; v_prev jsonb;
  v_prev_own uuid[]; v_saved int := 0; v_own_n int := 0; v_cas_n int := 0; v_skipped jsonb := '[]'::jsonb;
  v_item work_order_items%ROWTYPE; v_qty numeric; v_old numeric; v_parts text[] := '{}'; v_moved boolean := false;
  v_clash text; v_pct numeric; v_text text; v_held_before text; v_upd uuid;
BEGIN
  SELECT * INTO w FROM work_orders WHERE id = p_wo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
  IF NOT (can_run_work_order(p_wo) OR works_on_work_order(p_wo)) THEN
    RAISE EXCEPTION 'Only the people on this job, the site''s team or operations can record its day';
  END IF;
  IF w.status IN ('completed', 'cancelled') THEN RAISE EXCEPTION 'This job is %; reopen it to record a day', w.status; END IF;
  IF p_date IS NULL OR p_date > addis_today() THEN RAISE EXCEPTION 'That day hasn''t come yet'; END IF;
  IF p_date < addis_today() - 7 AND NOT (att_can_manage() OR is_ops_manager() OR coalesce(get_user_role()::text IN ('admin', 'executive', 'operations_manager'), false)) THEN
    RAISE EXCEPTION 'More than a week ago: ask operations to record it';
  END IF;

  v_by := coalesce((SELECT employee_name FROM staff WHERE id = current_staff_id()),
                   (SELECT full_name FROM user_profiles WHERE id = auth.uid()), 'someone');
  SELECT project_name INTO v_project FROM projects WHERE id = w.project_id;
  v_reason := 'On site: ' || coalesce(v_project, 'project') || ', job ' || coalesce(w.code, '') || ' (recorded by ' || v_by || ')';

  SELECT * INTO d FROM job_days WHERE work_order_id = p_wo AND work_date = p_date FOR UPDATE;
  v_new := NOT FOUND;
  v_held_before := d.held_up;
  IF v_new THEN
    INSERT INTO job_days (work_order_id, work_date, note, held_up, photo, recorded_by_name)
    VALUES (p_wo, p_date, NULLIF(btrim(p_note), ''), NULLIF(btrim(p_held_up), ''), p_photo, v_by)
    RETURNING * INTO d;
  ELSE
    UPDATE job_days SET note = NULLIF(btrim(p_note), ''), held_up = NULLIF(btrim(p_held_up), ''),
           photo = coalesce(p_photo, photo), recorded_by = auth.uid(), recorded_by_name = v_by, updated_at = now()
     WHERE id = d.id RETURNING * INTO d;
  END IF;

  -- ── People ──
  SELECT array_agg(staff_id) INTO v_prev_own FROM job_day_people WHERE job_day_id = d.id AND own;
  DELETE FROM job_day_people WHERE job_day_id = d.id;

  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_people, '[]'::jsonb)) LOOP
    v_staff := NULLIF(e->>'staff_id', '')::uuid;
    v_am := coalesce((e->>'am')::boolean, false); v_pm := coalesce((e->>'pm')::boolean, false);
    CONTINUE WHEN v_staff IS NULL OR NOT (v_am OR v_pm);
    SELECT coalesce(employment_type, '') <> 'tier_2_casual' INTO v_own FROM staff WHERE id = v_staff;
    IF NOT FOUND THEN CONTINUE; END IF;

    -- The same half of the day on another job is a clash.
    SELECT coalesce(ow.code, 'another job') INTO v_clash
      FROM job_day_people jp JOIN job_days od ON od.id = jp.job_day_id JOIN work_orders ow ON ow.id = od.work_order_id
     WHERE od.work_date = p_date AND od.work_order_id <> p_wo AND jp.staff_id = v_staff
       AND ((jp.am AND v_am) OR (jp.pm AND v_pm))
     LIMIT 1;
    IF v_clash IS NOT NULL THEN
      v_skipped := v_skipped || jsonb_build_object('staff_id', v_staff, 'why', 'already on ' || v_clash || ' for that part of the day');
      CONTINUE;
    END IF;

    IF v_own THEN
      BEGIN
        -- On site for the project that day, as the PM's site page records it (601).
        SELECT * INTO r FROM staff_attendance WHERE staff_id = v_staff AND work_date = p_date FOR UPDATE;
        v_found := FOUND;
        IF v_found AND r.place = 'site' AND r.project_id IS NOT NULL AND r.project_id <> w.project_id THEN
          v_skipped := v_skipped || jsonb_build_object('staff_id', v_staff, 'why',
            'on site at ' || (SELECT project_name FROM projects WHERE id = r.project_id) || ' that day');
          CONTINUE;
        END IF;
        IF NOT v_found THEN
          INSERT INTO staff_attendance (staff_id, work_date, status, pm_status, place, project_id, source, note, site_info, change_reason)
          VALUES (v_staff, p_date, 'field', CASE WHEN v_pm THEN 'field' END, 'site', w.project_id, 'register',
                  CASE WHEN v_am THEN v_reason ELSE v_reason || ': after lunch only, morning not recorded' END,
                  jsonb_build_object('project', w.project_id, 'am', v_am, 'pm', v_pm, 'by', v_by, 'via', 'job'),
                  v_reason);
        ELSIF r.place = 'site' AND r.project_id = w.project_id THEN
          -- Already on this site (the PM's page or another job): add the halves.
          UPDATE staff_attendance
             SET status = CASE WHEN v_am THEN 'field' ELSE status END,
                 pm_status = CASE WHEN v_pm THEN 'field' ELSE pm_status END,
                 site_info = coalesce(site_info, '{}'::jsonb) || jsonb_build_object(
                   'am', coalesce((site_info->>'am')::boolean, false) OR v_am,
                   'pm', coalesce((site_info->>'pm')::boolean, false) OR v_pm),
                 change_reason = v_reason
           WHERE id = r.id
             AND ((v_am AND status IS DISTINCT FROM 'field') OR (v_pm AND pm_status IS DISTINCT FROM 'field'));
        ELSE
          v_prev := CASE WHEN r.site_info IS NOT NULL THEN r.site_info - 'via'
                         ELSE jsonb_build_object('prev_status', r.status, 'prev_pm', r.pm_status, 'prev_place', r.place, 'prev_project', r.project_id) END;
          UPDATE staff_attendance
             SET status = CASE WHEN v_am THEN 'field' ELSE r.status END,
                 pm_status = CASE WHEN v_pm THEN 'field' ELSE r.pm_status END,
                 place = 'site', project_id = w.project_id,
                 site_info = v_prev || jsonb_build_object('project', w.project_id, 'am', v_am, 'pm', v_pm, 'by', v_by, 'via', 'job'),
                 change_reason = v_reason
           WHERE id = r.id;
        END IF;
      EXCEPTION WHEN others THEN
        v_skipped := v_skipped || jsonb_build_object('staff_id', v_staff, 'why', SQLERRM);
        CONTINUE;
      END;
      v_own_n := v_own_n + 1;
    ELSE
      v_cas_n := v_cas_n + 1;
    END IF;

    INSERT INTO job_day_people (job_day_id, staff_id, am, pm, own) VALUES (d.id, v_staff, v_am, v_pm, v_own);
    PERFORM join_work_order_crew(p_wo, v_staff, p_date, 'job_day', NULL);
    v_saved := v_saved + 1;
  END LOOP;

  -- Our staff taken off this day: off the site too, if a job put them there
  -- and no other job on this project still has them that day.
  FOR v_staff IN SELECT unnest(coalesce(v_prev_own, '{}'::uuid[]))
                 EXCEPT SELECT staff_id FROM job_day_people WHERE job_day_id = d.id LOOP
    CONTINUE WHEN EXISTS (
      SELECT 1 FROM job_day_people jp JOIN job_days od ON od.id = jp.job_day_id JOIN work_orders ow ON ow.id = od.work_order_id
       WHERE jp.staff_id = v_staff AND od.work_date = p_date AND ow.project_id = w.project_id AND od.id <> d.id);
    BEGIN
      SELECT * INTO r FROM staff_attendance
       WHERE staff_id = v_staff AND work_date = p_date AND place = 'site' AND project_id = w.project_id AND site_info->>'via' = 'job'
       FOR UPDATE;
      IF FOUND THEN
        IF r.site_info->>'prev_status' IS NULL AND NOT (r.site_info ? 'prev_place') THEN
          DELETE FROM staff_attendance WHERE id = r.id;
        ELSE
          UPDATE staff_attendance SET status = r.site_info->>'prev_status', pm_status = r.site_info->>'prev_pm',
                 place = r.site_info->>'prev_place', project_id = (r.site_info->>'prev_project')::uuid,
                 site_info = NULL, change_reason = 'Taken off job ' || coalesce(w.code, '')
           WHERE id = r.id;
        END IF;
      END IF;
    EXCEPTION WHEN others THEN
      v_skipped := v_skipped || jsonb_build_object('staff_id', v_staff, 'why', 'could not take off site: ' || SQLERRM);
    END;
  END LOOP;

  -- ── Parts done that day ──
  FOR e IN SELECT * FROM jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) LOOP
    SELECT * INTO v_item FROM work_order_items WHERE id = NULLIF(e->>'item_id', '')::uuid AND work_order_id = p_wo;
    CONTINUE WHEN NOT FOUND;
    CONTINUE WHEN EXISTS (SELECT 1 FROM subcontract_lines WHERE work_order_item_id = v_item.id);
    v_qty := GREATEST(coalesce((e->>'quantity')::numeric, 0), 0);
    SELECT quantity INTO v_old FROM job_day_parts WHERE job_day_id = d.id AND work_order_item_id = v_item.id;
    v_old := coalesce(v_old, 0);
    IF v_qty > 0 THEN
      v_parts := v_parts || (v_item.description || CASE WHEN v_item.quantity IS NULL THEN ' done'
                 ELSE ' ' || trim(to_char(v_qty, 'FM999999990.##')) || coalesce(' ' || v_item.unit, '') END);
    END IF;
    CONTINUE WHEN v_qty = v_old;
    UPDATE work_order_items SET done_quantity = GREATEST(done_quantity + v_qty - v_old, 0), updated_at = now() WHERE id = v_item.id;
    IF v_qty > 0 THEN
      INSERT INTO job_day_parts (job_day_id, work_order_item_id, quantity) VALUES (d.id, v_item.id, v_qty)
      ON CONFLICT (job_day_id, work_order_item_id) DO UPDATE SET quantity = EXCLUDED.quantity;
    ELSE
      DELETE FROM job_day_parts WHERE job_day_id = d.id AND work_order_item_id = v_item.id;
    END IF;
    v_moved := true;
  END LOOP;

  -- ── Held up ──
  IF NULLIF(btrim(p_held_up), '') IS NOT NULL AND btrim(p_held_up) IS DISTINCT FROM v_held_before
     AND NOT EXISTS (SELECT 1 FROM work_order_blockers WHERE work_order_id = p_wo AND cleared_at IS NULL AND description = btrim(p_held_up)) THEN
    PERFORM raise_work_order_blocker(p_wo,
      CASE WHEN p_held_up_kind IN ('materials', 'labour', 'safety', 'client', 'design', 'equipment', 'access') THEN p_held_up_kind ELSE 'other' END,
      btrim(p_held_up), true);
  END IF;

  -- ── One line on the job's timeline per day, kept up to date ──
  SELECT current_progress_pct INTO v_pct FROM work_orders WHERE id = p_wo;
  v_text := 'Day on site ' || to_char(p_date, 'DD Mon') || ': '
         || CASE WHEN v_saved = 0 THEN 'nobody recorded'
                 ELSE v_saved || ' on the job (' || v_own_n || ' ours, ' || v_cas_n || ' casual)' END
         || CASE WHEN array_length(v_parts, 1) > 0 THEN ' · ' || array_to_string(v_parts, ', ') ELSE '' END
         || coalesce(' — ' || NULLIF(btrim(p_note), ''), '');
  IF d.progress_update_id IS NOT NULL AND EXISTS (SELECT 1 FROM wo_progress_updates WHERE id = d.progress_update_id) THEN
    UPDATE wo_progress_updates SET note = v_text, progress_pct = coalesce(v_pct, progress_pct),
           photos = CASE WHEN d.photo IS NOT NULL THEN jsonb_build_array(d.photo) ELSE photos END
     WHERE id = d.progress_update_id;
  ELSE
    INSERT INTO wo_progress_updates (work_order_id, progress_pct, note, photos, updated_by_staff_id, updated_by_user_id, updated_by_name)
    VALUES (p_wo, coalesce(v_pct, 0), v_text, CASE WHEN d.photo IS NOT NULL THEN jsonb_build_array(d.photo) END,
            current_staff_id(), auth.uid(), v_by)
    RETURNING id INTO v_upd;
    UPDATE job_days SET progress_update_id = v_upd WHERE id = d.id;
  END IF;

  UPDATE work_orders SET status = 'in_progress' WHERE id = p_wo AND status = 'requested' AND (v_saved > 0 OR v_moved);

  RETURN jsonb_build_object('saved', v_saved, 'own', v_own_n, 'casual', v_cas_n, 'skipped', v_skipped,
                            'progress', (SELECT current_progress_pct FROM work_orders WHERE id = p_wo));
END $$;
REVOKE ALL ON FUNCTION public.record_job_day(uuid, date, jsonb, jsonb, text, text, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.record_job_day(uuid, date, jsonb, jsonb, text, text, text, text) TO authenticated;

-- ═══ 2. What our own crews cost ═══════════════════════════════════════════
-- A day of a salaried person: their last paid month (scaled to a full month
-- when part of it was paid) / 26, as the salary split (sync_salary_allocation).
CREATE OR REPLACE FUNCTION public.staff_day_cost(p_staff uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT round((coalesce(ps.gross_amount, 0) + coalesce(ps.pension_employer, 0))
               * coalesce(ps.days_in_period::numeric / NULLIF(ps.days_paid, 0), 1) / 26, 2)
    FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id
   WHERE ps.staff_id = p_staff AND p.payment_status = 'paid' AND NOT coalesce(p.is_archived, false)
   ORDER BY p.tax_ec_year DESC, p.tax_ec_month DESC
   LIMIT 1
$$;
REVOKE ALL ON FUNCTION public.staff_day_cost(uuid) FROM public, anon, authenticated;

-- Who sees what people cost: the roles that see labour cost on a job.
CREATE OR REPLACE FUNCTION public.can_see_job_costs()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(get_user_role()::text IN ('admin', 'executive', 'operations_manager', 'project_manager', 'finance'), false) OR is_ops_manager()
$$;
GRANT EXECUTE ON FUNCTION public.can_see_job_costs() TO authenticated;

-- Every person-day on a job, priced. Our own staff: from the job's days and
-- the workshop day sheet (the larger share when both have them). Casual
-- workers: from the job's days, only when that day isn't already costed to
-- a job through a labour request.
CREATE OR REPLACE FUNCTION public.job_person_days()
RETURNS TABLE (work_order_id uuid, work_date date, staff_id uuid, own boolean, share numeric, cost numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH u AS (
    SELECT jd.work_order_id, jd.work_date, jp.staff_id, jp.own, (jp.am::int + jp.pm::int) / 2.0 AS share
      FROM job_days jd JOIN job_day_people jp ON jp.job_day_id = jd.id
    UNION ALL
    SELECT wl.work_order_id, ws.work_date, wl.staff_id, true, wl.share
      FROM workshop_day_lines wl JOIN workshop_day_sheets ws ON ws.id = wl.sheet_id
     WHERE ws.status = 'submitted' AND wl.work_order_id IS NOT NULL
  ), g AS (
    SELECT u.work_order_id, u.work_date, u.staff_id, bool_or(u.own) AS own, max(u.share) AS share FROM u GROUP BY 1, 2, 3
  ), sd AS (
    SELECT DISTINCT g.staff_id, staff_day_cost(g.staff_id) AS c FROM g WHERE g.own
  ), cas AS (
    SELECT g.work_order_id, g.work_date, g.staff_id,
      (SELECT labour_worker_day_rate(e.labor_requisition_id, g.staff_id)
         FROM labour_work_entries e JOIN labor_requisitions r ON r.id = e.labor_requisition_id
        WHERE e.staff_id = g.staff_id AND e.work_date = g.work_date AND r.payment_basis = 'per_day'
        ORDER BY e.recorded_at DESC LIMIT 1) AS rate,
      EXISTS (SELECT 1 FROM labour_work_entries e JOIN labor_requisitions r ON r.id = e.labor_requisition_id
               WHERE e.staff_id = g.staff_id AND e.work_date = g.work_date AND r.work_order_id IS NOT NULL) AS costed_elsewhere
    FROM g WHERE NOT g.own
  )
  SELECT g.work_order_id, g.work_date, g.staff_id, g.own, g.share,
         round(g.share * CASE WHEN g.own THEN coalesce(sd.c, 0)
                              WHEN cas.costed_elsewhere THEN 0
                              ELSE coalesce(cas.rate,
                                     (SELECT la.day_rate_snapshot FROM labor_allocations la JOIN work_orders w ON w.id = g.work_order_id
                                       WHERE la.staff_id = g.staff_id AND la.project_id = w.project_id
                                       ORDER BY la.start_date DESC NULLS LAST LIMIT 1),
                                     (SELECT s.day_rate FROM staff s WHERE s.id = g.staff_id), 0) END, 2)
  FROM g
  LEFT JOIN sd ON sd.staff_id = g.staff_id AND g.own
  LEFT JOIN cas ON cas.work_order_id = g.work_order_id AND cas.work_date = g.work_date AND cas.staff_id = g.staff_id
$$;
REVOKE ALL ON FUNCTION public.job_person_days() FROM public, anon, authenticated;

-- What arrived on site for a job's material requests, and what the store gave out to it.
CREATE OR REPLACE FUNCTION public.job_materials()
RETURNS TABLE (work_order_id uuid, source text, ref_id uuid, ref text, work_date date, stock_item_id uuid,
               item_name text, quantity numeric, unit text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT o.work_order_id, 'bought', o.id, coalesce(o.request_code, o.order_name), sr.received_date, sr.stock_item_id,
         coalesce(si.item_name, oi.item_name), sr.quantity, coalesce(oi.unit, si.unit), round(sr.quantity * coalesce(sr.unit_price, 0), 2)
    FROM orders o
    JOIN order_items oi ON oi.order_id = o.id
    JOIN stock_receipts sr ON sr.order_item_id = oi.id
    LEFT JOIN stock_items si ON si.id = sr.stock_item_id
   WHERE o.work_order_id IS NOT NULL AND sr.destination = 'site' AND sr.reversed_at IS NULL AND sr.reversal_of IS NULL
  UNION ALL
  SELECT wom.work_order_id, 'store', s.id, 'From the store', s.issued_date, s.stock_item_id,
         si.item_name, s.quantity, si.unit, round(coalesce(s.total_cost, s.quantity * coalesce(s.unit_cost_snapshot, 0)), 2)
    FROM work_order_materials wom
    JOIN stock_issues s ON s.id = wom.stock_issue_id
    LEFT JOIN stock_items si ON si.id = s.stock_item_id
   WHERE s.reversed_at IS NULL AND s.reversal_of IS NULL
$$;
REVOKE ALL ON FUNCTION public.job_materials() FROM public, anon, authenticated;

-- A job's materials, for its page.
CREATE OR REPLACE FUNCTION public.work_order_material_lines(p_wo uuid)
RETURNS TABLE (source text, ref_id uuid, ref text, work_date date, item_name text, quantity numeric, unit text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT m.source, m.ref_id, m.ref, m.work_date, m.item_name, m.quantity, m.unit, m.amount
    FROM job_materials() m WHERE m.work_order_id = p_wo AND auth.uid() IS NOT NULL
   ORDER BY m.work_date DESC NULLS LAST, m.item_name
$$;
REVOKE ALL ON FUNCTION public.work_order_material_lines(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.work_order_material_lines(uuid) TO authenticated;

-- Per job: our own staff's days and cost, casual days costed from the job's
-- days, and materials. People's cost only for those who see job costs.
CREATE OR REPLACE FUNCTION public.work_order_cost_extra()
RETURNS TABLE (work_order_id uuid, own_days numeric, own_cost numeric, casual_days numeric, casual_cost numeric, materials_bought numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH pd AS (
    SELECT p.work_order_id, sum(p.share) FILTER (WHERE p.own) AS own_days, sum(p.cost) FILTER (WHERE p.own) AS own_cost,
           sum(p.share) FILTER (WHERE NOT p.own) AS casual_days, sum(p.cost) FILTER (WHERE NOT p.own) AS casual_cost
      FROM job_person_days() p GROUP BY 1
  ), mb AS (
    SELECT m.work_order_id, sum(m.amount) AS bought FROM job_materials() m WHERE m.source = 'bought' GROUP BY 1
  )
  SELECT coalesce(pd.work_order_id, mb.work_order_id),
         coalesce(pd.own_days, 0),
         CASE WHEN can_see_job_costs() THEN coalesce(pd.own_cost, 0) ELSE 0 END,
         coalesce(pd.casual_days, 0),
         CASE WHEN can_see_job_costs() THEN coalesce(pd.casual_cost, 0) ELSE 0 END,
         coalesce(mb.bought, 0)
    FROM pd FULL JOIN mb ON mb.work_order_id = pd.work_order_id
   WHERE auth.uid() IS NOT NULL
$$;
REVOKE ALL ON FUNCTION public.work_order_cost_extra() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.work_order_cost_extra() TO authenticated;

-- The job's cost, now with our own crews and materials bought for it. Same
-- columns as before (the board and pages read them), the new parts at the end.
CREATE OR REPLACE VIEW public.v_work_order_cost WITH (security_invoker = true) AS
 WITH linked_alloc AS (
         SELECT wol.work_order_id, la.id AS labor_allocation_id, la.staff_id, la.labor_requisition_id,
            la.day_rate_snapshot, la.start_date, la.end_date
           FROM work_order_labor wol JOIN labor_allocations la ON la.id = wol.labor_allocation_id
        ), crew_fallback AS (
         SELECT DISTINCT ON (wc.work_order_id, wc.staff_id) wc.work_order_id, wc.staff_id, la.id AS labor_allocation_id,
            la.labor_requisition_id, la.day_rate_snapshot, la.start_date, la.end_date
           FROM work_order_crew wc
             JOIN work_orders wo2 ON wo2.id = wc.work_order_id
             LEFT JOIN labor_allocations la ON la.staff_id = wc.staff_id AND la.project_id = wo2.project_id AND la.status = 'active'::text
          WHERE wc.removed_at IS NULL AND NOT (EXISTS ( SELECT 1 FROM linked_alloc x
                  WHERE x.work_order_id = wc.work_order_id AND x.staff_id = wc.staff_id))
          ORDER BY wc.work_order_id, wc.staff_id, la.start_date DESC NULLS LAST
        ), crew_alloc AS (
         SELECT * FROM linked_alloc
        UNION ALL
         SELECT crew_fallback.work_order_id, crew_fallback.staff_id, crew_fallback.labor_allocation_id,
            crew_fallback.labor_requisition_id, crew_fallback.day_rate_snapshot, crew_fallback.start_date, crew_fallback.end_date
           FROM crew_fallback
        ), req_estimate AS (
         SELECT DISTINCT crew_alloc.work_order_id, crew_alloc.labor_requisition_id
           FROM crew_alloc WHERE crew_alloc.labor_requisition_id IS NOT NULL
        ), no_req_estimate AS (
         SELECT ca.work_order_id, ca.staff_id,
            (COALESCE(ca.end_date, CURRENT_DATE) - ca.start_date + 1)::numeric * COALESCE(ca.day_rate_snapshot, s.day_rate, 0::numeric) AS est
           FROM crew_alloc ca LEFT JOIN staff s ON s.id = ca.staff_id
          WHERE ca.labor_requisition_id IS NULL AND ca.labor_allocation_id IS NOT NULL
        ), estimate AS (
         SELECT x.work_order_id, sum(x.total) AS total
           FROM ( SELECT re.work_order_id,
                    COALESCE(NULLIF(req.estimated_total_cost, 0::numeric),
                        CASE WHEN req.payment_basis = 'per_volume'::text THEN req.unit_rate * COALESCE(req.estimated_total_volume, 0::numeric)
                             ELSE req.estimated_day_rate * COALESCE(req.estimated_days, 0::numeric) * req.headcount::numeric END, 0::numeric) AS total
                   FROM req_estimate re JOIN labor_requisitions req ON req.id = re.labor_requisition_id
                UNION ALL
                 SELECT no_req_estimate.work_order_id, no_req_estimate.est FROM no_req_estimate) x
          GROUP BY x.work_order_id
        ), actual AS (
         SELECT wal.work_order_id,
            sum(COALESCE(ts.days_worked, 0::numeric) * COALESCE(ts.day_rate, 0::numeric) + COALESCE(ts.volume_completed, 0::numeric) * COALESCE(ts.day_rate, 0::numeric) + COALESCE(ts.overtime_amount, 0::numeric)) AS total
           FROM wo_attendance_log wal JOIN timesheet ts ON ts.id = wal.synced_timesheet_id
          WHERE wal.work_order_id IS NOT NULL
          GROUP BY wal.work_order_id
        ), recorded AS (
         SELECT l.work_order_id, sum(l.confirmed_cost + l.recorded_cost) AS total
           FROM v_work_order_labour l GROUP BY l.work_order_id
        ), materials AS (
         SELECT wom.work_order_id, sum(si.total_cost) AS total
           FROM work_order_materials wom JOIN stock_issues si ON si.id = wom.stock_issue_id
          WHERE si.reversed_at IS NULL AND si.reversal_of IS NULL
          GROUP BY wom.work_order_id
        ), extra AS MATERIALIZED (
         SELECT * FROM work_order_cost_extra()
        )
 SELECT wo.id AS work_order_id,
    COALESCE(actual.total, 0) + COALESCE(recorded.total, 0) + COALESCE(extra.own_cost, 0) + COALESCE(extra.casual_cost, 0) AS labor_cost,
    COALESCE(estimate.total, 0::numeric) AS labor_cost_estimated,
    COALESCE(materials.total, 0) + COALESCE(extra.materials_bought, 0) AS materials_cost,
    COALESCE(actual.total, 0) + COALESCE(recorded.total, 0) + COALESCE(extra.own_cost, 0) + COALESCE(extra.casual_cost, 0)
      + COALESCE(materials.total, 0) + COALESCE(extra.materials_bought, 0) AS total_cost,
    COALESCE(estimate.total, 0::numeric) + COALESCE(materials.total, 0) + COALESCE(extra.materials_bought, 0) AS total_cost_estimated,
    COALESCE(actual.total, 0::numeric) AS labor_cost_attendance,
    COALESCE(recorded.total, 0::numeric) AS labor_cost_recorded,
    COALESCE(extra.own_cost, 0::numeric) AS labor_cost_own,
    COALESCE(extra.own_days, 0::numeric) AS labor_days_own,
    COALESCE(extra.casual_cost, 0::numeric) AS labor_cost_casual_days,
    COALESCE(extra.casual_days, 0::numeric) AS labor_days_casual,
    COALESCE(materials.total, 0::numeric) AS materials_from_store,
    COALESCE(extra.materials_bought, 0::numeric) AS materials_bought
   FROM work_orders wo
     LEFT JOIN estimate ON estimate.work_order_id = wo.id
     LEFT JOIN actual ON actual.work_order_id = wo.id
     LEFT JOIN recorded ON recorded.work_order_id = wo.id
     LEFT JOIN materials ON materials.work_order_id = wo.id
     LEFT JOIN extra ON extra.work_order_id = wo.id;

-- What a unit of each part cost us in labour. A day's people cost goes to
-- the parts done that day (by how much of each part it moved); labour not
-- tied to a recorded day is spread by how much of each part is done. Next
-- to it, subcontract lines in the same unit with a similar description.
CREATE OR REPLACE FUNCTION public.job_part_costs(p_wo uuid DEFAULT NULL)
RETURNS TABLE (work_order_id uuid, code text, title text, project_name text, status text, item_id uuid,
               description text, unit text, quantity numeric, done_quantity numeric,
               labour_cost numeric, cost_per_unit numeric, sub_rate numeric, sub_lines integer, sub_example text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH jobs AS (
    SELECT w.id, w.code, w.title, w.status, p.project_name, c.labor_cost
      FROM work_orders w JOIN projects p ON p.id = w.project_id
      JOIN v_work_order_cost c ON c.work_order_id = w.id
     WHERE (p_wo IS NULL OR w.id = p_wo) AND can_see_job_costs() AND c.labor_cost > 0
  ), parts AS (
    SELECT i.*, CASE WHEN i.quantity IS NULL OR i.quantity = 0 THEN 1 ELSE i.quantity END AS qbase
      FROM work_order_items i JOIN jobs j ON j.id = i.work_order_id
     WHERE NOT EXISTS (SELECT 1 FROM subcontract_lines l WHERE l.work_order_item_id = i.id)
  ), daycost AS (
    SELECT pd.work_order_id, pd.work_date, sum(pd.cost) AS c
      FROM job_person_days() pd JOIN jobs j ON j.id = pd.work_order_id GROUP BY 1, 2
  ), dayparts AS (
    SELECT jd.work_order_id, jd.work_date, jp.work_order_item_id, jp.quantity / pt.qbase AS f
      FROM job_days jd JOIN job_day_parts jp ON jp.job_day_id = jd.id JOIN parts pt ON pt.id = jp.work_order_item_id
  ), byday AS (
    SELECT dp.work_order_item_id, sum(dc.c * dp.f / NULLIF(t.tf, 0)) AS c
      FROM dayparts dp
      JOIN (SELECT work_order_id, work_date, sum(f) AS tf FROM dayparts GROUP BY 1, 2) t
        ON t.work_order_id = dp.work_order_id AND t.work_date = dp.work_date
      JOIN daycost dc ON dc.work_order_id = dp.work_order_id AND dc.work_date = dp.work_date
     GROUP BY 1
  ), rest AS (
    SELECT j.id, GREATEST(j.labor_cost - coalesce((SELECT sum(b.c) FROM byday b JOIN parts pt ON pt.id = b.work_order_item_id WHERE pt.work_order_id = j.id), 0), 0) AS c
      FROM jobs j
  ), weight AS (
    SELECT pt.id, pt.work_order_id, LEAST(pt.done_quantity / pt.qbase, 1) AS wgt FROM parts pt WHERE pt.done_quantity > 0
  ), alloc AS (
    SELECT pt.id, coalesce(b.c, 0) + coalesce(r.c * wt.wgt / NULLIF((SELECT sum(w2.wgt) FROM weight w2 WHERE w2.work_order_id = pt.work_order_id), 0), 0) AS c
      FROM parts pt
      LEFT JOIN byday b ON b.work_order_item_id = pt.id
      LEFT JOIN weight wt ON wt.id = pt.id
      LEFT JOIN rest r ON r.id = pt.work_order_id
  ), norm AS (
    SELECT pt.id, lower(regexp_replace(coalesce(pt.unit, ''), '\s', '', 'g')) AS u0 FROM parts pt
  ), sub AS (
    SELECT n.id,
      count(l.*)::integer AS n_lines,
      percentile_cont(0.5) WITHIN GROUP (ORDER BY l.rate) AS rate,
      (array_agg(l.description ORDER BY similarity(lower(l.description), lower(pt.description)) DESC))[1] AS example
      FROM norm n JOIN parts pt ON pt.id = n.id
      JOIN subcontract_lines l ON l.rate > 0
       AND replace(replace(lower(regexp_replace(coalesce(l.unit, ''), '\s', '', 'g')), 'sqm', 'm²'), 'm2', 'm²')
         = replace(replace(n.u0, 'sqm', 'm²'), 'm2', 'm²')
       AND n.u0 NOT IN ('', 'lot', 'ls', 'lumpsum')
       AND similarity(lower(l.description), lower(pt.description)) >= 0.3
     GROUP BY n.id
  )
  SELECT j.id, j.code, coalesce(j.title, ''), j.project_name, j.status, pt.id, pt.description, pt.unit, pt.quantity, pt.done_quantity,
         round(a.c, 2), CASE WHEN pt.done_quantity > 0 THEN round(a.c / pt.done_quantity, 2) END,
         round(s.rate::numeric, 2), coalesce(s.n_lines, 0), s.example
    FROM parts pt JOIN jobs j ON j.id = pt.work_order_id
    JOIN alloc a ON a.id = pt.id
    LEFT JOIN sub s ON s.id = pt.id
   ORDER BY j.code, pt.sort_order
$$;
REVOKE ALL ON FUNCTION public.job_part_costs(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.job_part_costs(uuid) TO authenticated;

-- ═══ 3. Keeping jobs honest ═══════════════════════════════════════════════
INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order)
VALUES ('work_order.weekly', 'Projects', 'Site jobs to look at',
        'Monday: your open site jobs that are past due, quiet for a week, or done but not closed', 'normal', 41)
ON CONFLICT (kind) DO NOTHING;

-- Monday: each lead and PM gets their open site jobs that are past due, have
-- had no day or update for 7 days, or are done but not closed.
CREATE OR REPLACE FUNCTION public.site_jobs_weekly_nudge()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n int := 0; v_week text := to_char(addis_today(), 'IYYY-IW');
BEGIN
  FOR r IN
    WITH j AS (
      SELECT w.id, w.project_id, w.assigned_lead_staff_id, w.target_completion_date, w.current_progress_pct,
             GREATEST(b.last_update_at, (SELECT max(jd.work_date)::timestamptz FROM job_days jd WHERE jd.work_order_id = w.id), w.created_at) AS last_at
        FROM work_orders w LEFT JOIN v_work_order_board b ON b.work_order_id = w.id
       WHERE w.work_type = 'site' AND w.status IN ('requested', 'in_progress')
    ), flagged AS (
      SELECT j.*, (j.target_completion_date < addis_today()) AS late,
             (j.last_at < now() - interval '7 days') AS quiet,
             (coalesce(j.current_progress_pct, 0) >= 100) AS done
        FROM j
    ), who AS (
      SELECT s.user_id, f.* FROM flagged f JOIN staff s ON s.id = f.assigned_lead_staff_id
       WHERE s.user_id IS NOT NULL AND (f.late OR f.quiet OR f.done)
      UNION
      SELECT s.user_id, f.* FROM flagged f JOIN projects p ON p.id = f.project_id JOIN staff s ON s.id = p.project_manager_id
       WHERE s.user_id IS NOT NULL AND (f.late OR f.quiet OR f.done)
    )
    SELECT user_id, count(DISTINCT id) AS jobs,
           count(DISTINCT id) FILTER (WHERE late) AS late, count(DISTINCT id) FILTER (WHERE quiet) AS quiet,
           count(DISTINCT id) FILTER (WHERE done) AS done
      FROM who GROUP BY user_id
  LOOP
    v_n := v_n + notify(ARRAY[r.user_id], 'work_order.weekly',
      r.jobs || ' site job' || CASE WHEN r.jobs = 1 THEN '' ELSE 's' END || ' to look at',
      concat_ws(' · ',
        CASE WHEN r.late > 0 THEN r.late || ' past due' END,
        CASE WHEN r.quiet > 0 THEN r.quiet || ' with no day recorded for a week' END,
        CASE WHEN r.done > 0 THEN r.done || ' done but not closed' END),
      '/work-orders?tab=attention', NULL, NULL, 'normal', 'work_order.weekly:' || r.user_id || ':' || v_week, '{}'::jsonb, true);
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.site_jobs_weekly_nudge() FROM public, anon, authenticated;

DO $$ BEGIN
  PERFORM cron.unschedule('kuncho-site-jobs-weekly');
EXCEPTION WHEN others THEN NULL; END $$;
SELECT cron.schedule('kuncho-site-jobs-weekly', '41 5 * * 1', 'SELECT public.site_jobs_weekly_nudge()');

-- ═══ 4. Materials against the job ═════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.trg_order_job_same_project()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.work_order_id IS NOT NULL AND NOT EXISTS (
       SELECT 1 FROM work_orders w WHERE w.id = NEW.work_order_id AND w.project_id IS NOT DISTINCT FROM NEW.project_id) THEN
    RAISE EXCEPTION 'That job is on another project';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_order_job_same_project ON public.orders;
CREATE TRIGGER trg_order_job_same_project BEFORE INSERT OR UPDATE OF work_order_id, project_id ON public.orders
  FOR EACH ROW EXECUTE FUNCTION trg_order_job_same_project();

-- Say which job an existing material request was for (or none).
CREATE OR REPLACE FUNCTION public.link_order_to_job(p_order uuid, p_wo uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE o orders%ROWTYPE;
BEGIN
  SELECT * INTO o FROM orders WHERE id = p_order;
  IF NOT FOUND THEN RAISE EXCEPTION 'Material request not found'; END IF;
  IF NOT can_run_work_order(coalesce(p_wo, o.work_order_id)) THEN
    RAISE EXCEPTION 'Only the site''s team or operations can say which job a request was for';
  END IF;
  UPDATE orders SET work_order_id = p_wo WHERE id = p_order;
END $$;
REVOKE ALL ON FUNCTION public.link_order_to_job(uuid, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.link_order_to_job(uuid, uuid) TO authenticated;

-- The store gives stock out to a job: an issue to its project (as before),
-- linked to the job.
CREATE OR REPLACE FUNCTION public.issue_stock_to_job(p_wo uuid, p_lines jsonb, p_issue_date date DEFAULT NULL,
  p_issued_to_staff_id uuid DEFAULT NULL, p_notes text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE w work_orders%ROWTYPE; v_n int;
BEGIN
  SELECT * INTO w FROM work_orders WHERE id = p_wo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
  IF w.status = 'cancelled' THEN RAISE EXCEPTION 'This job is cancelled'; END IF;
  v_n := issue_stock_to_project(w.project_id, p_lines, coalesce(p_issue_date, addis_today()), p_issued_to_staff_id,
                                concat_ws(' — ', 'For job ' || coalesce(w.code, ''), NULLIF(btrim(p_notes), '')), false);
  INSERT INTO work_order_materials (work_order_id, stock_issue_id)
  SELECT p_wo, s.id FROM stock_issues s
   WHERE s.created_at = now() AND s.project_id = w.project_id
     AND s.issued_by_staff_id IS NOT DISTINCT FROM current_staff_id()
     AND NOT EXISTS (SELECT 1 FROM work_order_materials m WHERE m.stock_issue_id = s.id);
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.issue_stock_to_job(uuid, jsonb, date, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.issue_stock_to_job(uuid, jsonb, date, uuid, text) TO authenticated;
