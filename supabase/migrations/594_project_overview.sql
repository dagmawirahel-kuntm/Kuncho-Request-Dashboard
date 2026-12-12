-- 594: one row per project for the redesigned Projects list and project page.
--
-- How projects actually run (Dec 2026): stage, health, progress and handover
-- are set on 0–1 of 102 projects, most have no budget and many no contract
-- value, while spending, labour, transport and client money are recorded
-- every day. So the pages lead with what is recorded:
--
--   value     contract value, else the live proforma, else what was invoiced
--   spent     every expense that isn't rejected, void or archived
--   paid      what has gone out of it
--   billed    invoices plus payment requests not yet invoiced
--   received  what the client paid (plus tax they withheld)
--   waiting   expenses to approve, expenses approved and not paid,
--             purchase requests to approve, VOs not agreed
--   status    worked out, not picked: quoting, starting, running,
--             wrapping_up, quiet, closed
--
-- security_invoker: each person sees the numbers their own access allows
-- (invoices and payment requests are finance's, so a PM's billed is empty,
-- and the pages don't show those columns to them).

CREATE OR REPLACE VIEW public.v_project_overview WITH (security_invoker = true) AS
WITH e AS (
  SELECT x.project_id,
         sum(x.amount_etb) AS spent,
         sum(CASE WHEN x.payment_state = 'paid' THEN x.amount_etb
                  ELSE LEAST(COALESCE(x.paid_to_date_etb, 0), x.amount_etb) END) AS paid,
         count(*) FILTER (WHERE x.approval_status = 'pending') AS to_approve_n,
         COALESCE(sum(x.amount_etb) FILTER (WHERE x.approval_status = 'pending'), 0) AS to_approve_amount,
         count(*) FILTER (WHERE x.approval_status <> 'pending' AND x.payment_state IN ('approved_to_pay', 'sent')) AS to_pay_n,
         COALESCE(sum(x.amount_etb - COALESCE(x.paid_to_date_etb, 0))
           FILTER (WHERE x.approval_status <> 'pending' AND x.payment_state IN ('approved_to_pay', 'sent')), 0) AS to_pay_amount,
         max(x.created_at) AS last_at
    FROM expenses x
   WHERE x.project_id IS NOT NULL AND NOT COALESCE(x.is_archived, false)
     AND x.approval_status <> 'rejected' AND x.payment_state IS DISTINCT FROM 'void'
   GROUP BY x.project_id
), o AS (
  -- A purchase request waits while any of its items isn't bought yet (the
  -- request's own approval_status is not used: every one reads pending).
  SELECT o.project_id,
         count(*) FILTER (WHERE NOT COALESCE(o.is_archived, false) AND o.approval_status <> 'rejected'
           AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.status = 'pending')) AS pr_pending_n,
         max(o.created_at) AS last_at
    FROM orders o WHERE o.project_id IS NOT NULL GROUP BY o.project_id
), t AS (
  SELECT project_id, max(created_at) AS last_at FROM transportation_requests WHERE project_id IS NOT NULL GROUP BY project_id
), l AS (
  SELECT project_id, max(created_at) AS last_at, count(*) FILTER (WHERE status = 'open') AS labour_open_n
    FROM labour_days WHERE project_id IS NOT NULL GROUP BY project_id
), s AS (
  SELECT project_id,
         sum(amount) AS invoiced,
         sum(COALESCE(amount_received, 0) + COALESCE(withheld_by_client, 0)) AS received,
         count(*) FILTER (WHERE sales_status <> 'Paid') AS unpaid_n,
         max(created_at) AS last_at
    FROM sales WHERE project_id IS NOT NULL AND NOT COALESCE(is_archived, false) GROUP BY project_id
), r AS (
  SELECT project_id,
         COALESCE(sum(amount) FILTER (WHERE status = 'issued'), 0) AS requested_open,
         count(*) FILTER (WHERE status = 'issued') AS requested_open_n,
         max(created_at) AS last_at
    FROM client_payment_requests WHERE project_id IS NOT NULL GROUP BY project_id
), c AS (
  SELECT project_id, sum(contract_value) AS total, max(completion_date) AS completion_date, min(signed_date) AS signed_date
    FROM contracts WHERE project_id IS NOT NULL AND status <> 'terminated' GROUP BY project_id
), pf AS (
  SELECT DISTINCT ON (project_id) project_id, total, proforma_number
    FROM proformas
   WHERE project_id IS NOT NULL AND status NOT IN ('superseded', 'declined')
   ORDER BY project_id, (status IN ('accepted', 'converted')) DESC, date DESC NULLS LAST, created_at DESC
), vo AS (
  SELECT project_id,
         count(*) FILTER (WHERE status IN ('awaiting_exec', 'ready', 'sent')) AS vo_open_n,
         COALESCE(sum(total) FILTER (WHERE status IN ('awaiting_exec', 'ready', 'sent')), 0) AS vo_open_total,
         max(created_at) AS last_at
    FROM variation_orders GROUP BY project_id
), b AS (
  SELECT pb.project_id, pb.version, sum(pb.budgeted_amount) AS total
    FROM project_budgets pb GROUP BY pb.project_id, pb.version
), base AS (
  SELECT p.id AS project_id, p.project_name, p.department, p.client_id, cl.client_name,
         p.project_manager_id, st.employee_name AS pm_name, loc.location_name,
         p.is_internal, p.own_work, p.active_for_year, p.costing_closed_at, p.delivered_at, p.created_at,
         p.target_handover_date, p.budget_baseline_locked_at,
         COALESCE(p.target_handover_date, c.completion_date) AS handover_date,
         c.signed_date AS contract_signed_on,
         COALESCE(p.contract_value, c.total) AS contract_value,
         pf.total AS proforma_total, pf.proforma_number,
         COALESCE(e.spent, 0) AS spent, COALESCE(e.paid, 0) AS paid,
         COALESCE(e.to_approve_n, 0) AS to_approve_n, COALESCE(e.to_approve_amount, 0) AS to_approve_amount,
         COALESCE(e.to_pay_n, 0) AS to_pay_n, COALESCE(e.to_pay_amount, 0) AS to_pay_amount,
         COALESCE(o.pr_pending_n, 0) AS pr_pending_n,
         COALESCE(l.labour_open_n, 0) AS labour_open_n,
         COALESCE(s.invoiced, 0) AS invoiced, COALESCE(s.received, 0) AS received, COALESCE(s.unpaid_n, 0) AS unpaid_invoices_n,
         COALESCE(r.requested_open, 0) AS requested_open, COALESCE(r.requested_open_n, 0) AS requested_open_n,
         COALESCE(vo.vo_open_n, 0) AS vo_open_n, COALESCE(vo.vo_open_total, 0) AS vo_open_total,
         b.total AS budget_total,
         GREATEST(e.last_at, o.last_at, t.last_at, l.last_at, s.last_at, r.last_at, vo.last_at) AS last_activity_at
    FROM projects p
    LEFT JOIN clients cl ON cl.id = p.client_id
    LEFT JOIN staff st ON st.id = p.project_manager_id
    LEFT JOIN locations loc ON loc.id = p.location_id
    LEFT JOIN e ON e.project_id = p.id
    LEFT JOIN o ON o.project_id = p.id
    LEFT JOIN t ON t.project_id = p.id
    LEFT JOIN l ON l.project_id = p.id
    LEFT JOIN s ON s.project_id = p.id
    LEFT JOIN r ON r.project_id = p.id
    LEFT JOIN c ON c.project_id = p.id
    LEFT JOIN pf ON pf.project_id = p.id
    LEFT JOIN vo ON vo.project_id = p.id
    LEFT JOIN b ON b.project_id = p.id AND b.version = p.budget_version
)
SELECT base.*,
       COALESCE(contract_value, proforma_total, NULLIF(invoiced, 0)) AS value,
       CASE WHEN contract_value IS NOT NULL THEN 'contract'
            WHEN proforma_total IS NOT NULL THEN 'proforma'
            WHEN invoiced > 0 THEN 'invoiced' END AS value_source,
       invoiced + requested_open AS billed,
       CASE
         WHEN costing_closed_at IS NOT NULL THEN 'closed'
         WHEN spent = 0 THEN
           CASE WHEN contract_value IS NOT NULL OR invoiced > 0 OR requested_open > 0 THEN 'starting'
                WHEN proforma_total IS NOT NULL THEN 'quoting'
                WHEN created_at > now() - interval '30 days' THEN 'starting'
                ELSE 'quiet' END
         WHEN (COALESCE(contract_value, proforma_total) > 0 AND invoiced >= 0.9 * COALESCE(contract_value, proforma_total))
              OR handover_date < current_date THEN 'wrapping_up'
         WHEN last_activity_at > now() - interval '30 days' THEN 'running'
         ELSE 'quiet'
       END AS status
  FROM base;

