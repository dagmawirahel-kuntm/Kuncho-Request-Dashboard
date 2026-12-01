-- 555: Finance check — nine numbers finance reviews every Monday.
--
-- Each number shows where the books drift from what happened:
--
--   Is project cost complete and on the right project?
--     waiting_ledger      goods received whose item has no ledger, held in 1520
--     confirmed_ledgers   share of this year's received value whose ledger
--                         finance has confirmed (the rest is a guess, 521)
--     no_project          material cost (51xx) booked to no project; the card
--                         shows the last 30 days, the list the fiscal year
--     awaiting_30d        bills over 30 days old whose goods are not received
--     failed_postings     documents the ledger could not post (one row each,
--                         however often they failed)
--   Is cash safe?
--     paid_ahead          paid, goods not received
--     labour_no_payee     labour bills, not paid, with no vendor, name or staff
--     approvals_7d        bills waiting for approval over 7 days (this year)
--     receivables_30d     invoices unpaid over 30 days
--
-- finance_check_rows(key) is the one source: the card's number is the sum
-- or count of its list, so they always agree. finance_check_metrics() adds
-- last week's snapshot for the trend. A snapshot is saved every Monday at
-- 06:17 (pg_cron), and finance can save one by hand.
--
-- Everything runs as the owner after one check: admin, executive, finance.

SET search_path TO public;

CREATE OR REPLACE FUNCTION public.can_see_finance_check()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance'), false);
$f$;

