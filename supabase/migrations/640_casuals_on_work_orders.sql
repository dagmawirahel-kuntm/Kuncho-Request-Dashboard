-- 640: The project's day-sheet workers can join its work orders.
--
-- A casual (tier 2) worker could join a work order's crew only with an active
-- labour allocation, which comes from a labour request. Day-rate workers have
-- been on the project's day sheet since 489 and have no allocation, so nearly
-- all of them were refused, or left out without a word when the order was
-- raised in the workshop. Someone on the project's day sheet in the last two
-- weeks is working there, and can join too. Anyone else still needs a labour
-- request first, where their pay is agreed.

CREATE OR REPLACE FUNCTION public.casual_on_project(p_staff uuid, p_project uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN EXISTS (SELECT 1 FROM labor_allocations a WHERE a.staff_id = p_staff AND a.project_id = p_project AND a.status = 'active') THEN 'request'
    WHEN EXISTS (SELECT 1 FROM labour_day_workers w JOIN labour_days d ON d.id = w.day_id
                  WHERE w.staff_id = p_staff AND d.work_date BETWEEN addis_today() - 14 AND addis_today()
                    AND (d.project_id = p_project
                         OR EXISTS (SELECT 1 FROM labour_day_allocations l WHERE l.day_id = d.id AND l.staff_id = p_staff AND l.project_id = p_project))) THEN 'day_sheet'
  END
$$;

-- The casual workers who can join a work order on this project straight away.
CREATE OR REPLACE FUNCTION public.project_casuals(p_project uuid)
RETURNS TABLE (staff_id uuid, name text, trade text, via text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT s.id, btrim(s.employee_name), s.trade_tag, x.via
    FROM staff s CROSS JOIN LATERAL (SELECT casual_on_project(s.id, p_project) AS via) x
   WHERE auth.uid() IS NOT NULL AND s.employment_type = 'tier_2_casual' AND COALESCE(s.status, 'active') = 'active'
     AND s.termination_date IS NULL AND x.via IS NOT NULL
   ORDER BY 2
$$;

CREATE OR REPLACE FUNCTION public.enforce_wo_crew_allocation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $function$
DECLARE v_type text; v_name text;
BEGIN
  SELECT employment_type, btrim(employee_name) INTO v_type, v_name FROM staff WHERE id = NEW.staff_id;
  IF v_type = 'tier_2_casual' AND casual_on_project(NEW.staff_id, (SELECT project_id FROM work_orders WHERE id = NEW.work_order_id)) IS NULL THEN
    RAISE EXCEPTION '% is a casual worker who is not on this project yet. Ask for them with a labour request first.', v_name;
  END IF;
  RETURN NEW;
END $function$;

REVOKE ALL ON FUNCTION public.casual_on_project(uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.project_casuals(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.project_casuals(uuid) TO authenticated;
