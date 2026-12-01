-- 552: What makes up a project's P&L from the ledger, and how it moved.
--
-- The project's Budget tab shows its P&L from the ledger (526) by account.
--
-- project_pl_account_detail(project, account) lists every document that
-- booked to an account for the project — a GRN, an expense, an invoice,
-- petty cash — with its net amount (postings and their later changes netted,
-- so a reversed and re-posted bill shows once), and the items behind it:
--
--   • a GRN: the items received under this account, from grn_line_postings
--     (521). ledger_sync keeps one line per account, so several items on one
--     GRN post as one line; the items are split back out here and scaled so
--     they add up to what was booked (VAT and the bill's adjustments
--     included, the same factor sync_bundle_receipt_cost applies).
--   • an expense raised from a PO: the PO's items for this project.
--   • anything else: its own description.
--
-- With no account it lists every account's documents, for the export.
--
-- It runs as its owner: read as the signed-in user, row-level security on
-- every GRN, order and bundle row (and inside each grn_line_postings call)
-- took 2.8 s for one account and 46 s for a whole project, past the API's
-- 8 s limit (the same problem 553 fixes for Item Ledgers). Who may read it
-- is checked once instead: the roles that see a project's costs, and a
-- project's own manager.
--
-- project_pl_by_month(project): invoiced and cost booked per month, for the
-- card's chart. Journal lines are readable by everyone signed in (as the
-- card itself), so this one runs as the caller.

SET search_path TO public;

