-- The tick list of workers for overtime sheets and new workshop jobs.
-- PMs and operations managers can't read the staff table, so their list was
-- empty. This gives anyone who files overtime or keeps attendance the
-- names, roles and where people work (nothing else) for everyone on staff.
CREATE OR REPLACE FUNCTION public.ot_crew()
RETURNS TABLE (id uuid, employee_name text, role text, staff_type text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT s.id, s.employee_name, s.role::text, s.staff_type::text
    FROM staff s
   WHERE (can_file_overtime() OR att_can_manage())
     AND s.termination_date IS NULL
     AND (s.status IS NULL OR s.status::text ILIKE '%active%')
   ORDER BY s.employee_name
$$;
REVOKE ALL ON FUNCTION public.ot_crew() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.ot_crew() TO authenticated;
