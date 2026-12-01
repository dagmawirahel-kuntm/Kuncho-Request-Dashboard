-- 556: Put old bills' cost on the projects their PO lines were for.
--
-- Bills paid before the change to costing on receipt (520) booked their cost
-- from the bill itself. A bill for a PO that served several projects names
-- no project (GEN-… codes), so its cost landed on no project — and its GRN
-- rightly posts nothing, the cost being booked already. Example:
-- GEN-MULT-20260814-01, PO-2026-0038, ETB 809,700 for Biniyam Residence,
-- Mesob Kitchen and Girma Bar, all on 5139 Mixed materials, no project.
--
-- split_old_bill_onto_projects(expense) posts one adjusting entry, dated the
-- bill's date: it takes back the cost the bill booked to no project, and
-- books it to each PO line's project, under the line item's own ledger
-- (as grn_line_postings, 521; the bill's own account where the item has
-- none), in proportion to the line values so VAT and the bill's adjustments
-- are shared out and the total is unchanged. Nothing about the payment or
-- the vendor balance changes.
--
-- It is ledger_sync'd under 'expense_project_split', so running it again
-- re-posts the same entry from the bill as it stands — and posts nothing
-- (removing the split) if the bill no longer qualifies. Only bills whose
-- every PO line names a project are split; the others need a decision.

SET search_path TO public;

