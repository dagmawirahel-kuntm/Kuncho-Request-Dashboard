-- 628 — Executive View: refresh on its own, and one rule for "paid out"
--
-- 1. One rule for money that has left the company. A bill is paid out once
--    its payment_state is paid, advance or sent (or the old payment_status
--    flag is on). Before this, the Executive View and the dashboards read
--    only payment_status, so 285 advances and 154 sent payments still
--    counted as owed to vendors, and the monthly spend skipped them.
--      * Still owed  = approved, not paid out, not void, not archived,
--                      less any part already paid (paid_to_date_etb).
--      * Paid out on = bank_date, else paid_date, else when its state changed.
--    Used by: AP outstanding and monthly spend (Executive View), vendor unpaid
--    per project (project cards and health), and v_expense_pending_totals
--    (General Dashboard, My home, Company Overview).
-- 2. The Executive View refreshes every hour (pg_cron). It had no schedule,
--    so it only moved when someone pressed Refresh now (last: Dec 12).
--
-- A materialized view can't be replaced in place, so the three that change
-- (project summary, AP, cash runway) are dropped and made again, with the
-- margin leaderboard (built on the project summary) and the four v_exec_*
-- views that read them. Grants match 357/359: the MVs are closed to app
-- users, the views are read-only for signed-in users and filter by
-- is_exec_viewer().

SET search_path TO public;

-- ── 0. The rule, in one place ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.expense_is_paid_out(p_state text, p_status boolean)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(p_status, false) OR COALESCE(p_state, 'unpaid') IN ('paid', 'advance', 'sent')
$$;
COMMENT ON FUNCTION public.expense_is_paid_out(text, boolean) IS
  'Money has left the company for this bill: paid, advance or sent (628).';

-- ── 1. Drop what changes, dependents first ──────────────────────────────
DROP VIEW IF EXISTS public.v_exec_margin_leaderboard;
DROP VIEW IF EXISTS public.v_exec_project_summary;
DROP VIEW IF EXISTS public.v_exec_ap_aging;
DROP VIEW IF EXISTS public.v_exec_cash_runway;
DROP MATERIALIZED VIEW IF EXISTS public.mv_exec_gadget_margin_leaderboard;
DROP MATERIALIZED VIEW IF EXISTS public.mv_project_exec_summary;
DROP MATERIALIZED VIEW IF EXISTS public.mv_exec_gadget_ap_aging;
DROP MATERIALIZED VIEW IF EXISTS public.mv_exec_gadget_cash_runway;