CREATE OR REPLACE FUNCTION public.can_see_project_costs(p_project uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance', 'procurement_officer', 'project_manager'), false)
      OR is_ops_manager()
      OR p_project IN (SELECT my_managed_project_ids());
$f$;

DROP FUNCTION IF EXISTS public.project_pl_account_detail(uuid, uuid);

CREATE FUNCTION public.project_pl_account_detail(p_project uuid, p_account uuid DEFAULT NULL)
RETURNS TABLE (account_id uuid, account_code text, account_name text, nature text,
               source_table text, source_id uuid, doc_date date, kind text,
               reference text, link text, po_id uuid, po_code text,
               party text, description text, amount numeric, items jsonb)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH d AS (
    SELECT l.account_id, je.source_table, je.source_id,
           min(je.entry_date) AS entry_date,
           sum(l.debit - l.credit) AS net,
           (array_agg(je.description ORDER BY je.created_at, je.id))[1] AS je_desc,
           (array_agg(l.notes ORDER BY je.created_at, je.id)
              FILTER (WHERE l.notes IS NOT NULL AND l.notes <> 'Reversed'))[1] AS note
      FROM journal_lines l
      JOIN journal_entries je ON je.id = l.journal_entry_id
      JOIN chart_of_accounts c ON c.id = l.account_id AND c.nature IN ('Revenue', 'Expense')
     WHERE l.project_id = p_project
       AND (p_account IS NULL OR l.account_id = p_account)
       AND je.entry_type::text NOT IN ('opening_balance', 'closing')
       AND (SELECT can_see_project_costs(p_project))
     GROUP BY l.account_id, je.source_table, je.source_id
    HAVING round(sum(l.debit - l.credit), 2) <> 0
  ), src AS (
    SELECT d.*,
           CASE WHEN d.source_table IN ('expenses', 'expense_accrual', 'expense_po_vat_adjust',
                                        'expense_reclass', 'expense_payment_reversed') THEN d.source_id
                WHEN d.source_table = 'expense_payments'
                  THEN (SELECT ep.expense_id FROM expense_payments ep WHERE ep.id = d.source_id) END AS expense_id,
           CASE WHEN d.source_table IN ('sale_invoice', 'sales', 'sale_vat_reclass', 'sale_receipt_split')
                THEN d.source_id END AS sale_id
      FROM d
  )
  SELECT ca.id, ca.account_code, ca.account_name, ca.nature,
         s.source_table, s.source_id,
         COALESCE(g.received_at::date, e.date, sa.date, s.entry_date),
         CASE s.source_table
           WHEN 'grn_cost' THEN 'Goods received'
           WHEN 'expenses' THEN 'Expense paid'
           WHEN 'expense_accrual' THEN 'Bill approved'
           WHEN 'expense_po_vat_adjust' THEN 'PO VAT and withholding'
           WHEN 'expense_reclass' THEN 'Reclassified'
           WHEN 'expense_payments' THEN 'Payment'
           WHEN 'expense_payment_reversed' THEN 'Payment reversed'
           WHEN 'sale_invoice' THEN 'Invoice'
           WHEN 'sales' THEN 'Sale'
           WHEN 'sale_vat_reclass' THEN 'VAT out of revenue'
           WHEN 'sale_receipt_split' THEN 'Kept back by the client'
           WHEN 'petty_cash_transactions' THEN 'Petty cash'
           ELSE initcap(replace(COALESCE(s.source_table, 'journal'), '_', ' '))
         END,
         COALESCE(g.grn_code, e.expense_code, sa.invoice_number),
         CASE WHEN g.id IS NOT NULL THEN '/goods-received/' || g.id
              WHEN e.id IS NOT NULL THEN '/expenses/' || e.id
              WHEN sa.id IS NOT NULL THEN '/sales/' || sa.id
              WHEN pc.id IS NOT NULL THEN '/petty-cash/' || pc.float_id END,
         sb.id, sb.bundle_code,
         COALESCE(v.vendor_name, sb.vendor_name, e.vendors_name, cl.client_name),
         CASE WHEN g.id IS NOT NULL THEN NULL
              ELSE COALESCE(NULLIF(btrim(e.item_service_description), ''), sa.sales_description,
                            pc.purpose, s.note, s.je_desc) END,
         round(CASE WHEN ca.nature = 'Revenue' THEN -s.net ELSE s.net END, 2),
         COALESCE(gi.items, pi.items)
    FROM src s
    JOIN chart_of_accounts ca ON ca.id = s.account_id
    LEFT JOIN goods_received_notes g ON s.source_table = 'grn_cost' AND g.id = s.source_id
    LEFT JOIN expenses e ON e.id = s.expense_id
    LEFT JOIN sales sa ON sa.id = s.sale_id
    LEFT JOIN clients cl ON cl.id = sa.client_id
    LEFT JOIN petty_cash_transactions pc ON s.source_table = 'petty_cash_transactions' AND pc.id = s.source_id
    LEFT JOIN sourcing_bundles sb ON sb.id = COALESCE(g.sourcing_bundle_id, e.sourcing_bundle_id)
    LEFT JOIN vendors v ON v.id = COALESCE(sb.vendor_id, e.vendor_id)
    -- A GRN's items under this account, scaled to what was booked.
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
               'name', x.item_name, 'qty', x.quantity, 'unit', x.unit,
               'unit_cost', round(x.unit_cost * x.k, 2), 'amount', round(x.amount * x.k, 2))
             ORDER BY x.amount DESC) AS items
        FROM (SELECT p.item_name, p.quantity, p.unit_cost, p.amount, oi.unit,
                     s.net / NULLIF(sum(p.amount) OVER (), 0) AS k
                FROM grn_line_postings(g.id, 1, p_project) p
                LEFT JOIN goods_received_note_items gri ON gri.id = p.grn_item_id
                LEFT JOIN sourcing_bundle_items sbi ON sbi.id = gri.sourcing_bundle_item_id
                LEFT JOIN order_items oi ON oi.id = sbi.order_item_id
               WHERE p.account_id = s.account_id AND p.project_id = p_project AND p.amount > 0) x
       WHERE x.k IS NOT NULL
    ) gi ON g.id IS NOT NULL
    -- An expense raised from a PO: the PO's items for this project.
    LEFT JOIN LATERAL (
      SELECT jsonb_agg(jsonb_build_object(
               'name', COALESCE(si.item_name, oi.item_name), 'qty', sbi.quantity_actual, 'unit', oi.unit,
               'unit_cost', sbi.unit_price_actual,
               'amount', round(COALESCE(sbi.quantity_actual, 0) * COALESCE(sbi.unit_price_actual, 0), 2))
             ORDER BY sbi.sort_order, oi.item_name) AS items
        FROM sourcing_bundle_items sbi
        JOIN order_items oi ON oi.id = sbi.order_item_id
        LEFT JOIN orders o ON o.id = oi.order_id
        LEFT JOIN stock_items si ON si.id = oi.stock_item_id
       WHERE sbi.bundle_id = e.sourcing_bundle_id
         AND (o.project_id IS NULL OR o.project_id = p_project)
    ) pi ON g.id IS NULL AND e.sourcing_bundle_id IS NOT NULL
   ORDER BY ca.account_code, 7 DESC NULLS LAST, 15 DESC
$f$;

CREATE OR REPLACE FUNCTION public.project_pl_by_month(p_project uuid)
RETURNS TABLE (month date, invoiced numeric, cost numeric)
LANGUAGE sql STABLE SET search_path TO public AS $f$
  SELECT date_trunc('month', je.entry_date)::date,
         round(sum(CASE WHEN c.nature = 'Revenue' THEN l.credit - l.debit ELSE 0 END), 2),
         round(sum(CASE WHEN c.nature = 'Expense' THEN l.debit - l.credit ELSE 0 END), 2)
    FROM journal_lines l
    JOIN journal_entries je ON je.id = l.journal_entry_id
    JOIN chart_of_accounts c ON c.id = l.account_id AND c.nature IN ('Revenue', 'Expense')
   WHERE l.project_id = p_project
     AND je.entry_type::text NOT IN ('opening_balance', 'closing')
   GROUP BY 1
   ORDER BY 1
$f$;

REVOKE ALL ON FUNCTION public.can_see_project_costs(uuid), public.project_pl_account_detail(uuid, uuid),
  public.project_pl_by_month(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_see_project_costs(uuid), public.project_pl_account_detail(uuid, uuid),
  public.project_pl_by_month(uuid) TO authenticated;
