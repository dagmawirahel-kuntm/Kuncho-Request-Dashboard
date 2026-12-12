-- 593g: a job's people list says how each person joined the crew (overtime
-- sheet, workshop day sheet, or from the start) and why, when given.
DO $$
DECLARE v text;
BEGIN
  SELECT pg_get_functiondef('work_order_people(uuid)'::regprocedure) INTO v;
  IF position('joined_via' IN v) = 0 THEN
    v := replace(v, '(array_agg(role_on_wo ORDER BY assigned_at DESC) FILTER (WHERE role_on_wo IS NOT NULL))[1] AS role',
      '(array_agg(role_on_wo ORDER BY assigned_at DESC) FILTER (WHERE role_on_wo IS NOT NULL))[1] AS role,
           (array_agg(joined_via ORDER BY assigned_at))[1] AS joined_via,
           (array_agg(join_reason ORDER BY assigned_at DESC) FILTER (WHERE join_reason IS NOT NULL))[1] AS join_reason');
    v := replace(v, '''on_crew'', COALESCE(crew.on_crew, false), ''since'', crew.since,',
      '''on_crew'', COALESCE(crew.on_crew, false), ''since'', crew.since, ''joined_via'', crew.joined_via, ''join_reason'', crew.join_reason,');
    IF position('crew.joined_via' IN v) = 0 THEN RAISE EXCEPTION 'work_order_people patch did not apply'; END IF;
    EXECUTE v;
  END IF;
END $$;