-- ── 2. Project summary (only vendor_ap changes) ─────────────────────────
CREATE MATERIALIZED VIEW public.mv_project_exec_summary AS
WITH proj AS (
  SELECT p.id AS project_id, p.project_name, p.stage, p.contract_value AS contract_value_etb,
         p.project_manager_id AS assigned_pm_staff_id, p.client_id, p.updated_at
  FROM projects p
  WHERE p.active_for_year
), budget AS (
  SELECT s.project_id,
         COALESCE(s.total_budget, 0::numeric) AS budget_total,
         COALESCE(s.total_committed_with_labor, 0::numeric) AS committed_total,
         COALESCE(s.total_actual_with_labor, 0::numeric) AS actual_total
  FROM v_project_budget_summary s
), client_ar AS (
  SELECT s.project_id,
         sum(COALESCE(s.amount, 0::numeric)) AS client_outstanding_total,
         max(GREATEST(0, (EXTRACT(epoch FROM now() - COALESCE(s.date::timestamptz, s.created_at)) / 86400.0)::integer)) AS client_outstanding_oldest_days
  FROM sales s
  WHERE s.payment_date IS NULL
    AND s.approval_status = ANY (ARRAY['manager_approved'::sale_approval_status, 'finance_approved'::sale_approval_status])
    AND NOT COALESCE(s.is_archived, false) AND s.project_id IS NOT NULL
  GROUP BY s.project_id
), client_totals AS (
  SELECT s.project_id,
         sum(COALESCE(s.amount, 0::numeric)) FILTER (WHERE s.approval_status = ANY (ARRAY['manager_approved'::sale_approval_status, 'finance_approved'::sale_approval_status])) AS client_invoiced_total,
         sum(COALESCE(s.amount, 0::numeric)) FILTER (WHERE s.payment_date IS NOT NULL) AS client_paid_total
  FROM sales s
  WHERE s.project_id IS NOT NULL
  GROUP BY s.project_id
), vendor_ap AS (
  -- 628: approved and not paid out yet (advances and sent payments are paid out)
  SELECT e.project_id,
         sum(GREATEST(COALESCE(e.amount_etb, 0::numeric) - COALESCE(e.paid_to_date_etb, 0::numeric), 0::numeric)) AS vendor_approved_unpaid_total,
         max(GREATEST(0, (EXTRACT(epoch FROM now() - COALESCE(e.date::timestamptz, e.created_at)) / 86400.0)::integer)) AS vendor_approved_unpaid_oldest_days
  FROM expenses e
  WHERE NOT public.expense_is_paid_out(e.payment_state, e.payment_status)
    AND COALESCE(e.payment_state, 'unpaid') <> 'void'
    AND e.approval_status = ANY (ARRAY['manager_approved'::expense_approval_status, 'finance_approved'::expense_approval_status])
    AND NOT COALESCE(e.is_archived, false) AND e.project_id IS NOT NULL
  GROUP BY e.project_id
), hse AS (
  SELECT hi.project_id,
         count(*) FILTER (WHERE hi.incident_date >= (now() - '7 days'::interval)::date) AS hse_incidents_last_7d,
         count(*) FILTER (WHERE hi.incident_date >= (now() - '30 days'::interval)::date) AS hse_incidents_last_30d
  FROM hse_incidents hi
  WHERE hi.project_id IS NOT NULL
  GROUP BY hi.project_id
), wo AS (
  SELECT w.project_id,
         count(*) FILTER (WHERE lower(COALESCE(w.status, ''::text)) <> 'completed'::text) AS open_work_orders,
         count(*) FILTER (WHERE lower(COALESCE(w.status, ''::text)) <> 'completed'::text AND w.target_completion_date < CURRENT_DATE) AS overdue_work_orders
  FROM work_orders w
  WHERE w.project_id IS NOT NULL
  GROUP BY w.project_id
), phys AS (
  SELECT pp.project_id, pp.physical_progress_pct FROM v_project_physical_progress pp
), combined AS (
  SELECT p.project_id, p.project_name, p.stage, p.contract_value_etb, p.assigned_pm_staff_id,
         pm.employee_name AS pm_name, p.client_id, c.client_name,
         p.updated_at AS last_activity_at,
         GREATEST(0, (EXTRACT(epoch FROM now() - p.updated_at) / 86400.0)::integer) AS days_since_last_activity,
         NULL::integer AS days_in_stage,
         NULL::timestamptz AS stage_entered_at,
         COALESCE(b.budget_total, 0::numeric) AS budget_total,
         COALESCE(b.committed_total, 0::numeric) AS committed_total,
         COALESCE(b.actual_total, 0::numeric) AS actual_total,
         GREATEST(COALESCE(b.budget_total, 0::numeric) - COALESCE(b.actual_total, 0::numeric) - COALESCE(b.committed_total, 0::numeric), 0::numeric) AS remaining_budget,
         CASE WHEN COALESCE(b.budget_total, 0::numeric) > 0::numeric
              THEN round((COALESCE(b.actual_total, 0::numeric) + COALESCE(b.committed_total, 0::numeric)) / b.budget_total * 100::numeric, 1)
              ELSE NULL::numeric END AS budget_utilization_pct,
         COALESCE(ct.client_invoiced_total, 0::numeric) AS client_invoiced_total,
         COALESCE(ct.client_paid_total, 0::numeric) AS client_paid_total,
         COALESCE(ar.client_outstanding_total, 0::numeric) AS client_outstanding_total,
         ar.client_outstanding_oldest_days,
         COALESCE(ap.vendor_approved_unpaid_total, 0::numeric) AS vendor_approved_unpaid_total,
         ap.vendor_approved_unpaid_oldest_days,
         COALESCE(p.contract_value_etb, 0::numeric) - (COALESCE(b.actual_total, 0::numeric) + COALESCE(b.committed_total, 0::numeric)) AS projected_margin_etb,
         CASE WHEN COALESCE(p.contract_value_etb, 0::numeric) > 0::numeric
              THEN round((COALESCE(p.contract_value_etb, 0::numeric) - (COALESCE(b.actual_total, 0::numeric) + COALESCE(b.committed_total, 0::numeric))) / p.contract_value_etb * 100::numeric, 1)
              ELSE NULL::numeric END AS projected_margin_pct,
         phys.physical_progress_pct,
         COALESCE(h.hse_incidents_last_7d, 0::bigint) AS hse_incidents_last_7d,
         COALESCE(h.hse_incidents_last_30d, 0::bigint) AS hse_incidents_last_30d,
         COALESCE(wo.open_work_orders, 0::bigint) AS open_work_orders,
         COALESCE(wo.overdue_work_orders, 0::bigint) AS overdue_work_orders
  FROM proj p
  LEFT JOIN budget b ON b.project_id = p.project_id
  LEFT JOIN client_ar ar ON ar.project_id = p.project_id
  LEFT JOIN client_totals ct ON ct.project_id = p.project_id
  LEFT JOIN vendor_ap ap ON ap.project_id = p.project_id
  LEFT JOIN hse h ON h.project_id = p.project_id
  LEFT JOIN wo ON wo.project_id = p.project_id
  LEFT JOIN staff pm ON pm.id = p.assigned_pm_staff_id
  LEFT JOIN clients c ON c.id = p.client_id
  LEFT JOIN phys ON phys.project_id = p.project_id
), lights AS (
  SELECT c.*,
    array_remove(ARRAY[
      CASE WHEN c.actual_total > c.budget_total AND c.budget_total > 0::numeric THEN 'Budget overrun'::text ELSE NULL::text END,
      CASE WHEN c.client_outstanding_oldest_days > 60 THEN 'Client invoice '::text || c.client_outstanding_oldest_days || ' days overdue'::text ELSE NULL::text END,
      CASE WHEN c.vendor_approved_unpaid_oldest_days > 45 THEN 'Vendor unpaid '::text || c.vendor_approved_unpaid_oldest_days || ' days'::text ELSE NULL::text END,
      CASE WHEN c.hse_incidents_last_7d > 0 THEN 'HSE incident last week'::text ELSE NULL::text END,
      CASE WHEN c.days_since_last_activity > 14 THEN 'No activity for '::text || c.days_since_last_activity || ' days'::text ELSE NULL::text END
    ], NULL::text) AS red_reasons,
    array_remove(ARRAY[
      CASE WHEN c.budget_utilization_pct > 85::numeric AND c.budget_utilization_pct <= 100::numeric THEN 'Budget at '::text || c.budget_utilization_pct || '%'::text ELSE NULL::text END,
      CASE WHEN c.client_outstanding_oldest_days >= 30 AND c.client_outstanding_oldest_days <= 60 THEN 'Client invoice aging ('::text || c.client_outstanding_oldest_days || 'd)'::text ELSE NULL::text END,
      CASE WHEN c.vendor_approved_unpaid_oldest_days >= 30 AND c.vendor_approved_unpaid_oldest_days <= 45 THEN 'Vendor unpaid '::text || c.vendor_approved_unpaid_oldest_days || ' days'::text ELSE NULL::text END,
      CASE WHEN c.days_since_last_activity >= 7 AND c.days_since_last_activity <= 14 THEN 'Quiet for '::text || c.days_since_last_activity || ' days'::text ELSE NULL::text END
    ], NULL::text) AS yellow_reasons
  FROM combined c
)
SELECT project_id, project_name, stage, stage_entered_at, days_in_stage, assigned_pm_staff_id, pm_name,
       client_id, client_name, last_activity_at, days_since_last_activity, contract_value_etb,
       budget_total, committed_total, actual_total, remaining_budget, budget_utilization_pct,
       client_invoiced_total, client_paid_total, client_outstanding_total, client_outstanding_oldest_days,
       vendor_approved_unpaid_total, vendor_approved_unpaid_oldest_days, projected_margin_etb,
       projected_margin_pct, physical_progress_pct, hse_incidents_last_7d, hse_incidents_last_30d,
       open_work_orders, overdue_work_orders,
       CASE WHEN cardinality(red_reasons) > 0 THEN 'red'::text
            WHEN cardinality(yellow_reasons) > 0 THEN 'yellow'::text
            ELSE 'green'::text END AS health_status,
       CASE WHEN cardinality(red_reasons) > 0 THEN red_reasons
            WHEN cardinality(yellow_reasons) > 0 THEN yellow_reasons
            ELSE ARRAY[]::text[] END AS health_reasons,
       now() AS refreshed_at
