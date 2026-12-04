-- 563: Money in for several invoices at once — across projects.
--
-- A client pays two or more invoices in one transfer (Ethio Telecom: EFF 2026
-- and Tele Kelemat), each after its own withholding. A line could only settle
-- one invoice, and that invoice took the whole line as received.
--
--   • match_bank_line_to_sales(line, sales, note): one line settles several
--     invoices. Each gets its share: what it was expected to bring after
--     withholding (v_sale_wht), with any difference spread by size — a short
--     payment beyond 1% (charges, deductions) needs a note; more than the
--     invoices' full amounts is refused. Each invoice is then settled as a
--     single one is (match_sale_share_to_transfer): paid, its share received,
--     the rest withheld by the client — so each is booked on its own project.
--   • bank_line_sale_combos(line): the clients' open invoices that add up to
--     the line (two or more, after withholding or in full). Offered as kind
--     'sales' (its target the line itself) through bank_party_records, so
--     suggestions, automatic matching (the client known by account and the
--     sum exact) and the queue's "Confirm all" see it.
--   • bank_line_sale_options(line): open invoices to pick from by hand — the
--     payer's first, then everyone's — with what each should bring.

SET search_path TO public;

-- What an invoice is expected to bring in: its amount less the withholding
-- the client takes when it qualifies.
CREATE OR REPLACE FUNCTION public.sale_expected_receipt(p_sale_id uuid)
RETURNS numeric LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT round(s.amount - CASE WHEN COALESCE(w.qualifies, false) THEN COALESCE(w.expected_wht, 0) ELSE 0 END, 2)
    FROM sales s LEFT JOIN v_sale_wht w ON w.sale_id = s.id WHERE s.id = p_sale_id
$f$;
REVOKE ALL ON FUNCTION public.sale_expected_receipt(uuid) FROM PUBLIC, anon, authenticated;

