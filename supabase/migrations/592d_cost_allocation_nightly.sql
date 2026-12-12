-- 592d: bills dated in past months keep arriving, so the salary and overhead
-- spread re-runs every night (03:17 Addis) for the fiscal year so far.
DO $$
BEGIN
  PERFORM cron.unschedule('kuncho-cost-allocation-nightly')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'kuncho-cost-allocation-nightly');
  PERFORM cron.schedule('kuncho-cost-allocation-nightly', '17 0 * * *', 'SELECT public.rebuild_cost_allocation()');
END $$;

-- What the panel on the Overhead page shows: each project's share, this FY.
CREATE OR REPLACE FUNCTION project_overhead_share()
RETURNS TABLE (project_id uuid, project_name text, workshop numeric, office numeric, total numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT v.project_id, v.project_name,
         round(COALESCE(sum(v.amount) FILTER (WHERE v.pool = 'workshop'), 0), 2),
         round(COALESCE(sum(v.amount) FILTER (WHERE v.pool = 'office'), 0), 2),
         round(sum(v.amount), 2)
    FROM v_project_overhead v
   WHERE in_current_fy(v.entry_date)
     AND COALESCE(get_user_role()::text, '') IN ('admin', 'executive', 'finance', 'operations_manager')
   GROUP BY 1, 2
  HAVING sum(v.amount) <> 0
   ORDER BY 5 DESC
$$;
REVOKE ALL ON FUNCTION project_overhead_share() FROM public;
GRANT EXECUTE ON FUNCTION project_overhead_share() TO authenticated;