GRANT SELECT ON public.v_project_overview TO authenticated;

-- What one project is waiting on, for its Today tab. Security invoker: each
-- part is what the person may see.
CREATE OR REPLACE FUNCTION public.project_today(p_project uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'to_approve', (SELECT jsonb_build_object('n', count(*), 'amount', COALESCE(sum(amount_etb), 0), 'oldest', min(date),
                     'examples', COALESCE((SELECT jsonb_agg(d) FROM (SELECT DISTINCT btrim(item_service_description) d FROM expenses
                        WHERE project_id = p_project AND approval_status = 'pending' AND NOT COALESCE(is_archived, false)
                          AND payment_state IS DISTINCT FROM 'void' AND item_service_description IS NOT NULL LIMIT 4) q), '[]'::jsonb))
                     FROM expenses WHERE project_id = p_project AND approval_status = 'pending'
                      AND NOT COALESCE(is_archived, false) AND payment_state IS DISTINCT FROM 'void'),
    'to_pay', (SELECT jsonb_build_object('n', count(*), 'amount', COALESCE(sum(amount_etb - COALESCE(paid_to_date_etb, 0)), 0), 'oldest', min(date),
                 'examples', COALESCE((SELECT jsonb_agg(d) FROM (SELECT btrim(item_service_description) d FROM expenses
                    WHERE project_id = p_project AND approval_status <> 'pending' AND approval_status <> 'rejected'
                      AND payment_state IN ('approved_to_pay', 'sent') AND NOT COALESCE(is_archived, false)
                    ORDER BY amount_etb DESC LIMIT 4) q), '[]'::jsonb))
                 FROM expenses WHERE project_id = p_project AND approval_status <> 'pending' AND approval_status <> 'rejected'
                  AND payment_state IN ('approved_to_pay', 'sent') AND NOT COALESCE(is_archived, false)),
    'orders_pending', (SELECT jsonb_build_object('n', count(*), 'first', min(COALESCE(o.order_date, o.created_at::date)), 'last', max(COALESCE(o.order_date, o.created_at::date)))
                         FROM orders o WHERE o.project_id = p_project AND NOT COALESCE(o.is_archived, false) AND o.approval_status <> 'rejected'
                          AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.status = 'pending')),
    'labour_open', (SELECT jsonb_build_object('n', count(*), 'first', min(work_date)) FROM labour_days WHERE project_id = p_project AND status = 'open'),
    'vos', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'code', vo_code, 'title', title, 'total', total, 'status', status) ORDER BY vo_number)
                       FROM v_variation_orders WHERE project_id = p_project AND status IN ('awaiting_exec', 'ready', 'sent')), '[]'::jsonb),
    'requests', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'client_id', client_id, 'number', request_number, 'kind', kind, 'amount', amount, 'date', request_date) ORDER BY request_date)
                           FROM client_payment_requests WHERE project_id = p_project AND status = 'issued'), '[]'::jsonb),
    'invoices', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', id, 'number', invoice_number, 'amount', amount,
                              'received', COALESCE(amount_received, 0) + COALESCE(withheld_by_client, 0), 'due', due_date) ORDER BY due_date NULLS LAST)
                           FROM sales WHERE project_id = p_project AND sales_status <> 'Paid' AND NOT COALESCE(is_archived, false)), '[]'::jsonb),
    'budget_variations', (SELECT count(*) FROM budget_variations WHERE project_id = p_project AND status = 'pending')
  )
