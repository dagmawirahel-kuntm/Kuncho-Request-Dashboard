-- The labour pay desk: one page, several ways to look at the same pay.
-- The site × week board and the pipeline already have their reads
-- (labour_pay_weeks, labour_pay_pipeline). These five add the rest:
--
--   labour_desk_workers     each person's pay in a period — day work,
--                           overtime, piece work, advances — billed or not
--   labour_desk_attention   what is wrong or stuck, each with where to fix it
--   labour_desk_jobs        piece and fixed-price jobs: estimate, measured,
--                           billed, paid, and who is on the crew
--   labour_desk_cash        cash and transfer batches holding labour pay,
--                           with the payees and the payment request issued
--   labour_desk_attendance  one site's week, worker by day
--
-- All read only, and each shows only the sites the caller can see
-- (labour_project_can_see).

-- ── Each person's pay in a period ────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.labour_desk_workers(p_from date, p_to date)
 RETURNS TABLE(staff_id uuid, name text, verified boolean, held boolean, bank text, account_number text,
   source text, expense_id uuid, expense_code text, project_id uuid, project_name text, kind text,
   units numeric, unit_label text, rate numeric, gross numeric, ot_hours numeric, ot_amount numeric, advance numeric,
   period_start date, period_end date, status text,
   request_id uuid, request_code text, request_status text, batch_id uuid, batch_code text, prq_code text, prq_status text)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH bills AS (      -- pay sheets made into bills
    SELECT w.staff_id, 'bill'::text AS source, e.id AS expense_id, e.expense_code, e.project_id,
           CASE r.payment_basis WHEN 'per_volume' THEN 'piece' WHEN 'fixed_price' THEN 'fixed' ELSE 'day' END AS kind,
           w.days_worked AS units,
           CASE r.payment_basis WHEN 'per_volume' THEN COALESCE(r.volume_unit, 'units') || COALESCE(' ' || r.role_needed, '')
                                WHEN 'fixed_price' THEN '% of ' || COALESCE(r.role_needed, 'the job') ELSE 'days' END AS unit_label,
           w.day_rate AS rate, w.subtotal AS gross, w.overtime_hours AS ot_h, w.overtime_amount AS ot, w.advance_deducted AS adv,
           e.rollup_period_start AS ps, e.rollup_period_end AS pe,
           CASE WHEN COALESCE(e.payment_state, 'unpaid') <> 'unpaid' THEN e.payment_state
                WHEN e.approval_status = 'finance_approved' THEN 'approved_to_pay' ELSE 'pending' END AS status
      FROM expenses e
      JOIN labor_expense_workers w ON w.expense_id = e.id
      LEFT JOIN labor_requisitions r ON r.id = e.rolled_up_from_requisition_id
     WHERE e.expense_type = 'labor_payment' AND NOT COALESCE(e.is_archived, false)
       AND e.approval_status <> 'rejected' AND COALESCE(e.payment_state, 'unpaid') <> 'void'
       AND COALESCE(e.rollup_period_end, e.date) >= p_from AND COALESCE(e.rollup_period_start, e.date) <= p_to
       AND labour_project_can_see(e.project_id)
  ), unbilled AS (     -- day sheet work not yet in a pay run
    SELECT c.staff_id, 'unbilled'::text, NULL::uuid, NULL::text, c.project_id, 'day'::text,
           sum(c.days), 'days'::text, max(c.day_rate), sum(c.amount), NULLIF(sum(c.overtime_hours), 0), NULLIF(sum(c.overtime), 0), NULL::numeric,
           min(c.work_date), max(c.work_date),
           CASE WHEN bool_or(c.day_status = 'open') THEN 'day_open' WHEN bool_or(c.day_status = 'submitted') THEN 'day_review' ELSE 'day_locked' END
      FROM labour_day_costs(NULL, p_from, p_to, NULL) c
     WHERE c.pay_run_id IS NULL AND c.staff_id IS NOT NULL AND COALESCE(c.amount, 0) > 0 AND labour_project_can_see(c.project_id)
     GROUP BY c.staff_id, c.project_id
  ), x AS (SELECT * FROM bills UNION ALL SELECT * FROM unbilled)
  SELECT x.staff_id, btrim(s.employee_name), s.verified_at IS NOT NULL, worker_pay_held(x.staff_id),
         COALESCE(a.account_name, a2.account_name), COALESCE(b.account_number, s.bank_account),
         x.source, x.expense_id, x.expense_code, x.project_id, btrim(p.project_name), x.kind,
         x.units, x.unit_label, x.rate, x.gross, x.ot_h, x.ot, x.adv, x.ps, x.pe, x.status,
         rq.id, rq.code, rq.status, bt.id, bt.payment_code, pr.request_code, pr.status
    FROM x
    JOIN staff s ON s.id = x.staff_id
    JOIN projects p ON p.id = x.project_id
    LEFT JOIN LATERAL (SELECT * FROM staff_bank_accounts b WHERE b.staff_id = x.staff_id AND b.is_active
                        ORDER BY b.is_primary DESC, b.created_at DESC LIMIT 1) b ON true
    LEFT JOIN accounts a ON a.id = b.bank_id
    LEFT JOIN accounts a2 ON a2.id = s.bank_id
    LEFT JOIN LATERAL (SELECT q.id, q.code, q.status FROM labour_pay_request_items i JOIN labour_pay_requests q ON q.id = i.request_id
                        WHERE i.expense_id = x.expense_id AND i.removed_at IS NULL AND q.status <> 'cancelled'
                        ORDER BY q.created_at DESC LIMIT 1) rq ON true
    LEFT JOIN LATERAL (SELECT bp.id, bp.payment_code FROM batch_payment_expenses be JOIN batch_payments bp ON bp.id = be.batch_payment_id
                        WHERE be.expense_id = x.expense_id AND bp.dissolved_at IS NULL LIMIT 1) bt ON true
    LEFT JOIN LATERAL (SELECT r2.request_code, r2.status FROM payment_requests r2 WHERE r2.batch_payment_id = bt.id
                        ORDER BY (r2.status = 'issued') DESC, r2.created_at DESC LIMIT 1) pr ON true
   WHERE auth.uid() IS NOT NULL
   ORDER BY btrim(s.employee_name), x.ps;