FROM lights l;

CREATE UNIQUE INDEX idx_mv_project_exec_summary_pk ON public.mv_project_exec_summary (project_id);
CREATE INDEX idx_mv_project_exec_summary_health ON public.mv_project_exec_summary (health_status);

-- ── 3. AP outstanding: approved, not paid out yet ───────────────────────
CREATE MATERIALIZED VIEW public.mv_exec_gadget_ap_aging AS
WITH ap AS (
  SELECT e.vendor_id,
         GREATEST(COALESCE(e.amount_etb, 0::numeric) - COALESCE(e.paid_to_date_etb, 0::numeric), 0::numeric) AS amount,
         GREATEST(0, (EXTRACT(epoch FROM now() - COALESCE(e.date::timestamptz, e.created_at)) / 86400.0)::integer) AS days_old,
         v.vendor_name
  FROM expenses e
  LEFT JOIN vendors v ON v.id = e.vendor_id
  WHERE NOT public.expense_is_paid_out(e.payment_state, e.payment_status)
    AND COALESCE(e.payment_state, 'unpaid') <> 'void'
    AND e.approval_status = ANY (ARRAY['manager_approved'::expense_approval_status, 'finance_approved'::expense_approval_status])
    AND NOT COALESCE(e.is_archived, false)
), buckets AS (
  SELECT count(*) FILTER (WHERE ap.days_old BETWEEN 0 AND 30) AS bucket_0_30_count,
         COALESCE(sum(ap.amount) FILTER (WHERE ap.days_old BETWEEN 0 AND 30), 0::numeric) AS bucket_0_30_total,
         count(*) FILTER (WHERE ap.days_old BETWEEN 31 AND 60) AS bucket_31_60_count,
         COALESCE(sum(ap.amount) FILTER (WHERE ap.days_old BETWEEN 31 AND 60), 0::numeric) AS bucket_31_60_total,
         count(*) FILTER (WHERE ap.days_old BETWEEN 61 AND 90) AS bucket_61_90_count,
         COALESCE(sum(ap.amount) FILTER (WHERE ap.days_old BETWEEN 61 AND 90), 0::numeric) AS bucket_61_90_total,
         count(*) FILTER (WHERE ap.days_old > 90) AS bucket_90_plus_count,
         COALESCE(sum(ap.amount) FILTER (WHERE ap.days_old > 90), 0::numeric) AS bucket_90_plus_total,
         COALESCE(sum(ap.amount), 0::numeric) AS total_ap,
         COALESCE(max(ap.days_old), 0) AS oldest_days,
         (SELECT jsonb_agg(jsonb_build_object('vendor_id', t.vendor_id, 'vendor_name', t.vendor_name, 'outstanding_total', t.total, 'oldest_days', t.oldest))
            FROM (SELECT ap_1.vendor_id, max(ap_1.vendor_name) AS vendor_name, sum(ap_1.amount) AS total, max(ap_1.days_old) AS oldest
                    FROM ap ap_1 GROUP BY ap_1.vendor_id ORDER BY sum(ap_1.amount) DESC LIMIT 5) t) AS top_5_offenders
  FROM ap
)
SELECT 1 AS singleton_id, bucket_0_30_count, bucket_0_30_total, bucket_31_60_count, bucket_31_60_total,
       bucket_61_90_count, bucket_61_90_total, bucket_90_plus_count, bucket_90_plus_total,
       total_ap, oldest_days, top_5_offenders, now() AS refreshed_at
