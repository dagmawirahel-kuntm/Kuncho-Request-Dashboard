-- 629 — Make the hourly Executive View refresh actually run
--
-- 628 scheduled 'kuncho-exec-dashboard-refresh' (job 42, '7 * * * *') inside
-- its big migration transaction. The job row is there and active, but the
-- pg_cron scheduler never launched it: no run in cron.job_run_details and no
-- "cron job 42 starting" line in the database log since Dec 26 18:28 UTC,
-- while the two other ':07' jobs ran every hour. The likeliest cause is that
-- the scheduler never reloaded its job list for that row.
--
-- This drops the job and makes it again in a short transaction of its own,
-- at minute 37 so it doesn't share a minute with the other hourly jobs.
-- Nothing else changes.

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'kuncho-exec-dashboard-refresh';
SELECT cron.schedule('kuncho-exec-dashboard-refresh', '37 * * * *', 'SELECT public.refresh_exec_dashboard()');
