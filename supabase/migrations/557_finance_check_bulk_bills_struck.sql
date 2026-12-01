-- 557: Finance check — bills bought in bulk for projects, struck through.
--
-- An old bill for a PO that served several projects named no project, so
-- its cost sat on "Material cost on no project". Once 556 moved it onto the
-- projects its PO lines were for, the list showed the bill (+) and a bare
-- "Expense Project Split" row (−) side by side. Now a bill's entries and its
-- split are taken together, per bill and account:
--   • moved in full  → one row, key 'no_project_moved': the bill's amount,
--     "bought in bulk for <projects>, moved onto them"; the page strikes it
--     through and no number counts it (the card, the 30-day figure, the
--     fiscal-year total and the weekly snapshot all stay as they were).
--   • moved in part  → one row with what is still on no project.
-- finance_check_list('no_project') returns both, with a struck flag.

SET search_path TO public;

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
  -- Material cost on no project, this fiscal year. A bill's own entries
  -- and its split (556) are taken together, per bill and account: a bill
  -- bought in bulk for several projects and since moved onto them nets to
  -- nothing here, so it comes back as 'no_project_moved' — shown struck
  -- through, with where it went, and left out of every number.
  SELECT CASE WHEN round(d.net, 2) = 0 AND d.moved <> 0 THEN 'no_project_moved' ELSE 'no_project' END,
         d.dt, COALESCE(g.grn_code, e.expense_code, initcap(replace(d.source_table, '_', ' '))),
         CASE WHEN g.id IS NOT NULL THEN '/goods-received/' || g.id WHEN e.id IS NOT NULL THEN '/expenses/' || e.id END,
         COALESCE(v.vendor_name, sb.vendor_name, e.vendors_name),
         c.account_code || ' ' || c.account_name || COALESCE(' · ' || sb.bundle_code, '')
           || CASE WHEN d.moved <> 0 THEN
                ' · bought in bulk for ' || COALESCE((
                  SELECT string_agg(DISTINCT btrim(p.project_name), ', ')
                    FROM journal_entries sj
                    JOIN journal_lines sl ON sl.journal_entry_id = sj.id
                    JOIN projects p ON p.id = sl.project_id
                   WHERE sj.source_table = 'expense_project_split' AND sj.source_id = d.source_id), 'its projects')
                || CASE WHEN round(d.net, 2) = 0 THEN ', moved onto them' ELSE ', partly moved' END
              ELSE '' END,
         round(CASE WHEN round(d.net, 2) = 0 AND d.moved <> 0 THEN d.gross ELSE d.net END, 2),
         current_date - d.dt
    FROM (SELECT CASE WHEN je.source_table IN ('expenses', 'expense_accrual', 'expense_po_vat_adjust', 'expense_reclass', 'expense_project_split')
                      THEN 'expenses' ELSE je.source_table END AS source_table,
                 je.source_id, l.account_id, min(je.entry_date) AS dt,
                 sum(l.debit - l.credit) AS net,
                 COALESCE(sum(l.debit - l.credit) FILTER (WHERE je.source_table <> 'expense_project_split'), 0) AS gross,
                 COALESCE(-sum(l.debit - l.credit) FILTER (WHERE je.source_table = 'expense_project_split'), 0) AS moved
            FROM journal_lines l
            JOIN journal_entries je ON je.id = l.journal_entry_id
            JOIN chart_of_accounts c2 ON c2.id = l.account_id
           WHERE (p_key IS NULL OR p_key IN ('no_project', 'no_project_moved'))
             AND c2.nature = 'Expense' AND c2.account_code LIKE '51%' AND l.project_id IS NULL
             AND je.entry_type::text NOT IN ('opening_balance', 'closing')
             AND in_current_fy(je.entry_date)
           GROUP BY 1, 2, 3
          HAVING round(sum(l.debit - l.credit), 2) <> 0
              OR round(sum(l.debit - l.credit) FILTER (WHERE je.source_table = 'expense_project_split'), 2) <> 0) d
    JOIN chart_of_accounts c ON c.id = d.account_id
    LEFT JOIN goods_received_notes g ON d.source_table = 'grn_cost' AND g.id = d.source_id
    LEFT JOIN expenses e ON d.source_table = 'expenses' AND e.id = d.source_id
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

-- The list: the card's own rows, then the struck ones.
DROP FUNCTION IF EXISTS public.finance_check_list(text);
CREATE FUNCTION public.finance_check_list(p_key text)
RETURNS TABLE (ref_date date, reference text, link text, party text, detail text, amount numeric, age_days integer, struck boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT r.ref_date, r.reference, r.link, r.party, r.detail, r.amount, r.age_days, r.key LIKE '%\_moved'
    FROM finance_check_rows(p_key) r
   WHERE r.key IN (p_key, p_key || '_moved') AND (SELECT can_see_finance_check())
   ORDER BY r.key LIKE '%\_moved', r.amount DESC NULLS LAST, r.ref_date
$f$;

REVOKE ALL ON FUNCTION public.finance_check_rows(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finance_check_list(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.finance_check_list(text) TO authenticated;