$function$;

-- ── What is wrong or stuck ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.labour_desk_attention()
 RETURNS TABLE(kind text, severity text, title text, detail text, project_id uuid, project_name text,
   amount numeric, ref_type text, ref_id uuid, ref_code text, since date)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH lb AS (         -- live labour bills
    SELECT e.* FROM expenses e
     WHERE e.expense_type = 'labor_payment' AND NOT COALESCE(e.is_archived, false)
       AND e.approval_status <> 'rejected' AND COALESCE(e.payment_state, 'unpaid') NOT IN ('void')
  ), req AS (          -- live requests, with their site and week
    SELECT q.id, q.code, q.status, q.created_at, q.submitted_at,
           COALESCE(q.project_id, (SELECT e.project_id FROM labour_pay_request_items i JOIN expenses e ON e.id = i.expense_id
                                     WHERE i.request_id = q.id AND i.removed_at IS NULL LIMIT 1)) AS project_id,
           COALESCE(q.week_of, (SELECT labour_week_of(min(COALESCE(e.rollup_period_start, e.date))) FROM labour_pay_request_items i
                                  JOIN expenses e ON e.id = i.expense_id WHERE i.request_id = q.id AND i.removed_at IS NULL)) AS week_of,
           (SELECT COALESCE(sum(e.amount_etb), 0) FROM labour_pay_request_items i JOIN expenses e ON e.id = i.expense_id
             WHERE i.request_id = q.id AND i.removed_at IS NULL) AS total
      FROM labour_pay_requests q WHERE q.status <> 'cancelled'
  ), lbatch AS (       -- open batches holding labour pay
    SELECT bp.id, bp.payment_code, bp.created_at, bp.paid_date,
           sum(e.amount_etb - COALESCE(e.wht_amount, 0) - COALESCE(e.credit_applied_etb, 0)) AS net,
           min(e.project_id::text)::uuid AS project_id,
           bool_and(COALESCE(e.payment_state, 'unpaid') = 'paid') AS all_paid
      FROM batch_payments bp JOIN batch_payment_expenses be ON be.batch_payment_id = bp.id JOIN expenses e ON e.id = be.expense_id
     WHERE bp.dissolved_at IS NULL AND e.expense_type = 'labor_payment'
     GROUP BY bp.id
  ), r AS (
    -- Two live requests for one site and week, one not yet with the cashier.
    SELECT 'duplicate_request' AS kind, 'high' AS severity,
           format('%s requests for one site and week', count(*)) AS title,
           string_agg(q.code || ' (' || q.status || ')', ', ' ORDER BY q.code) || ' — merge them before paying' AS detail,
           q.project_id, sum(q.total) AS amount, 'request' AS ref_type, (array_agg(q.id ORDER BY q.created_at))[1] AS ref_id,
           (array_agg(q.code ORDER BY q.created_at))[1] AS ref_code, q.week_of AS since
      FROM req q WHERE q.project_id IS NOT NULL AND q.week_of IS NOT NULL
     GROUP BY q.project_id, q.week_of
    HAVING count(*) > 1 AND bool_or(q.status IN ('draft', 'submitted', 'returned', 'approved'))
    UNION ALL
    -- A batch changed after its payment request was issued.
    SELECT 'prq_void', 'high', 'Payment request voided — issue a new one',
           b.payment_code || ': the batch changed, so the issued payment request was voided', b.project_id, b.net,
           'batch', b.id, b.payment_code, (SELECT max(pr.voided_at)::date FROM payment_requests pr WHERE pr.batch_payment_id = b.id)
      FROM lbatch b
     WHERE b.paid_date IS NULL AND NOT b.all_paid
       AND EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.batch_payment_id = b.id AND pr.status = 'void')
       AND NOT EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.batch_payment_id = b.id AND pr.status = 'issued')
    UNION ALL
    -- The issued payment request and the batch disagree.
    SELECT 'prq_mismatch', 'high', 'Payment request and batch disagree',
           format('%s: %s issued for %s, the batch holds %s', b.payment_code, pr.request_code,
                  to_char(pr.total_amount, 'FM999,999,990.00'), to_char(b.net, 'FM999,999,990.00')),
           b.project_id, b.net, 'batch', b.id, b.payment_code, pr.issued_at::date
      FROM lbatch b JOIN payment_requests pr ON pr.batch_payment_id = b.id AND pr.status = 'issued'
     WHERE b.paid_date IS NULL AND abs(pr.total_amount - b.net) > 0.5
    UNION ALL
    -- A piece or fixed-price bill pays someone no longer on the job's crew.
    SELECT 'crew_changed', 'high', 'Bill pays someone no longer on the crew',
           format('%s (%s) pays %s; the crew is now %s', e.expense_code, r2.role_needed, btrim(s.employee_name),
                  (SELECT string_agg(btrim(s2.employee_name), ', ') FROM labor_allocations a2 JOIN staff s2 ON s2.id = a2.staff_id
                    WHERE a2.labor_requisition_id = r2.id AND a2.status = 'active')),
           e.project_id, w.subtotal, 'expense', e.id, e.expense_code, e.date
      FROM lb e
      JOIN labor_requisitions r2 ON r2.id = e.rolled_up_from_requisition_id AND r2.payment_basis IN ('per_volume', 'fixed_price')
      JOIN labor_expense_workers w ON w.expense_id = e.id
      JOIN staff s ON s.id = w.staff_id
     WHERE COALESCE(e.payment_state, 'unpaid') NOT IN ('paid', 'advance')
       AND EXISTS (SELECT 1 FROM labor_allocations a WHERE a.labor_requisition_id = r2.id AND a.status = 'active')
       AND NOT EXISTS (SELECT 1 FROM labor_allocations a WHERE a.labor_requisition_id = r2.id AND a.status = 'active' AND a.staff_id = w.staff_id)
    UNION ALL
    -- Overtime hours that pay nothing (no rate behind them, no agreed amount).
    SELECT 'overtime_unpriced', 'medium', 'Overtime hours with no amount',
           format('%s: %s h on %s pay nothing — check the overtime rate', btrim(s.employee_name), c.overtime_hours,
                  to_char(c.work_date, 'DD Mon')),
           c.project_id, NULL::numeric, 'day', c.day_id, NULL::text, c.work_date
      FROM labour_day_costs(NULL, current_date - 60, current_date, NULL) c JOIN staff s ON s.id = c.staff_id
     WHERE COALESCE(c.overtime_hours, 0) > 0 AND COALESCE(c.overtime, 0) = 0 AND c.pay_run_id IS NULL
    UNION ALL
    -- Confirmed pay that is on no request.
    SELECT 'not_requested', 'medium', 'Confirmed pay not on a request',
           format('%s — %s', ps.code, COALESCE(e.item_service_description, e.expense_code)),
           e.project_id, e.amount_etb, 'expense', e.id, e.expense_code, ps.confirmed_at::date
      FROM labour_pay_sheets ps JOIN lb e ON e.id = ps.expense_id
     WHERE e.approval_status = 'pending' AND COALESCE(e.payment_state, 'unpaid') = 'unpaid'
       AND ps.confirmed_at < now() - interval '1 day'
       AND NOT EXISTS (SELECT 1 FROM labour_pay_holds h WHERE h.expense_id = e.id)
       AND NOT EXISTS (SELECT 1 FROM labour_pay_request_items i JOIN labour_pay_requests q ON q.id = i.request_id
                        WHERE i.expense_id = e.id AND i.removed_at IS NULL AND q.status <> 'cancelled')
    UNION ALL
    -- Day sheets waiting: with the PM, or never sent.
    SELECT 'day_waiting', CASE WHEN min(d.work_date) < current_date - 7 THEN 'medium' ELSE 'low' END,
           CASE WHEN bool_or(d.status = 'submitted') THEN 'Day sheets waiting for approval' ELSE 'Day sheets not sent for approval' END,
           format('%s day%s since %s', count(*), CASE WHEN count(*) = 1 THEN '' ELSE 's' END, to_char(min(d.work_date), 'DD Mon')),
           d.project_id, NULL, 'day', (array_agg(d.id ORDER BY d.work_date))[1], NULL, min(d.work_date)
      FROM labour_days d
     WHERE d.status IN ('open', 'submitted') AND d.work_date < current_date - 2
       AND EXISTS (SELECT 1 FROM labour_day_workers x WHERE x.day_id = d.id)
     GROUP BY d.project_id, (d.status = 'submitted')
    UNION ALL
    -- Requests waiting on finance.
    SELECT 'request_waiting', 'medium', 'Request waiting for finance',
           format('%s, sent %s', q.code, to_char(q.submitted_at AT TIME ZONE 'Africa/Addis_Ababa', 'DD Mon')),
           q.project_id, q.total, 'request', q.id, q.code, q.submitted_at::date
      FROM req q WHERE q.status = 'submitted' AND q.submitted_at < now() - interval '2 days'
    UNION ALL
    -- Approved pay in no batch.
    SELECT 'approved_not_sent', 'medium', 'Approved, not with the cashier',
           e.expense_code || ' — ' || COALESCE(e.item_service_description, ''), e.project_id, e.amount_etb,
           'expense', e.id, e.expense_code, e.finance_approved_at::date
      FROM lb e
     WHERE e.payment_state = 'approved_to_pay' AND e.finance_approved_at < now() - interval '2 days'
       AND NOT EXISTS (SELECT 1 FROM batch_payment_expenses be JOIN batch_payments bp ON bp.id = be.batch_payment_id
                        WHERE be.expense_id = e.id AND bp.dissolved_at IS NULL)
    UNION ALL
    -- With the cashier for a while.
    SELECT 'with_cashier', 'low', 'With the cashier, not marked paid',
           format('%s since %s', b.payment_code, to_char(b.created_at AT TIME ZONE 'Africa/Addis_Ababa', 'DD Mon')),
           b.project_id, b.net, 'batch', b.id, b.payment_code, b.created_at::date
      FROM lbatch b WHERE b.paid_date IS NULL AND NOT b.all_paid AND b.created_at < now() - interval '4 days'
    UNION ALL
    -- Pay held until HR verifies the worker.
    SELECT 'held', 'low', 'Pay held until HR verifies',
           format('%s — %s', btrim(s.employee_name), COALESCE(e.expense_code, 'held pay')),
           e.project_id, e.amount_etb, 'staff', s.id, NULL, h.held_at::date
      FROM labour_pay_holds h JOIN lb e ON e.id = h.expense_id JOIN staff s ON s.id = h.staff_id
     WHERE COALESCE(e.payment_state, 'unpaid') = 'unpaid' AND worker_pay_held(h.staff_id)
    UNION ALL
    -- A job measured past its estimate.
    SELECT 'over_estimate', 'medium', 'Job measured past its estimate',
           format('%s: %s of %s %s measured', r3.role_needed, to_char(m.qty, 'FM999,999,990.##'),
                  to_char(r3.estimated_total_volume, 'FM999,999,990.##'), COALESCE(r3.volume_unit, 'units')),
           r3.project_id, round((m.qty - r3.estimated_total_volume) * COALESCE(r3.unit_rate, 0), 2), 'job', r3.id, NULL, m.last
      FROM labor_requisitions r3
      JOIN LATERAL (SELECT sum(x.quantity) AS qty, max(x.work_date) AS last FROM labour_work_entries x WHERE x.labor_requisition_id = r3.id) m ON true
     WHERE r3.payment_basis = 'per_volume' AND r3.status = 'approved' AND r3.estimated_total_volume > 0
       AND m.qty > r3.estimated_total_volume * 1.001
  )
  SELECT r.kind, r.severity, r.title, r.detail, r.project_id, btrim(p.project_name), r.amount, r.ref_type, r.ref_id, r.ref_code, r.since
    FROM r LEFT JOIN projects p ON p.id = r.project_id
   WHERE auth.uid() IS NOT NULL AND (r.project_id IS NULL OR labour_project_can_see(r.project_id))
   ORDER BY CASE r.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END, r.since NULLS LAST;