-- ─── The lists ──────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.finance_check_rows(p_key text DEFAULT NULL)
RETURNS TABLE (key text, ref_date date, reference text, link text, party text, detail text, amount numeric, age_days integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  -- Received, waiting for a ledger
  SELECT 'waiting_ledger', n.received_on, n.grn_code, '/goods-received/' || n.grn_id,
         COALESCE(v.vendor_name, sb.vendor_name),
         COALESCE(n.item_name, 'Item') || COALESCE(' · ' || n.bundle_code, ''),
         round(n.value_at_order_price, 2), current_date - n.received_on
    FROM v_grn_lines_needing_ledger_rows n
    LEFT JOIN sourcing_bundles sb ON sb.id = n.bundle_id
    LEFT JOIN vendors v ON v.id = sb.vendor_id
   WHERE p_key IS NULL OR p_key = 'waiting_ledger'
  UNION ALL
  -- Items whose ledger is not confirmed, largest first
  SELECT 'confirmed_ledgers', r.last_received_on, r.item_name, '/finance/item-ledgers',
         COALESCE(r.ledger_name, 'No ledger'),
         CASE r.ledger_source WHEN 'history' THEN 'Copied from past GRNs' WHEN 'name' THEN 'From its name'
              WHEN 'assigned' THEN 'From its order' WHEN 'grn' THEN 'From its first receipt'
              WHEN 'sub_category' THEN 'From its sub-category' ELSE 'Not set' END
           || ' · ' || r.receipts || CASE WHEN r.receipts = 1 THEN ' receipt' ELSE ' receipts' END,
         round(r.received_value, 2), current_date - r.last_received_on
    FROM v_item_ledger_review_rows r
   WHERE r.unconfirmed AND (p_key IS NULL OR p_key = 'confirmed_ledgers')
  UNION ALL
  -- Material cost on no project, this fiscal year
  SELECT 'no_project', d.dt, COALESCE(g.grn_code, e.expense_code, initcap(replace(d.source_table, '_', ' '))),
         CASE WHEN g.id IS NOT NULL THEN '/goods-received/' || g.id WHEN e.id IS NOT NULL THEN '/expenses/' || e.id END,
         COALESCE(v.vendor_name, sb.vendor_name, e.vendors_name),
         c.account_code || ' ' || c.account_name || COALESCE(' · ' || sb.bundle_code, ''),
         round(d.net, 2), current_date - d.dt
    FROM (SELECT je.source_table, je.source_id, l.account_id, min(je.entry_date) AS dt, sum(l.debit - l.credit) AS net
            FROM journal_lines l
            JOIN journal_entries je ON je.id = l.journal_entry_id
            JOIN chart_of_accounts c2 ON c2.id = l.account_id
           WHERE (p_key IS NULL OR p_key = 'no_project')
             AND c2.nature = 'Expense' AND c2.account_code LIKE '51%' AND l.project_id IS NULL
             AND je.entry_type::text NOT IN ('opening_balance', 'closing')
             AND in_current_fy(je.entry_date)
           GROUP BY 1, 2, 3
          HAVING round(sum(l.debit - l.credit), 2) <> 0) d
    JOIN chart_of_accounts c ON c.id = d.account_id
    LEFT JOIN goods_received_notes g ON d.source_table = 'grn_cost' AND g.id = d.source_id
    LEFT JOIN expenses e ON d.source_table IN ('expenses', 'expense_accrual', 'expense_po_vat_adjust', 'expense_reclass') AND e.id = d.source_id
    LEFT JOIN sourcing_bundles sb ON sb.id = COALESCE(g.sourcing_bundle_id, e.sourcing_bundle_id)
    LEFT JOIN vendors v ON v.id = COALESCE(sb.vendor_id, e.vendor_id)
  UNION ALL
  -- Billed over 30 days ago, goods not received
  SELECT 'awaiting_30d', a.billed_on, a.bundle_code, '/sourcing/' || a.bundle_id, a.vendor_name,
         COALESCE(btrim(a.project_name), 'No project') || CASE WHEN a.paid THEN ' · paid ahead' ELSE '' END,
         round(a.awaiting, 2), current_date - a.billed_on
    FROM v_purchases_awaiting_delivery a
   WHERE a.awaiting > 0 AND a.billed_on < current_date - 30 AND (p_key IS NULL OR p_key = 'awaiting_30d')
  UNION ALL
  -- Documents the ledger could not post
  SELECT 'failed_postings', f.last_at::date,
         COALESCE(e.expense_code, s.invoice_number, s.sales_description, ca.advance_id_code, sb.bundle_code, initcap(replace(f.source_table, '_', ' '))),
         CASE f.source_table WHEN 'expenses' THEN '/expenses/' || f.source_id WHEN 'sales' THEN '/sales/' || f.source_id
              WHEN 'sourcing_bundles' THEN '/sourcing/' || f.source_id END,
         CASE f.source_table WHEN 'expenses' THEN 'Bill' WHEN 'sales' THEN 'Sale' WHEN 'cash_advances' THEN 'Cash advance'
              WHEN 'sourcing_bundles' THEN 'Purchase order' ELSE initcap(replace(f.source_table, '_', ' ')) END,
         f.err || CASE WHEN f.n > 1 THEN ' (tried ' || f.n || ' times)' ELSE '' END,
         round(COALESCE(e.amount_etb, s.amount, ca.amount_advanced), 2), current_date - f.first_at::date
    FROM (SELECT source_table, source_id, count(*) AS n, min(attempted_at) AS first_at, max(attempted_at) AS last_at,
                 (array_agg(error_message ORDER BY attempted_at DESC))[1] AS err
            FROM ledger_posting_failures
           WHERE NOT resolved AND (p_key IS NULL OR p_key = 'failed_postings')
           GROUP BY 1, 2) f
    LEFT JOIN expenses e ON f.source_table = 'expenses' AND e.id = f.source_id
    LEFT JOIN sales s ON f.source_table = 'sales' AND s.id = f.source_id
    LEFT JOIN cash_advances ca ON f.source_table = 'cash_advances' AND ca.id = f.source_id
    LEFT JOIN sourcing_bundles sb ON f.source_table = 'sourcing_bundles' AND sb.id = f.source_id
  UNION ALL
  -- Paid ahead, goods not received
  SELECT 'paid_ahead', a.billed_on, a.bundle_code, '/sourcing/' || a.bundle_id, a.vendor_name,
         COALESCE(btrim(a.project_name), 'No project'), round(a.awaiting, 2), current_date - a.billed_on
    FROM v_purchases_awaiting_delivery a
   WHERE a.awaiting > 0 AND a.paid AND (p_key IS NULL OR p_key = 'paid_ahead')
  UNION ALL
  -- Labour bills with no named payee
  SELECT 'labour_no_payee', e.date, e.expense_code, '/expenses/' || e.id, COALESCE(btrim(p.project_name), 'No project'),
         COALESCE(NULLIF(btrim(e.item_service_description), ''), 'No description')
           || ' · ' || CASE WHEN e.approval_status::text = 'pending' THEN 'waiting for approval' ELSE 'approved, not paid' END,
         round(e.amount_etb, 2), current_date - e.date
    FROM expenses e
    JOIN categories c ON c.id = e.category_id
    LEFT JOIN projects p ON p.id = e.project_id
   WHERE (p_key IS NULL OR p_key = 'labour_no_payee')
     AND c.category_name ILIKE 'labo%'
     AND e.vendor_id IS NULL AND NULLIF(btrim(e.vendors_name), '') IS NULL AND e.paid_to_staff_id IS NULL
     AND e.approval_status::text IN ('pending', 'finance_approved')
     AND COALESCE(e.payment_state, '') NOT IN ('paid', 'void')
     AND NOT COALESCE(e.is_archived, false)
  UNION ALL
  -- Waiting for approval over 7 days
  SELECT 'approvals_7d', e.date, e.expense_code, '/expenses/' || e.id,
         COALESCE(v.vendor_name, NULLIF(btrim(e.vendors_name), ''), btrim(p.project_name)),
         COALESCE(btrim(p.project_name), 'No project') || ' · ' || COALESCE(NULLIF(btrim(e.item_service_description), ''), initcap(replace(e.expense_type::text, '_', ' '))),
         round(e.amount_etb, 2), current_date - e.date
    FROM expenses e
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN vendors v ON v.id = e.vendor_id
   WHERE (p_key IS NULL OR p_key = 'approvals_7d')
     AND e.approval_status::text = 'pending' AND e.date < current_date - 7
     AND NOT COALESCE(e.is_archived, false) AND in_current_fy(e.date)
  UNION ALL
  -- Invoices unpaid over 30 days
  SELECT 'receivables_30d', s.date, COALESCE(s.invoice_number, 'Sale'), '/sales/' || s.id,
         btrim(cl.client_name),
         COALESCE(btrim(p.project_name) || ' · ', '') || COALESCE(s.sales_description, ''),
         round(s.amount - COALESCE(s.amount_received, 0), 2), current_date - s.date
    FROM sales s
    LEFT JOIN clients cl ON cl.id = s.client_id
    LEFT JOIN projects p ON p.id = s.project_id
   WHERE (p_key IS NULL OR p_key = 'receivables_30d')
     AND s.sales_status::text = 'Invoiced' AND NOT COALESCE(s.is_archived, false)
     AND s.date < current_date - 30 AND s.amount - COALESCE(s.amount_received, 0) > 0
$f$;

-- ─── The numbers ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.finance_check_numbers()
RETURNS TABLE (key text, value numeric, item_count integer, oldest_days integer, extra numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH r AS (SELECT * FROM finance_check_rows(NULL)),
  keys(key, ord) AS (VALUES ('waiting_ledger', 1), ('confirmed_ledgers', 2), ('no_project', 3), ('awaiting_30d', 4),
                            ('failed_postings', 5), ('paid_ahead', 6), ('labour_no_payee', 7), ('approvals_7d', 8),
                            ('receivables_30d', 9)),
  conf AS (SELECT COALESCE(sum(received_value) FILTER (WHERE NOT unconfirmed), 0) AS confirmed,
                  COALESCE(sum(received_value), 0) AS total
             FROM v_item_ledger_review_rows)
  SELECT k.key,
         CASE k.key
           WHEN 'confirmed_ledgers' THEN (SELECT round(100 * confirmed / NULLIF(total, 0), 1) FROM conf)
           WHEN 'no_project' THEN COALESCE((SELECT round(sum(amount), 2) FROM r WHERE r.key = k.key AND r.age_days <= 30), 0)
           ELSE COALESCE((SELECT round(sum(amount), 2) FROM r WHERE r.key = k.key), 0) END,
         CASE k.key
           WHEN 'no_project' THEN (SELECT count(*) FROM r WHERE r.key = k.key AND r.age_days <= 30)
           ELSE (SELECT count(*) FROM r WHERE r.key = k.key) END::int,
         (SELECT max(age_days) FROM r WHERE r.key = k.key),
         CASE k.key
           WHEN 'confirmed_ledgers' THEN (SELECT round(total, 2) FROM conf)
           WHEN 'no_project' THEN COALESCE((SELECT round(sum(amount), 2) FROM r WHERE r.key = k.key), 0) END
    FROM keys k ORDER BY k.ord
$f$;

-- ─── Weekly snapshots ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.finance_check_snapshots (
  week_start date NOT NULL,
  key text NOT NULL,
  value numeric,
  item_count integer,
  saved_at timestamptz NOT NULL DEFAULT now(),
  saved_by uuid,
  PRIMARY KEY (week_start, key)
);
COMMENT ON TABLE public.finance_check_snapshots IS
  'Finance check (555): each Monday''s nine numbers, for the week-on-week trend. Written by finance_check_take_snapshot only.';
ALTER TABLE public.finance_check_snapshots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS finance_check_snapshots_read ON public.finance_check_snapshots;
CREATE POLICY finance_check_snapshots_read ON public.finance_check_snapshots
  FOR SELECT TO authenticated USING ((SELECT can_see_finance_check()));
REVOKE ALL ON public.finance_check_snapshots FROM anon;
GRANT SELECT ON public.finance_check_snapshots TO authenticated;

CREATE OR REPLACE FUNCTION public.finance_check_take_snapshot(p_overwrite boolean DEFAULT false)
RETURNS date LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_week date := date_trunc('week', current_date)::date;
BEGIN
  IF p_overwrite THEN
    INSERT INTO finance_check_snapshots (week_start, key, value, item_count, saved_by)
    SELECT v_week, n.key, n.value, n.item_count, auth.uid() FROM finance_check_numbers() n
    ON CONFLICT (week_start, key) DO UPDATE
      SET value = EXCLUDED.value, item_count = EXCLUDED.item_count, saved_at = now(), saved_by = EXCLUDED.saved_by;
  ELSE
    INSERT INTO finance_check_snapshots (week_start, key, value, item_count, saved_by)
    SELECT v_week, n.key, n.value, n.item_count, auth.uid() FROM finance_check_numbers() n
    ON CONFLICT (week_start, key) DO NOTHING;
  END IF;
  RETURN v_week;
END $f$;

-- ─── What the page calls ────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.finance_check_metrics()
RETURNS TABLE (key text, value numeric, item_count integer, oldest_days integer, extra numeric,
               prev_value numeric, prev_count integer, prev_week date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH prev AS (
    SELECT s.* FROM finance_check_snapshots s
     WHERE s.week_start = (SELECT max(week_start) FROM finance_check_snapshots
                            WHERE week_start < date_trunc('week', current_date)::date)
  )
  SELECT n.key, n.value, n.item_count, n.oldest_days, n.extra, p.value, p.item_count, p.week_start
    FROM finance_check_numbers() n
    LEFT JOIN prev p ON p.key = n.key
   WHERE (SELECT can_see_finance_check())
$f$;

CREATE OR REPLACE FUNCTION public.finance_check_list(p_key text)
RETURNS TABLE (ref_date date, reference text, link text, party text, detail text, amount numeric, age_days integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT r.ref_date, r.reference, r.link, r.party, r.detail, r.amount, r.age_days
    FROM finance_check_rows(p_key) r
   WHERE r.key = p_key AND (SELECT can_see_finance_check())
   ORDER BY r.amount DESC NULLS LAST, r.ref_date
$f$;

-- This week's snapshot: saved automatically once a week, or by hand.
CREATE OR REPLACE FUNCTION public.save_finance_check_snapshot(p_overwrite boolean DEFAULT false)
RETURNS date LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF NOT can_see_finance_check() THEN
    RAISE EXCEPTION 'Only admin, executive or finance can save the finance check';
  END IF;
  RETURN finance_check_take_snapshot(p_overwrite);
END $f$;

REVOKE ALL ON FUNCTION public.finance_check_rows(text), public.finance_check_numbers(),
  public.finance_check_take_snapshot(boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.can_see_finance_check(), public.finance_check_metrics(),
  public.finance_check_list(text), public.save_finance_check_snapshot(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_see_finance_check(), public.finance_check_metrics(),
  public.finance_check_list(text), public.save_finance_check_snapshot(boolean) TO authenticated;

-- Every Monday 06:17 Addis Ababa (03:17 UTC), before the week's review.
DO $c$
BEGIN
  PERFORM cron.unschedule('kuncho-finance-check-snapshot')
    WHERE EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'kuncho-finance-check-snapshot');
  PERFORM cron.schedule('kuncho-finance-check-snapshot', '17 3 * * 1', 'SELECT public.finance_check_take_snapshot(false)');
END $c$;
