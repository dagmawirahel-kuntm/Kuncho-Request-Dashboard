-- 593c: the name of whoever filled an overtime sheet, for everyone who can
-- see the sheet (user profiles are otherwise private).
CREATE OR REPLACE FUNCTION ot_user_name(p_user uuid)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(NULLIF(btrim(full_name), ''), email) FROM user_profiles WHERE id = p_user
$$;
GRANT EXECUTE ON FUNCTION ot_user_name(uuid) TO authenticated;

CREATE OR REPLACE VIEW v_overtime_lines WITH (security_invoker = true) AS
SELECT l.*, s.ref, s.status AS sheet_status, s.sheet_date, s.filled_by, s.written_by_name,
       ot_user_name(s.filled_by) AS filled_by_name, st.employee_name, st.staff_type,
       btrim(p.project_name) AS project_name, pr.payroll_record
  FROM overtime_lines l
  JOIN overtime_sheets s ON s.id = l.sheet_id
  LEFT JOIN staff st ON st.id = l.staff_id
  LEFT JOIN projects p ON p.id = l.project_id
  LEFT JOIN payroll pr ON pr.id = l.payroll_id;
GRANT SELECT ON v_overtime_lines TO authenticated;
