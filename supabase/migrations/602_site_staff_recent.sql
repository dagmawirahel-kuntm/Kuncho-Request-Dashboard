-- Our own staff recorded on a project's site since a date (601), for the PM's
-- Excel week draft: their names are written into its Our staff on site block.
CREATE OR REPLACE FUNCTION public.site_staff_recent(p_project uuid, p_from date)
RETURNS TABLE (staff_id uuid, employee_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT DISTINCT s.id, s.employee_name
    FROM staff_attendance sa JOIN staff s ON s.id = sa.staff_id
   WHERE (manages_project(p_project) OR att_can_manage())
     AND sa.project_id = p_project AND sa.place = 'site' AND sa.work_date >= p_from
   ORDER BY s.employee_name
$$;
REVOKE ALL ON FUNCTION public.site_staff_recent(uuid, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.site_staff_recent(uuid, date) TO authenticated;