FROM buckets;

CREATE UNIQUE INDEX idx_mv_ap_aging_pk ON public.mv_exec_gadget_ap_aging (singleton_id);

-- ── 4. Cash runway: spend counts every bill paid out ────────────────────
-- Cash on hand is unchanged here (it still reads only cash/bank/petty_cash
-- account types).
CREATE MATERIALIZED VIEW public.mv_exec_gadget_cash_runway AS
WITH cash AS (
  SELECT COALESCE(sum(v_account_balances.balance), 0::numeric) AS cash_on_hand_etb
  FROM v_account_balances
  WHERE lower(COALESCE(v_account_balances.type, ''::text)) = ANY (ARRAY['cash'::text, 'bank'::text, 'petty_cash'::text])
    AND lower(COALESCE(v_account_balances.status, 'active'::text)) = 'active'::text
), out AS (
  SELECT e.amount_etb, COALESCE(e.bank_date, e.paid_date::date, e.payment_state_changed_at::date) AS paid_on
  FROM expenses e
  WHERE public.expense_is_paid_out(e.payment_state, e.payment_status)
    AND NOT COALESCE(e.is_archived, false)
), burn AS (
  SELECT COALESCE(sum(out.amount_etb) / 3.0, 0::numeric) AS monthly_burn_rate_etb
  FROM out WHERE out.paid_on >= (now() - '3 mons'::interval)::date
), prior_burn AS (
  SELECT COALESCE(sum(out.amount_etb) / 3.0, 0::numeric) AS prior_monthly_burn_rate_etb
  FROM out WHERE out.paid_on >= (now() - '6 mons'::interval)::date AND out.paid_on < (now() - '3 mons'::interval)::date
)
SELECT 1 AS singleton_id,
       cash.cash_on_hand_etb,
       burn.monthly_burn_rate_etb,
       CASE WHEN burn.monthly_burn_rate_etb > 0::numeric THEN round(cash.cash_on_hand_etb / burn.monthly_burn_rate_etb, 1) ELSE NULL::numeric END AS runway_months,
       CASE WHEN prior_burn.prior_monthly_burn_rate_etb > 0::numeric
            THEN round((burn.monthly_burn_rate_etb - prior_burn.prior_monthly_burn_rate_etb) / prior_burn.prior_monthly_burn_rate_etb * 100::numeric, 1)
            ELSE NULL::numeric END AS burn_trend_pct,
       now() AS refreshed_at