-- One invoice settled from a transfer, with what it received given (the
-- body of match_sale_to_transfer, which now passes the whole transfer).
CREATE OR REPLACE FUNCTION public.match_sale_share_to_transfer(p_sale_id uuid, p_transfer_id uuid, p_received numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  v_to_account_id uuid; v_transfer_date date; v_ref text;
  v_sale sales%ROWTYPE; v_withheld numeric; v_ms uuid; v_note text;
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can match a sale to a bank line';
  END IF;
  SELECT to_account_id, date, transfer_id_code INTO v_to_account_id, v_transfer_date, v_ref
    FROM transfers WHERE id = p_transfer_id;
  IF v_to_account_id IS NULL AND v_transfer_date IS NULL THEN
    RAISE EXCEPTION 'Transfer % not found', p_transfer_id;
  END IF;
  SELECT * INTO v_sale FROM sales WHERE id = p_sale_id;
  v_withheld := CASE WHEN v_sale.amount - p_received > 1 THEN round(v_sale.amount - p_received, 2) ELSE 0 END;
  UPDATE sales
     SET sales_status  = 'Paid',
         transfer_id   = p_transfer_id,
         account_id    = COALESCE(account_id, v_to_account_id),
         payment_date  = COALESCE(payment_date, v_transfer_date),
         amount_received = p_received,
         withheld_by_client = v_withheld
   WHERE id = p_sale_id;
  SELECT r.milestone_id INTO v_ms FROM client_payment_requests r
    WHERE r.sale_id = p_sale_id AND r.milestone_id IS NOT NULL LIMIT 1;
  IF v_ms IS NOT NULL THEN
    v_note := 'Received by bank transfer' || COALESCE(' ' || v_ref, '') || ' on ' || to_char(v_transfer_date, 'DD Mon YYYY')
      || CASE WHEN v_withheld > 0 THEN '; the client withheld ' || to_char(v_withheld, 'FM999,999,999,990.00') ELSE '' END || '.';
    BEGIN
      PERFORM confirm_milestone_payment(v_ms, p_received, v_transfer_date, v_note);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.match_sale_share_to_transfer(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.match_sale_to_transfer(p_sale_id uuid, p_transfer_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  PERFORM match_sale_share_to_transfer(p_sale_id, p_transfer_id, (SELECT amount FROM transfers WHERE id = p_transfer_id));
END $f$;

CREATE OR REPLACE FUNCTION public.match_bank_line_to_sales(p_line_id uuid, p_sale_ids uuid[], p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  l v_bank_line_status; v_ids uuid[]; v_n int; v_bad text;
  v_exp numeric; v_full numeric; v_diff numeric; v_given numeric := 0; v_big uuid; r record; v_share numeric;
BEGIN
  l := bank_line_guard(p_line_id);
  IF l.direction <> 'credit' THEN RAISE EXCEPTION 'Money going out cannot settle invoices'; END IF;
  SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_sale_ids) x WHERE x IS NOT NULL;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'Pick the invoices this line paid'; END IF;

  SELECT count(*) INTO v_n FROM sales WHERE id = ANY (v_ids);
  IF v_n <> cardinality(v_ids) THEN RAISE EXCEPTION 'Some of the invoices picked no longer exist'; END IF;
  SELECT string_agg(COALESCE(invoice_number, 'an invoice'), ', ') INTO v_bad FROM sales
   WHERE id = ANY (v_ids) AND (transfer_id IS NOT NULL OR COALESCE(is_archived, false) OR sales_status::text <> 'Invoiced');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '% isn''t open for a bank line (paid, matched or archived)', v_bad; END IF;

  CREATE TEMP TABLE IF NOT EXISTS _sale_share (sale_id uuid, amount numeric, expected numeric, share numeric) ON COMMIT DROP;
  DELETE FROM _sale_share;
  INSERT INTO _sale_share SELECT s.id, s.amount, sale_expected_receipt(s.id), 0 FROM sales s WHERE s.id = ANY (v_ids);
  SELECT sum(expected), sum(amount) INTO v_exp, v_full FROM _sale_share;

  IF l.amount - v_full > 1 THEN
    RAISE EXCEPTION 'The line (%) is % more than the invoices picked in full — pick the rest of what it paid',
      to_char(l.amount, 'FM999,999,999,990.00'), to_char(l.amount - v_full, 'FM999,999,999,990.00');
  END IF;
  v_diff := round(l.amount - v_exp, 2);
  IF v_diff < 0 AND -v_diff > greatest(1, l.amount * 0.01) AND NULLIF(btrim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'The line is % less than these invoices should bring after withholding — say why in a note (charges, deductions), or pick differently',
      to_char(-v_diff, 'FM999,999,999,990.00');
  END IF;

  -- Each its expected receipt, the difference spread by size; rounding on the largest.
  UPDATE _sale_share SET share = round(expected + v_diff * expected / NULLIF(v_exp, 0), 2);
  UPDATE _sale_share SET share = least(share, amount);
  SELECT sale_id INTO v_big FROM _sale_share ORDER BY expected DESC LIMIT 1;
  SELECT sum(share) INTO v_given FROM _sale_share;
  UPDATE _sale_share SET share = least(amount, share + round(l.amount - v_given, 2)) WHERE sale_id = v_big;

  IF NULLIF(btrim(p_note), '') IS NOT NULL THEN PERFORM set_config('kuncho.bank_note', btrim(p_note), true); END IF;
  FOR r IN SELECT * FROM _sale_share LOOP
    PERFORM match_sale_share_to_transfer(r.sale_id, l.transfer_id, r.share);
  END LOOP;
  UPDATE bank_statement_lines SET matched_sale_id = v_big, matched_expense_amount = v_full,
    variance_amount = round(l.amount - v_full, 2), match_status = 'matched_sale' WHERE id = p_line_id;
  PERFORM set_config('kuncho.bank_note', '', true);
END $f$;
REVOKE ALL ON FUNCTION public.match_bank_line_to_sales(uuid, uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_bank_line_to_sales(uuid, uuid[], text) TO authenticated;

-- Combinations of a client's open invoices (two or more) that add up to the
-- line: after withholding, or in full, or in between (less withheld than
-- expected). The payer's own invoices when known; otherwise each client's.
CREATE OR REPLACE FUNCTION public.bank_line_sale_combos(p_line_id uuid)
RETURNS TABLE(sale_ids uuid[], label text, detail text, amount numeric, expected numeric, target_date date, score integer, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH RECURSIVE l AS (
    SELECT b.id, b.value_date, COALESCE(b.credit_amount, 0) AS amount, b.counterparty_name AS cp
      FROM bank_statement_lines b WHERE b.id = p_line_id AND COALESCE(b.credit_amount, 0) > 0 AND COALESCE(b.debit_amount, 0) = 0
  ), payer AS (
    SELECT p.id AS client_id, p.how FROM bank_line_payees(p_line_id) p WHERE p.kind = 'client'
  ), inv AS (
    SELECT s.id, s.client_id, s.invoice_number, s.date, s.amount, sale_expected_receipt(s.id) AS expected,
           btrim(pj.project_name) AS project,
           row_number() OVER (PARTITION BY s.client_id ORDER BY s.date, s.id) AS rn,
           (SELECT max(how) FROM payer WHERE payer.client_id = s.client_id) AS how
      FROM l, sales s LEFT JOIN projects pj ON pj.id = s.project_id
     WHERE s.transfer_id IS NULL AND NOT COALESCE(s.is_archived, false) AND s.sales_status::text = 'Invoiced'
       AND s.client_id IS NOT NULL AND s.amount > 0 AND s.date <= l.value_date + 10
       AND (NOT EXISTS (SELECT 1 FROM payer) OR s.client_id IN (SELECT client_id FROM payer))
  ), sub AS (
    SELECT i.client_id, ARRAY[i.id] AS ids, i.rn AS last, i.expected::numeric AS exp, i.amount::numeric AS amt, 1 AS n
      FROM inv i, l WHERE i.expected <= l.amount + 1
    UNION ALL
    SELECT s.client_id, s.ids || i.id, i.rn, s.exp + i.expected, s.amt + i.amount, s.n + 1
      FROM sub s JOIN inv i ON i.client_id = s.client_id AND i.rn > s.last, l
     WHERE s.exp + i.expected <= l.amount + 1 AND s.n < 8
  ), fit AS (
    SELECT s.*, abs(l.amount - s.exp) AS off_exp, abs(l.amount - s.amt) AS off_full
      FROM sub s, l
     WHERE s.n >= 2 AND l.amount BETWEEN s.exp - 1 AND s.amt + 1
  ), ranked AS (
    SELECT f.*, row_number() OVER (ORDER BY least(f.off_exp, f.off_full), f.n) AS k,
           count(*) FILTER (WHERE least(f.off_exp, f.off_full) <= 1) OVER () AS exact_n
      FROM fit f
  )
  SELECT r.ids,
         (SELECT string_agg(i.invoice_number, ' + ' ORDER BY i.date) FROM inv i WHERE i.id = ANY (r.ids)),
         (SELECT max(c.client_name) FROM clients c WHERE c.id = r.client_id) || ' · '
           || (SELECT string_agg(DISTINCT COALESCE(i.project, 'no project'), ', ') FROM inv i WHERE i.id = ANY (r.ids)),
         r.amt, r.exp, (SELECT max(i.date) FROM inv i WHERE i.id = ANY (r.ids)),
         (CASE WHEN least(r.off_exp, r.off_full) <= 1 AND r.exact_n = 1
                    AND (SELECT max(how) FROM inv i WHERE i.id = ANY (r.ids)) IN ('linked', 'paid', 'record') THEN 97
               WHEN least(r.off_exp, r.off_full) <= 1 AND r.exact_n = 1 THEN 90
               ELSE 80 END)::int,
         CASE WHEN EXISTS (SELECT 1 FROM payer) THEN 'Paid by ' || COALESCE(l.cp, 'their account') || '; ' ELSE '' END
           || r.n || ' of their open invoices add up to this line'
           || CASE WHEN r.off_exp <= 1 THEN ', after withholding'
                   WHEN r.off_full <= 1 THEN ', in full (nothing withheld)'
                   ELSE ', with ' || to_char(r.amt - l.amount, 'FM999,999,990.00') || ' withheld' END
    FROM ranked r, l
   WHERE r.k <= 3
   ORDER BY r.k;
$f$;
REVOKE ALL ON FUNCTION public.bank_line_sale_combos(uuid) FROM PUBLIC, anon, authenticated;

-- Open invoices to pick from by hand: the payer's first, the suggested
-- combination ticked.
CREATE OR REPLACE FUNCTION public.bank_line_sale_options(p_line_id uuid)
RETURNS TABLE(sale_id uuid, invoice_number text, client_id uuid, client_name text, project_name text, sale_date date,
              amount numeric, expected numeric, payer boolean, suggested boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH payer AS (SELECT p.id FROM bank_line_payees(p_line_id) p WHERE p.kind = 'client'),
  best AS (SELECT c.sale_ids FROM bank_line_sale_combos(p_line_id) c ORDER BY c.score DESC LIMIT 1)
  SELECT s.id, s.invoice_number, s.client_id, btrim(c.client_name), btrim(pj.project_name), s.date, s.amount,
         sale_expected_receipt(s.id), s.client_id IN (SELECT id FROM payer),
         EXISTS (SELECT 1 FROM best WHERE s.id = ANY (best.sale_ids))
    FROM sales s LEFT JOIN clients c ON c.id = s.client_id LEFT JOIN projects pj ON pj.id = s.project_id
   WHERE COALESCE(get_user_role()::text IN ('admin', 'finance'), false)
     AND s.transfer_id IS NULL AND NOT COALESCE(s.is_archived, false) AND s.sales_status::text = 'Invoiced' AND s.amount > 0
   ORDER BY (s.client_id IN (SELECT id FROM payer)) DESC, c.client_name, s.date;
$f$;
REVOKE ALL ON FUNCTION public.bank_line_sale_options(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bank_line_sale_options(uuid) TO authenticated;

-- A suggestion of kind 'sales' (its target the line) applied.
CREATE OR REPLACE FUNCTION public.apply_bank_line_sales(p_line_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_ids uuid[];
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can reconcile bank lines';
  END IF;
  SELECT c.sale_ids INTO v_ids FROM bank_line_sale_combos(p_line_id) c ORDER BY c.score DESC LIMIT 1;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'No invoices add up to this line any more — pick them by hand'; END IF;
  PERFORM match_bank_line_to_sales(p_line_id, v_ids, NULL);
END $f$;
REVOKE ALL ON FUNCTION public.apply_bank_line_sales(uuid) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE d text;
BEGIN
  -- apply_bank_line_match: kind 'sales'.
  d := pg_get_functiondef('public.apply_bank_line_match(uuid, text, uuid)'::regprocedure);
  IF position('apply_bank_line_sales' IN d) = 0 THEN
    IF position(E'  IF p_kind = ''labour'' THEN PERFORM apply_bank_line_labour(p_line_id, p_target_id); RETURN; END IF;\n' IN d) = 0 THEN
      RAISE EXCEPTION 'apply_bank_line_match: not shaped as expected';
    END IF;
    d := replace(d, E'  IF p_kind = ''labour'' THEN PERFORM apply_bank_line_labour(p_line_id, p_target_id); RETURN; END IF;\n',
      E'  IF p_kind = ''labour'' THEN PERFORM apply_bank_line_labour(p_line_id, p_target_id); RETURN; END IF;\n'
      || E'  -- 563: several invoices paid in one go.\n  IF p_kind = ''sales'' THEN PERFORM apply_bank_line_sales(p_line_id); RETURN; END IF;\n');
    EXECUTE d;
  END IF;

  -- The payer's open items include invoices that add up together.
  d := pg_get_functiondef('public.bank_party_records(uuid)'::regprocedure);
  IF position('bank_line_sale_combos' IN d) = 0 THEN
    IF position(E'    FROM bank_labour_candidates(p_line_id) c;' IN d) = 0 THEN RAISE EXCEPTION 'bank_party_records: not shaped as expected'; END IF;
    d := replace(d, E'    FROM bank_labour_candidates(p_line_id) c;',
      E'    FROM bank_labour_candidates(p_line_id) c\n  UNION ALL\n  -- 563: several invoices in one transfer.\n'
      || E'  SELECT ''sales'', p_line_id, c.label, c.detail, round(c.amount, 2), c.target_date, c.score, c.reason\n'
      || E'    FROM bank_line_sale_combos(p_line_id) c;');
    EXECUTE d;
  END IF;

  -- Lines with no payer named (money through the National Bank's clearing)
  -- still get the combinations among suggestions.
  d := pg_get_functiondef('public.suggest_bank_line_matches(uuid)'::regprocedure);
  IF position('bank_line_sale_combos' IN d) = 0 THEN
    IF position(E'    RETURN QUERY SELECT * FROM suggest_bank_line_matches_core(p_line_id);\n    RETURN;' IN d) = 0 THEN
      RAISE EXCEPTION 'suggest_bank_line_matches: not shaped as expected';
    END IF;
    d := replace(d, E'    RETURN QUERY SELECT * FROM suggest_bank_line_matches_core(p_line_id);\n    RETURN;',
      E'    RETURN QUERY SELECT * FROM (SELECT * FROM suggest_bank_line_matches_core(p_line_id)\n'
      || E'      UNION ALL SELECT ''sales''::text, p_line_id, c.label, c.detail, round(c.amount, 2), c.target_date, c.score, c.reason\n'
      || E'        FROM bank_line_sale_combos(p_line_id) c) z ORDER BY z.score DESC LIMIT 12;\n    RETURN;');
    EXECUTE d;
  END IF;

  -- Automatic matching may settle them (the client known, the sum exact).
  d := pg_get_functiondef('public.auto_reconcile_bank_lines_round(uuid, uuid, date, integer, uuid, integer, boolean)'::regprocedure);
  IF position('''sales''' IN d) = 0 THEN
    IF position(E'''payroll'', ''labour'')' IN d) = 0 THEN RAISE EXCEPTION 'auto_reconcile_bank_lines_round: not shaped as expected'; END IF;
    d := replace(d, E'''payroll'', ''labour'')', E'''payroll'', ''labour'', ''sales'')');
    EXECUTE d;
  END IF;
END $$;

-- ===========================================================================
-- 563b: invoices already marked Paid but never seen in the bank (staff
-- recorded the receipt before the statement came in, or a line was undone)
-- can be settled too — the single-invoice path already accepts them.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.sale_open_for_bank(p_sale_id uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT EXISTS (SELECT 1 FROM sales s WHERE s.id = p_sale_id AND s.transfer_id IS NULL
                   AND NOT COALESCE(s.is_archived, false) AND s.sales_status::text IN ('Invoiced', 'Paid') AND s.amount > 0)
$f$;
REVOKE ALL ON FUNCTION public.sale_open_for_bank(uuid) FROM PUBLIC, anon, authenticated;

DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.match_bank_line_to_sales(uuid, uuid[], text)'::regprocedure);
  IF position('sale_open_for_bank' IN d) = 0 THEN
    IF position($s$WHERE id = ANY (v_ids) AND (transfer_id IS NOT NULL OR COALESCE(is_archived, false) OR sales_status::text <> 'Invoiced');$s$ IN d) = 0 THEN
      RAISE EXCEPTION 'match_bank_line_to_sales: not shaped as expected';
    END IF;
    d := replace(d, $s$WHERE id = ANY (v_ids) AND (transfer_id IS NOT NULL OR COALESCE(is_archived, false) OR sales_status::text <> 'Invoiced');$s$,
                    $s$WHERE id = ANY (v_ids) AND NOT sale_open_for_bank(id);$s$);
    d := replace(d, $s$isn''t open for a bank line (paid, matched or archived)$s$, $s$is already on another bank line, or archived$s$);
    EXECUTE d;
  END IF;

  d := pg_get_functiondef('public.bank_line_sale_combos(uuid)'::regprocedure);
  IF position($s$s.sales_status::text IN ('Invoiced', 'Paid')$s$ IN d) = 0 THEN
    IF position($s$AND s.sales_status::text = 'Invoiced'$s$ IN d) = 0 THEN RAISE EXCEPTION 'bank_line_sale_combos: not shaped as expected'; END IF;
    d := replace(d, $s$AND s.sales_status::text = 'Invoiced'$s$, $s$AND s.sales_status::text IN ('Invoiced', 'Paid')$s$);
    EXECUTE d;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.bank_line_sale_options(uuid);
CREATE FUNCTION public.bank_line_sale_options(p_line_id uuid)
RETURNS TABLE(sale_id uuid, invoice_number text, client_id uuid, client_name text, project_name text, sale_date date,
              amount numeric, expected numeric, payer boolean, suggested boolean, already_paid boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH payer AS (SELECT p.id FROM bank_line_payees(p_line_id) p WHERE p.kind = 'client'),
  best AS (SELECT c.sale_ids FROM bank_line_sale_combos(p_line_id) c ORDER BY c.score DESC LIMIT 1)
  SELECT s.id, s.invoice_number, s.client_id, btrim(c.client_name), btrim(pj.project_name), s.date, s.amount,
         sale_expected_receipt(s.id), s.client_id IN (SELECT id FROM payer),
         EXISTS (SELECT 1 FROM best WHERE s.id = ANY (best.sale_ids)),
         s.sales_status::text = 'Paid'
    FROM sales s LEFT JOIN clients c ON c.id = s.client_id LEFT JOIN projects pj ON pj.id = s.project_id
   WHERE COALESCE(get_user_role()::text IN ('admin', 'finance'), false)
     AND s.transfer_id IS NULL AND NOT COALESCE(s.is_archived, false)
     AND s.sales_status::text IN ('Invoiced', 'Paid') AND s.amount > 0
   ORDER BY (s.client_id IN (SELECT id FROM payer)) DESC, c.client_name, s.date;
$f$;
REVOKE ALL ON FUNCTION public.bank_line_sale_options(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bank_line_sale_options(uuid) TO authenticated;

-- ===========================================================================
-- 563c: the bank line is the truth for where and how much arrived.
--  * The sale takes the line's account (not whatever was typed earlier).
--  * A sale already marked Paid (receipt booked before the statement came,
--    or a line that was undone) has its receipt rebooked to what the line
--    actually brought, so the bank side of the books equals the statement.
-- ===========================================================================
CREATE OR REPLACE FUNCTION public.match_sale_share_to_transfer(p_sale_id uuid, p_transfer_id uuid, p_received numeric)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE
  v_to_account_id uuid; v_transfer_date date; v_ref text;
  v_sale sales%ROWTYPE; v_after sales%ROWTYPE; v_withheld numeric; v_ms uuid; v_note text;
  v_rebook boolean; v_cash_coa uuid; v_wht numeric;
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can match a sale to a bank line';
  END IF;
  SELECT to_account_id, date, transfer_id_code INTO v_to_account_id, v_transfer_date, v_ref
    FROM transfers WHERE id = p_transfer_id;
  IF v_to_account_id IS NULL AND v_transfer_date IS NULL THEN
    RAISE EXCEPTION 'Transfer % not found', p_transfer_id;
  END IF;
  SELECT * INTO v_sale FROM sales WHERE id = p_sale_id;
  v_rebook := v_sale.sales_status::text = 'Paid'
              AND EXISTS (SELECT 1 FROM journal_entries WHERE source_table = 'sales' AND source_id = p_sale_id);
  v_withheld := CASE WHEN v_sale.amount - p_received > 1 THEN round(v_sale.amount - p_received, 2) ELSE 0 END;
  UPDATE sales
     SET sales_status  = 'Paid',
         transfer_id   = p_transfer_id,
         account_id    = COALESCE(v_to_account_id, account_id),
         payment_date  = CASE WHEN v_rebook THEN v_transfer_date ELSE COALESCE(payment_date, v_transfer_date) END,
         amount_received = p_received,
         withheld_by_client = v_withheld
   WHERE id = p_sale_id;

  IF v_rebook THEN
    SELECT * INTO v_after FROM sales WHERE id = p_sale_id;
    SELECT id INTO v_cash_coa FROM chart_of_accounts WHERE linked_account_id = v_after.account_id;
    v_wht := greatest(COALESCE(v_after.withheld_by_client, 0), 0);
    IF v_cash_coa IS NOT NULL THEN
      PERFORM ledger_sync('sales', p_sale_id, v_transfer_date,
        'Payment received: ' || COALESCE(v_after.invoice_number || ' ', '') || COALESCE(v_after.sales_description, ''),
        jsonb_build_array(
          ledger_line(v_cash_coa, p_received, 'Received via ' || (SELECT account_name FROM accounts WHERE id = v_after.account_id), v_after.project_id),
          ledger_line(coa_id('wht_receivable'), v_wht, 'Withheld by the client — certificate due', v_after.project_id),
          ledger_line(coa_id('ar'), -(p_received + v_wht), 'Settles ' || COALESCE(v_after.invoice_number, 'invoice'),
                      v_after.project_id, NULL, v_after.client_id)));
      PERFORM sync_sale_receipt_split(p_sale_id);
    ELSE
      PERFORM log_posting_failure('sales', p_sale_id, 'Rebooking the receipt: the bank account has no ledger account');
    END IF;
  END IF;

  SELECT r.milestone_id INTO v_ms FROM client_payment_requests r
    WHERE r.sale_id = p_sale_id AND r.milestone_id IS NOT NULL LIMIT 1;
  IF v_ms IS NOT NULL THEN
    v_note := 'Received by bank transfer' || COALESCE(' ' || v_ref, '') || ' on ' || to_char(v_transfer_date, 'DD Mon YYYY')
      || CASE WHEN v_withheld > 0 THEN '; the client withheld ' || to_char(v_withheld, 'FM999,999,999,990.00') ELSE '' END || '.';
    BEGIN
      PERFORM confirm_milestone_payment(v_ms, p_received, v_transfer_date, v_note);
    EXCEPTION WHEN OTHERS THEN NULL;
    END;
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.match_sale_share_to_transfer(uuid, uuid, numeric) FROM PUBLIC, anon, authenticated;