$function$;

-- ── Piece and fixed-price jobs ───────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.labour_desk_jobs()
 RETURNS TABLE(requisition_id uuid, project_id uuid, project_name text, role text, basis text, unit text,
   unit_rate numeric, fixed_price numeric, est_volume numeric, est_total numeric,
   measured numeric, measured_amount numeric, unbilled_amount numeric, billed numeric, paid numeric,
   first_day date, last_day date, closed boolean, crew jsonb, payees jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT r.id, r.project_id, btrim(p.project_name), r.role_needed, r.payment_basis, r.volume_unit,
         r.unit_rate, r.fixed_price_amount, r.estimated_total_volume,
         CASE r.payment_basis WHEN 'per_volume' THEN r.unit_rate * r.estimated_total_volume ELSE r.fixed_price_amount END,
         m.qty, m.amt, m.unbilled, COALESCE(bl.billed, 0), COALESCE(bl.paid, 0), m.first, m.last,
         r.closed_at IS NOT NULL OR COALESCE(r.end_date, current_date) < current_date,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('staff_id', a.staff_id, 'name', btrim(s.employee_name), 'active', a.status = 'active',
                                                       'from', a.start_date, 'to', a.end_date) ORDER BY (a.status = 'active') DESC, a.start_date)
                     FROM labor_allocations a JOIN staff s ON s.id = a.staff_id WHERE a.labor_requisition_id = r.id), '[]'::jsonb),
         COALESCE((SELECT jsonb_agg(jsonb_build_object('staff_id', y.staff_id, 'name', y.name, 'amount', y.amount, 'paid', y.paid) ORDER BY y.amount DESC)
                     FROM (SELECT w.staff_id, btrim(s.employee_name) AS name, sum(w.subtotal) AS amount,
                                  bool_and(COALESCE(e.payment_state, 'unpaid') = 'paid') AS paid
                             FROM expenses e JOIN labor_expense_workers w ON w.expense_id = e.id JOIN staff s ON s.id = w.staff_id
                            WHERE e.rolled_up_from_requisition_id = r.id AND e.expense_type = 'labor_payment'
                              AND NOT COALESCE(e.is_archived, false) AND e.approval_status <> 'rejected'
                            GROUP BY w.staff_id, s.employee_name) y), '[]'::jsonb)
    FROM labor_requisitions r
    JOIN projects p ON p.id = r.project_id
    LEFT JOIN LATERAL (
      SELECT CASE r.payment_basis WHEN 'per_volume' THEN sum(x.quantity) ELSE sum(x.percent_done) END AS qty,
             round(sum(CASE r.payment_basis WHEN 'per_volume' THEN COALESCE(x.quantity, 0) * COALESCE(r.unit_rate, 0)
                            ELSE COALESCE(x.percent_done, 0) / 100 * COALESCE(r.fixed_price_amount, 0) END), 2) AS amt,
             round(sum(CASE WHEN x.pay_sheet_id IS NOT NULL THEN 0 WHEN r.payment_basis = 'per_volume' THEN COALESCE(x.quantity, 0) * COALESCE(r.unit_rate, 0)
                            ELSE COALESCE(x.percent_done, 0) / 100 * COALESCE(r.fixed_price_amount, 0) END), 2) AS unbilled,
             min(x.work_date) AS first, max(x.work_date) AS last
        FROM labour_work_entries x WHERE x.labor_requisition_id = r.id) m ON true
    LEFT JOIN LATERAL (
      SELECT sum(e.amount_etb) AS billed, sum(e.amount_etb) FILTER (WHERE e.payment_state = 'paid') AS paid
        FROM expenses e WHERE e.rolled_up_from_requisition_id = r.id AND e.expense_type = 'labor_payment'
         AND NOT COALESCE(e.is_archived, false) AND e.approval_status <> 'rejected') bl ON true
   WHERE auth.uid() IS NOT NULL
     AND r.payment_basis IN ('per_volume', 'fixed_price') AND r.status = 'approved'
     AND (r.closed_at IS NULL OR m.last >= current_date - 60 OR COALESCE(bl.billed, 0) > COALESCE(bl.paid, 0))
     AND labour_project_can_see(r.project_id)
   ORDER BY btrim(p.project_name), m.last DESC NULLS LAST, r.role_needed;