$$;
GRANT EXECUTE ON FUNCTION public.project_today(uuid) TO authenticated;

-- What happened on one project since a date, newest first, for the
-- "Last 7 days" list. Security invoker, like the rest.
CREATE OR REPLACE FUNCTION public.project_week(p_project uuid, p_from date)
RETURNS TABLE (day date, kind text, ref_id uuid, title text, amount numeric, state text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT * FROM (
    SELECT x.date, 'expense', x.id, COALESCE(NULLIF(btrim(x.item_service_description), ''), x.expense_code, 'Expense')
             || COALESCE(' · ' || NULLIF(btrim(x.vendors_name), ''), ''),
           x.amount_etb,
           CASE WHEN x.approval_status = 'pending' THEN 'waiting approval'
                WHEN x.payment_state = 'paid' THEN 'paid'
                WHEN x.payment_state IN ('approved_to_pay', 'sent') THEN 'approved, to pay'
                ELSE x.payment_state::text END
      FROM expenses x
     WHERE x.project_id = p_project AND x.date >= p_from AND NOT COALESCE(x.is_archived, false)
       AND x.approval_status <> 'rejected' AND x.payment_state IS DISTINCT FROM 'void'
    UNION ALL
    SELECT COALESCE(o.order_date, o.created_at::date), 'purchase_request', o.id,
           COALESCE(NULLIF(btrim(o.order_name), ''), o.request_code, 'Purchase request'), NULL,
           CASE WHEN o.approval_status = 'rejected' THEN 'rejected'
                WHEN EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.status = 'pending')
                 AND EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.status IN ('sourced', 'partially_sourced')) THEN 'partly bought'
                WHEN EXISTS (SELECT 1 FROM order_items oi WHERE oi.order_id = o.id AND oi.status = 'pending') THEN 'not bought yet'
                ELSE 'bought' END
      FROM orders o WHERE o.project_id = p_project AND COALESCE(o.order_date, o.created_at::date) >= p_from AND NOT COALESCE(o.is_archived, false)
    UNION ALL
    SELECT COALESCE(t.requested_date, t.created_at::date), 'trip', t.id,
           COALESCE(NULLIF(btrim(t.request_name), ''), 'Trip'), t.amount, t.job_status::text
      FROM transportation_requests t WHERE t.project_id = p_project AND COALESCE(t.requested_date, t.created_at::date) >= p_from
    UNION ALL
    SELECT ld.work_date, 'labour', ld.id, 'Labour sheet', NULL, ld.status::text
      FROM labour_days ld WHERE ld.project_id = p_project AND ld.work_date >= p_from
    UNION ALL
    SELECT r.request_date, 'payment_request', r.id, 'Payment request ' || r.request_number || ' (' || r.kind::text || ')', r.amount, r.status::text
      FROM client_payment_requests r WHERE r.project_id = p_project AND r.request_date >= p_from
    UNION ALL
    SELECT s.date, 'invoice', s.id, 'Invoice ' || COALESCE(s.invoice_number, ''), s.amount, s.sales_status::text
      FROM sales s WHERE s.project_id = p_project AND s.date >= p_from AND NOT COALESCE(s.is_archived, false)
    UNION ALL
    SELECT k.signed_date, 'contract', k.id, 'Contract ' || COALESCE(k.contract_no, '') || ' signed', k.contract_value, k.status::text
      FROM contracts k WHERE k.project_id = p_project AND k.signed_date >= p_from
    UNION ALL
    SELECT v.instructed_on, 'variation', v.id, v.vo_code || ' · ' || v.title, v.total, v.status::text
      FROM v_variation_orders v WHERE v.project_id = p_project AND v.instructed_on >= p_from
  ) q (day, kind, ref_id, title, amount, state)
  ORDER BY day DESC, kind
  LIMIT 300
$$;
GRANT EXECUTE ON FUNCTION public.project_week(uuid, date) TO authenticated;