FROM cash, burn, prior_burn;

CREATE UNIQUE INDEX idx_mv_cash_runway_pk ON public.mv_exec_gadget_cash_runway (singleton_id);

-- ── 5. Margin leaderboard (unchanged, rebuilt on the new summary) ───────
CREATE MATERIALIZED VIEW public.mv_exec_gadget_margin_leaderboard AS
WITH scored AS (
  SELECT project_id, project_name, contract_value_etb, projected_margin_etb, projected_margin_pct, health_status
  FROM mv_project_exec_summary
  WHERE projected_margin_pct IS NOT NULL AND days_since_last_activity < 365
), top5 AS (
  SELECT scored.*, 'top'::text AS side, row_number() OVER (ORDER BY projected_margin_pct DESC) AS rank FROM scored
), bot5 AS (
  SELECT scored.*, 'bottom'::text AS side, row_number() OVER (ORDER BY projected_margin_pct) AS rank FROM scored
)
SELECT project_id, project_name, contract_value_etb, projected_margin_etb, projected_margin_pct, health_status, side, rank FROM top5 WHERE rank <= 5
UNION ALL
SELECT project_id, project_name, contract_value_etb, projected_margin_etb, projected_margin_pct, health_status, side, rank FROM bot5 WHERE rank <= 5;

CREATE UNIQUE INDEX idx_mv_margin_pk ON public.mv_exec_gadget_margin_leaderboard (side, rank);

-- ── 6. The role-checked views, as in 357 ────────────────────────────────
CREATE VIEW public.v_exec_project_summary    AS SELECT * FROM mv_project_exec_summary           WHERE is_exec_viewer();
CREATE VIEW public.v_exec_cash_runway        AS SELECT * FROM mv_exec_gadget_cash_runway        WHERE is_exec_viewer();
CREATE VIEW public.v_exec_ap_aging           AS SELECT * FROM mv_exec_gadget_ap_aging           WHERE is_exec_viewer();
CREATE VIEW public.v_exec_margin_leaderboard AS SELECT * FROM mv_exec_gadget_margin_leaderboard WHERE is_exec_viewer();

-- MVs closed to app users (359); views read-only for signed-in users (357).
REVOKE ALL ON public.mv_project_exec_summary, public.mv_exec_gadget_ap_aging,
  public.mv_exec_gadget_cash_runway, public.mv_exec_gadget_margin_leaderboard FROM anon, authenticated;
REVOKE ALL ON public.v_exec_project_summary, public.v_exec_cash_runway,
  public.v_exec_ap_aging, public.v_exec_margin_leaderboard FROM anon, authenticated;
GRANT SELECT ON public.v_exec_project_summary, public.v_exec_cash_runway,
  public.v_exec_ap_aging, public.v_exec_margin_leaderboard TO authenticated;

-- ── 7. Pending expenses on the dashboards: not paid out, not void ───────
CREATE OR REPLACE VIEW public.v_expense_pending_totals
WITH (security_invoker = true) AS
SELECT count(*) AS pending_count,
       COALESCE(sum(GREATEST(COALESCE(amount_etb, 0) - COALESCE(paid_to_date_etb, 0), 0)), 0) AS pending_total_etb
FROM public.expenses
WHERE NOT public.expense_is_paid_out(payment_state, payment_status)
  AND COALESCE(payment_state, 'unpaid') <> 'void'
  AND NOT COALESCE(is_archived, false);

REVOKE ALL ON public.v_expense_pending_totals FROM anon;
GRANT SELECT ON public.v_expense_pending_totals TO authenticated;

-- ── 8. Refresh every hour, and once now ─────────────────────────────────
DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname = 'kuncho-exec-dashboard-refresh';
END $$;
SELECT cron.schedule('kuncho-exec-dashboard-refresh', '7 * * * *', 'SELECT public.refresh_exec_dashboard()');

SELECT public.refresh_exec_dashboard();