$function$;

-- ── Batches holding labour pay, for the cashier ──────────────────────────
CREATE OR REPLACE FUNCTION public.labour_desk_cash(p_from date)
 RETURNS TABLE(batch_id uuid, code text, created_at timestamptz, paid_date date, state text, method text, assignee text,
   total numeric, bills integer, sites text[], prq_id uuid, prq_code text, prq_status text, prq_total numeric, prq_revision integer,
   payees jsonb)
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  WITH b AS (
    SELECT bp.id, bp.payment_code, bp.created_at, bp.paid_date, bp.assignee_id
      FROM batch_payments bp
     WHERE bp.dissolved_at IS NULL
       AND EXISTS (SELECT 1 FROM batch_payment_expenses be JOIN expenses e ON e.id = be.expense_id
                    WHERE be.batch_payment_id = bp.id AND e.expense_type = 'labor_payment' AND labour_project_can_see(e.project_id))
       AND (bp.created_at >= p_from OR bp.paid_date IS NULL)
  )
  SELECT b.id, b.payment_code, b.created_at, b.paid_date,
         CASE WHEN bool_and(COALESCE(e.payment_state, 'unpaid') = 'paid') THEN 'paid'
              WHEN bool_or(e.payment_state = 'sent') THEN 'sent' ELSE 'approved' END,
         string_agg(DISTINCT e.payment_method, ', '), (SELECT u.full_name FROM user_profiles u WHERE u.id = b.assignee_id),
         sum(e.amount_etb - COALESCE(e.wht_amount, 0) - COALESCE(e.credit_applied_etb, 0)), count(*)::int,
         array_agg(DISTINCT btrim(p.project_name)),
         pr.id, pr.request_code, pr.status, pr.total_amount, pr.revision,
         COALESCE((SELECT jsonb_agg(jsonb_build_object('name', y.name, 'bank', y.bank, 'account', y.account, 'amount', y.amount) ORDER BY y.amount DESC)
                     FROM (SELECT COALESCE(v.vendor_name, btrim(s.employee_name)) AS name,
                                  COALESCE(CASE WHEN v.id IS NOT NULL THEN va.account_name END, sa.account_name, s2a.account_name) AS bank,
                                  COALESCE(CASE WHEN v.id IS NOT NULL THEN v.bank_account END, sb.account_number, s.bank_account) AS account,
                                  sum(w.subtotal - COALESCE(w.advance_deducted, 0)) AS amount
                             FROM batch_payment_expenses be2
                             JOIN expenses e2 ON e2.id = be2.expense_id
                             JOIN labor_expense_workers w ON w.expense_id = e2.id
                             JOIN staff s ON s.id = w.staff_id
                             LEFT JOIN vendors v ON v.id = e2.vendor_id
                             LEFT JOIN accounts va ON va.id = v.bank_id
                             LEFT JOIN LATERAL (SELECT * FROM staff_bank_accounts x WHERE x.staff_id = s.id AND x.is_active
                                                 ORDER BY x.is_primary DESC, x.created_at DESC LIMIT 1) sb ON true
                             LEFT JOIN accounts sa ON sa.id = sb.bank_id
                             LEFT JOIN accounts s2a ON s2a.id = s.bank_id
                            WHERE be2.batch_payment_id = b.id
                            GROUP BY 1, 2, 3) y), '[]'::jsonb)
    FROM b
    JOIN batch_payment_expenses be ON be.batch_payment_id = b.id
    JOIN expenses e ON e.id = be.expense_id
    JOIN projects p ON p.id = e.project_id
    LEFT JOIN LATERAL (SELECT r.id, r.request_code, r.status, r.total_amount, r.revision FROM payment_requests r WHERE r.batch_payment_id = b.id
                        ORDER BY (r.status = 'issued') DESC, r.created_at DESC LIMIT 1) pr ON true
   WHERE auth.uid() IS NOT NULL
   GROUP BY b.id, b.payment_code, b.created_at, b.paid_date, b.assignee_id, pr.id, pr.request_code, pr.status, pr.total_amount, pr.revision
   ORDER BY (b.paid_date IS NULL) DESC, b.created_at DESC;