CREATE OR REPLACE FUNCTION public.split_old_bill_onto_projects(p_expense uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  e expenses%ROWTYPE;
  v_code text; v_total numeric; v_base numeric; v_k numeric;
  v_lines jsonb := '[]'::jsonb; v_out jsonb; v_diff numeric; v_missing int;
BEGIN
  SELECT * INTO e FROM expenses WHERE id = p_expense;
  IF NOT FOUND THEN RAISE EXCEPTION 'No such bill'; END IF;
  SELECT bundle_code INTO v_code FROM sourcing_bundles WHERE id = e.sourcing_bundle_id;

  -- Only an old-way PO bill with no project, whose every line names one.
  IF e.sourcing_bundle_id IS NULL OR e.project_id IS NOT NULL
     OR NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_table = 'expenses' AND je.source_id = e.id)
     OR EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_table = 'expense_accrual' AND je.source_id = e.id) THEN
    PERFORM ledger_sync('expense_project_split', e.id, e.date, 'Bill split onto its projects: ' || e.expense_code, '[]'::jsonb, 'adjusting');
    RETURN jsonb_build_object('bill', e.expense_code, 'split', false, 'why', 'not an old-way PO bill with no project');
  END IF;
  SELECT count(*) INTO v_missing
    FROM sourcing_bundle_items sbi JOIN order_items oi ON oi.id = sbi.order_item_id LEFT JOIN orders o ON o.id = oi.order_id
   WHERE sbi.bundle_id = e.sourcing_bundle_id AND o.project_id IS NULL;
  IF v_missing > 0 THEN
    PERFORM ledger_sync('expense_project_split', e.id, e.date, 'Bill split onto its projects: ' || e.expense_code, '[]'::jsonb, 'adjusting');
    RETURN jsonb_build_object('bill', e.expense_code, 'split', false, 'why', v_missing || ' PO lines name no project');
  END IF;

  -- What the bill booked to cost on no project, by account.
  CREATE TEMP TABLE IF NOT EXISTS _booked (account_id uuid, net numeric) ON COMMIT DROP;
  DELETE FROM _booked;
  INSERT INTO _booked
  SELECT l.account_id, sum(l.debit - l.credit)
    FROM journal_entries je
    JOIN journal_lines l ON l.journal_entry_id = je.id
    JOIN chart_of_accounts c ON c.id = l.account_id
   WHERE je.source_id = e.id AND je.source_table IN ('expenses', 'expense_po_vat_adjust', 'expense_reclass')
     AND c.nature = 'Expense' AND l.project_id IS NULL
   GROUP BY l.account_id
  HAVING round(sum(l.debit - l.credit), 2) <> 0;
  SELECT COALESCE(sum(net), 0) INTO v_total FROM _booked;

  -- The PO lines: project, the item's ledger account, value.
  CREATE TEMP TABLE IF NOT EXISTS _po (project_id uuid, account_id uuid, item text, value numeric) ON COMMIT DROP;
  DELETE FROM _po;
  INSERT INTO _po
  SELECT o.project_id,
         COALESCE((SELECT c.id FROM chart_of_accounts c
                    WHERE c.category_id = COALESCE(CASE WHEN ledger_category_usable(si.ledger_category_id) THEN si.ledger_category_id END,
                                                   CASE WHEN ledger_category_usable(sc.parent_category_id) THEN sc.parent_category_id END)
                      AND c.is_postable ORDER BY c.account_code LIMIT 1),
                  (SELECT account_id FROM _booked ORDER BY net DESC LIMIT 1)),
         COALESCE(si.item_name, oi.item_name),
         COALESCE(sbi.quantity_actual, 0) * COALESCE(sbi.unit_price_actual, 0)
    FROM sourcing_bundle_items sbi
    JOIN order_items oi ON oi.id = sbi.order_item_id
    JOIN orders o ON o.id = oi.order_id
    LEFT JOIN sub_categories sc ON sc.id = oi.sub_category_id
    LEFT JOIN stock_items si ON si.id = COALESCE(oi.stock_item_id, stock_item_for_name(oi.item_name, oi.unit))
   WHERE sbi.bundle_id = e.sourcing_bundle_id;
  SELECT COALESCE(sum(value), 0) INTO v_base FROM _po;

  IF v_total <= 0 OR v_base <= 0 THEN
    PERFORM ledger_sync('expense_project_split', e.id, e.date, 'Bill split onto its projects: ' || e.expense_code, '[]'::jsonb, 'adjusting');
    RETURN jsonb_build_object('bill', e.expense_code, 'split', false, 'why', 'nothing booked to no project');
  END IF;
  v_k := v_total / v_base;

  -- Book it to each project and ledger, in proportion; the last cent goes
  -- to the largest line so the entry balances exactly.
  CREATE TEMP TABLE IF NOT EXISTS _to (project_id uuid, account_id uuid, amount numeric, items text) ON COMMIT DROP;
  DELETE FROM _to;
  INSERT INTO _to
  SELECT project_id, account_id, round(sum(value) * v_k, 2), string_agg(item, ', ' ORDER BY item)
    FROM _po GROUP BY project_id, account_id HAVING sum(value) > 0;
  SELECT v_total - sum(amount) INTO v_diff FROM _to;
  UPDATE _to SET amount = amount + v_diff
   WHERE ctid = (SELECT ctid FROM _to ORDER BY amount DESC LIMIT 1);

  SELECT COALESCE(jsonb_agg(ledger_line(t.account_id, t.amount, 'Split from ' || e.expense_code || ': ' || t.items, t.project_id)), '[]'::jsonb)
      || COALESCE((SELECT jsonb_agg(ledger_line(b.account_id, -b.net, 'Taken off no project: ' || e.expense_code)) FROM _booked b), '[]'::jsonb)
    INTO v_lines FROM _to t;

  PERFORM ledger_sync('expense_project_split', e.id, e.date,
                      'Bill split onto its projects: ' || e.expense_code || COALESCE(' · ' || v_code, ''), v_lines, 'adjusting');

  SELECT jsonb_build_object('bill', e.expense_code, 'po', v_code, 'split', true, 'total', round(v_total, 2),
           'to', (SELECT jsonb_agg(jsonb_build_object('project', btrim(p.project_name), 'account', c.account_code || ' ' || c.account_name,
                                                       'amount', t.amount) ORDER BY t.amount DESC)
                    FROM _to t JOIN projects p ON p.id = t.project_id JOIN chart_of_accounts c ON c.id = t.account_id))
    INTO v_out;
  RETURN v_out;
END $f$;

REVOKE ALL ON FUNCTION public.split_old_bill_onto_projects(uuid) FROM PUBLIC, anon, authenticated;