$function$;

-- ── One site's week, worker by day ───────────────────────────────────────
CREATE OR REPLACE FUNCTION public.labour_desk_attendance(p_project uuid, p_week date)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_from date := labour_week_of(p_week); v jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT labour_project_can_see(p_project) THEN RAISE EXCEPTION 'Not allowed'; END IF;
  WITH c AS (SELECT * FROM labour_day_costs(NULL, v_from, v_from + 6, p_project))
  SELECT jsonb_build_object(
    'week_of', v_from,
    'days', (SELECT jsonb_agg(jsonb_build_object('date', g::date,
                     'status', (SELECT d.status FROM labour_days d WHERE d.project_id = p_project AND d.work_date = g::date LIMIT 1),
                     'day_id', (SELECT d.id FROM labour_days d WHERE d.project_id = p_project AND d.work_date = g::date LIMIT 1)) ORDER BY g)
               FROM generate_series(v_from, v_from + 6, interval '1 day') g),
    'workers', COALESCE((SELECT jsonb_agg(wk ORDER BY wk->>'name') FROM (
        SELECT jsonb_build_object('staff_id', c.staff_id, 'name', btrim(s.employee_name), 'rate', max(c.day_rate),
                 'days', sum(c.days), 'ot_hours', sum(c.overtime_hours), 'ot_amount', sum(c.overtime), 'amount', sum(c.amount),
                 'in_run', bool_and(c.pay_run_id IS NOT NULL),
                 'cells', jsonb_agg(jsonb_build_object('date', c.work_date, 'days', c.days, 'ot_hours', c.overtime_hours,
                                                       'ot_amount', c.overtime, 'amount', c.amount, 'bucket', c.bucket) ORDER BY c.work_date)) AS wk
          FROM c JOIN staff s ON s.id = c.staff_id GROUP BY c.staff_id, s.employee_name) z), '[]'::jsonb),
    'pieces', COALESCE((SELECT jsonb_agg(jsonb_build_object('date', x.work_date, 'role', r.role_needed, 'basis', r.payment_basis,
                     'unit', r.volume_unit, 'quantity', x.quantity, 'percent', x.percent_done, 'billed', x.pay_sheet_id IS NOT NULL,
                     'amount', round(CASE r.payment_basis WHEN 'per_volume' THEN COALESCE(x.quantity, 0) * COALESCE(r.unit_rate, 0)
                                          ELSE COALESCE(x.percent_done, 0) / 100 * COALESCE(r.fixed_price_amount, 0) END, 2),
                     'crew', (SELECT string_agg(btrim(s.employee_name), ', ') FROM labor_allocations a JOIN staff s ON s.id = a.staff_id
                               WHERE a.labor_requisition_id = r.id AND a.status = 'active')) ORDER BY x.work_date, r.role_needed)
               FROM labour_work_entries x JOIN labor_requisitions r ON r.id = x.labor_requisition_id
              WHERE r.project_id = p_project AND x.work_date BETWEEN v_from AND v_from + 6
                AND r.payment_basis IN ('per_volume', 'fixed_price')), '[]'::jsonb)
  ) INTO v;
  RETURN v;
END $function$;

GRANT EXECUTE ON FUNCTION public.labour_desk_workers(date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.labour_desk_attention() TO authenticated;
GRANT EXECUTE ON FUNCTION public.labour_desk_jobs() TO authenticated;
GRANT EXECUTE ON FUNCTION public.labour_desk_cash(date) TO authenticated;
GRANT EXECUTE ON FUNCTION public.labour_desk_attendance(uuid, date) TO authenticated;
