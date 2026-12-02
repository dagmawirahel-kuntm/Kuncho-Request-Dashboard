-- 560: Bank matching by payee first, and labour paid worker by worker.
--
-- 1. Payee first. Nearly every statement line names the account it paid
--    (107 of CBE's 117 open payments match a staff, vendor or client
--    record). Working out whose account it is took 0.3–0.8 s a line: every
--    call re-read every vendor, staff member and client and cleaned their
--    names and account numbers again. bank_party_directory holds those,
--    cleaned once and kept current by triggers, so bank_account_owners and
--    bank_party_by_name are an indexed look-up — "who is this", the
--    payee's open items (bank_party_records) and every suggestion get
--    faster. Automatic matching now asks the payee's open items first and
--    runs the full search over everything only when that settles nothing.
--
-- 2. Labour paid like salaries. A labour pay batch (LPR, or a bill alone)
--    pays each worker by their own transfer — 4,200 to Buze, 3,500 to
--    Abdirezak through Hadira's account, one transfer for someone on two
--    bills. A line was only ever compared with whole bills and whole
--    batches, so 130 labour bills sat unmatched (one ever matched).
--      • labor_expense_workers.bank_line_id: the line that paid that row.
--      • bank_labour_candidates(line): the rows of the people behind the
--        line's account (or name), in one batch or bill, that add up to it
--        (all of theirs there, else one row), within a 25-birr fee.
--        Offered as kind 'labour' (target: the batch or bill) through
--        bank_party_records, so suggestions, the queue and automatic
--        matching see it.
--      • match_bank_line_to_labour(line, rows, note): settles them. Books:
--        wages payable (2015) per bill project, debited; the bank's cash
--        account credited, on the bank's date — clearing what each bill
--        accrued at approval. The fee is booked as a bank charge, as for
--        salaries. When every worker on a bill is paid, the bill turns paid
--        (batch wire, the bank's date, the payer as for any bill) and its
--        own whole-bill payment posting is skipped: the lines posted it.
--      • Undo (unmatch_bank_line) releases the rows, reverses the posting
--        and puts a bill it had turned paid back to sent.
--      • v_bank_line_status gains 'labour' (reconciled_as) and a labour
--        column; whole-bill and whole-batch suggestions leave out a labour
--        bill once some of its workers are paid line by line.

SET search_path TO public;

-- ═══ 1. The payee directory ═════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.bank_party_directory (
  kind text NOT NULL CHECK (kind IN ('vendor', 'staff', 'client')),
  id uuid NOT NULL,
  name text,
  norm text,
  account_number text
);
COMMENT ON TABLE public.bank_party_directory IS
  'Bank matching (560): each vendor, staff member and client by cleaned name (account_number NULL), and once per account number on their record. Kept by triggers; read by bank_account_owners and bank_party_by_name.';
CREATE INDEX IF NOT EXISTS bank_party_directory_account_idx ON public.bank_party_directory (account_number) WHERE account_number IS NOT NULL;
CREATE INDEX IF NOT EXISTS bank_party_directory_norm_idx ON public.bank_party_directory (norm) WHERE account_number IS NULL;
CREATE INDEX IF NOT EXISTS bank_party_directory_party_idx ON public.bank_party_directory (kind, id);
ALTER TABLE public.bank_party_directory ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bank_party_directory FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.bank_party_directory_refresh(p_kind text, p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  DELETE FROM bank_party_directory WHERE kind = p_kind AND id = p_id;
  IF p_kind = 'vendor' THEN
    INSERT INTO bank_party_directory (kind, id, name, norm, account_number)
    SELECT 'vendor', v.id, btrim(v.vendor_name), bank_party_norm(v.vendor_name), NULL FROM vendors v WHERE v.id = p_id
    UNION ALL
    SELECT 'vendor', v.id, btrim(v.vendor_name), bank_party_norm(v.vendor_name), n
      FROM vendors v CROSS JOIN LATERAL unnest(bank_account_numbers(v.bank_account)) n WHERE v.id = p_id;
  ELSIF p_kind = 'staff' THEN
    INSERT INTO bank_party_directory (kind, id, name, norm, account_number)
    SELECT 'staff', s.id, btrim(s.employee_name), bank_party_norm(s.employee_name), NULL FROM staff s WHERE s.id = p_id
    UNION ALL
    SELECT DISTINCT 'staff', s.id, btrim(s.employee_name), bank_party_norm(s.employee_name), n
      FROM staff s CROSS JOIN LATERAL unnest(bank_account_numbers(s.bank_account)
             || ARRAY(SELECT unnest(bank_account_numbers(x.account_number)) FROM staff_bank_accounts x WHERE x.staff_id = s.id)) n
     WHERE s.id = p_id;
  ELSIF p_kind = 'client' THEN
    INSERT INTO bank_party_directory (kind, id, name, norm, account_number)
    SELECT 'client', k.id, btrim(k.client_name), bank_party_norm(k.client_name), NULL FROM clients k WHERE k.id = p_id;
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.bank_party_directory_refresh(text, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_bank_party_directory()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF TG_TABLE_NAME = 'staff_bank_accounts' THEN
    IF TG_OP <> 'INSERT' THEN PERFORM bank_party_directory_refresh('staff', OLD.staff_id); END IF;
    IF TG_OP <> 'DELETE' THEN PERFORM bank_party_directory_refresh('staff', NEW.staff_id); END IF;
  ELSE
    PERFORM bank_party_directory_refresh(TG_ARGV[0], CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END);
  END IF;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS bank_party_directory ON public.vendors;
CREATE TRIGGER bank_party_directory AFTER INSERT OR DELETE OR UPDATE OF vendor_name, bank_account ON public.vendors
  FOR EACH ROW EXECUTE FUNCTION public.trg_bank_party_directory('vendor');
DROP TRIGGER IF EXISTS bank_party_directory ON public.staff;
CREATE TRIGGER bank_party_directory AFTER INSERT OR DELETE OR UPDATE OF employee_name, bank_account ON public.staff
  FOR EACH ROW EXECUTE FUNCTION public.trg_bank_party_directory('staff');
DROP TRIGGER IF EXISTS bank_party_directory ON public.clients;
CREATE TRIGGER bank_party_directory AFTER INSERT OR DELETE OR UPDATE OF client_name ON public.clients
  FOR EACH ROW EXECUTE FUNCTION public.trg_bank_party_directory('client');
DROP TRIGGER IF EXISTS bank_party_directory ON public.staff_bank_accounts;
CREATE TRIGGER bank_party_directory AFTER INSERT OR DELETE OR UPDATE OF staff_id, account_number ON public.staff_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION public.trg_bank_party_directory();

TRUNCATE public.bank_party_directory;
INSERT INTO public.bank_party_directory (kind, id, name, norm, account_number)
SELECT 'vendor', v.id, btrim(v.vendor_name), bank_party_norm(v.vendor_name), NULL FROM vendors v
UNION ALL
SELECT 'vendor', v.id, btrim(v.vendor_name), bank_party_norm(v.vendor_name), n FROM vendors v CROSS JOIN LATERAL unnest(bank_account_numbers(v.bank_account)) n
UNION ALL
SELECT 'staff', s.id, btrim(s.employee_name), bank_party_norm(s.employee_name), NULL FROM staff s
UNION ALL
SELECT DISTINCT 'staff', s.id, btrim(s.employee_name), bank_party_norm(s.employee_name), n
  FROM staff s CROSS JOIN LATERAL unnest(bank_account_numbers(s.bank_account)
         || ARRAY(SELECT unnest(bank_account_numbers(x.account_number)) FROM staff_bank_accounts x WHERE x.staff_id = s.id)) n
UNION ALL
SELECT 'client', k.id, btrim(k.client_name), bank_party_norm(k.client_name), NULL FROM clients k;

-- The same answers as before (bank_party_is on names), from the directory.
CREATE OR REPLACE FUNCTION public.bank_party_by_name(p_name text, p_money_out boolean)
RETURNS TABLE(kind text, id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH q AS (SELECT bank_party_norm(p_name) AS x WHERE NOT bank_party_clearing(p_name))
  SELECT c.kind, c.id, c.name FROM (
    SELECT d.kind, d.id, d.name,
           CASE d.kind WHEN 'vendor' THEN CASE WHEN p_money_out THEN 1 ELSE 3 END
                       WHEN 'staff' THEN 2 ELSE CASE WHEN p_money_out THEN 4 ELSE 1 END END AS pref
      FROM q JOIN bank_party_directory d ON d.account_number IS NULL AND d.norm IS NOT NULL
     WHERE q.x IS NOT NULL
       AND (d.norm = q.x
            OR (length(d.norm) >= 8 AND d.norm LIKE '% %' AND q.x LIKE '%' || d.norm || '%')
            OR (length(q.x) >= 8 AND d.norm LIKE q.x || '%'))
  ) c
   WHERE COALESCE(get_user_role()::text IN ('admin', 'finance', 'executive'), false)
   ORDER BY c.pref, length(c.name) DESC;
$f$;

CREATE OR REPLACE FUNCTION public.bank_account_owners(p_account text)
RETURNS TABLE(kind text, id uuid, name text, how text, lines integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH a AS (
    SELECT bank_party_digits(p_account) AS n
     WHERE length(bank_party_digits(p_account)) >= 8
       AND COALESCE(get_user_role()::text IN ('admin', 'finance', 'executive'), false)
  ), link AS (
    SELECT CASE WHEN k.vendor_id IS NOT NULL THEN 'vendor' WHEN k.staff_id IS NOT NULL THEN 'staff' ELSE 'client' END AS kind,
           COALESCE(k.vendor_id, k.staff_id, k.client_id) AS id, 'linked'::text AS how, NULL::integer AS lines, 1 AS rank
      FROM bank_payee_links k JOIN a ON k.account_number = a.n
  ), paid AS (
    SELECT p.line_id, p.kind, p.party_id FROM v_bank_line_paid_party p JOIN a ON p.account_number = a.n
  ), hist AS (
    SELECT p.kind, p.party_id AS id, 'paid'::text AS how, count(*)::integer AS lines, 2 AS rank
      FROM paid p WHERE (SELECT count(*) FROM paid o WHERE o.line_id = p.line_id) = 1
     GROUP BY p.kind, p.party_id
  ), rec AS (
    SELECT DISTINCT d.kind, d.id, 'record'::text AS how, NULL::integer AS lines, 3 AS rank
      FROM bank_party_directory d JOIN a ON d.account_number = a.n
     WHERE d.kind IN ('vendor', 'staff')
  ), found AS (
    SELECT * FROM link
    UNION ALL
    SELECT * FROM (SELECT DISTINCT ON (u.kind, u.id) u.* FROM (SELECT * FROM hist UNION ALL SELECT * FROM rec) u
                    ORDER BY u.kind, u.id, u.rank) z
     WHERE NOT EXISTS (SELECT 1 FROM link)
  )
  SELECT f.kind, f.id, btrim(COALESCE(v.vendor_name, s.employee_name, c.client_name)), f.how, f.lines
    FROM found f
    LEFT JOIN vendors v ON f.kind = 'vendor' AND v.id = f.id
    LEFT JOIN staff s ON f.kind = 'staff' AND s.id = f.id
    LEFT JOIN clients c ON f.kind = 'client' AND c.id = f.id
   ORDER BY f.rank, f.lines DESC NULLS LAST;
$f$;

-- ═══ 2. Labour paid worker by worker ════════════════════════════════════════
ALTER TABLE public.labor_expense_workers ADD COLUMN IF NOT EXISTS bank_line_id uuid
  REFERENCES public.bank_statement_lines(id) ON DELETE SET NULL;
COMMENT ON COLUMN public.labor_expense_workers.bank_line_id IS
  'The bank statement line that paid this worker''s share (560). Set by match_bank_line_to_labour only.';
CREATE INDEX IF NOT EXISTS labor_expense_workers_bank_line_idx ON public.labor_expense_workers (bank_line_id) WHERE bank_line_id IS NOT NULL;

-- The view: what a line paid on labour pay, and 'labour' as what it settles.
DO $$
DECLARE d text;
BEGIN
  d := pg_get_viewdef('public.v_bank_line_status'::regclass, true);
  IF position('AS labour' IN d) > 0 THEN RETURN; END IF;
  IF position(E'\n           FROM base b_1\n        )' IN d) = 0
     OR position(E'WHEN lk.payroll IS NOT NULL THEN ''payroll''::text' IN d) = 0
     OR position(E'WHEN lk.payroll IS NOT NULL THEN (lk.payroll ->> ''amount''::text)::numeric' IN d) = 0
     OR position(E'    b.counterparty_account\n   FROM base b' IN d) = 0 THEN
    RAISE EXCEPTION 'v_bank_line_status is not shaped as expected; add labour by hand';
  END IF;
  d := replace(d, E'\n           FROM base b_1\n        )',
    E',\n            ( SELECT jsonb_build_object(''label'', string_agg(DISTINCT COALESCE(bp.payment_code, e.expense_code), '', '') || '' · '' || string_agg(DISTINCT btrim(s.employee_name), '', ''), ''amount'', sum(w.subtotal), ''expense_ids'', jsonb_agg(DISTINCT e.id))'
    || E'\n                   FROM labor_expense_workers w JOIN expenses e ON e.id = w.expense_id JOIN staff s ON s.id = w.staff_id'
    || E'\n                     LEFT JOIN batch_payment_expenses bx ON bx.expense_id = e.id LEFT JOIN batch_payments bp ON bp.id = bx.batch_payment_id'
    || E'\n                  WHERE w.bank_line_id = b_1.id HAVING count(*) > 0) AS labour'
    || E'\n           FROM base b_1\n        )');
  d := replace(d, E'WHEN lk.payroll IS NOT NULL THEN ''payroll''::text',
    E'WHEN lk.payroll IS NOT NULL THEN ''payroll''::text\n            WHEN lk.labour IS NOT NULL THEN ''labour''::text');
  d := replace(d, E'WHEN lk.payroll IS NOT NULL THEN (lk.payroll ->> ''amount''::text)::numeric',
    E'WHEN lk.payroll IS NOT NULL THEN (lk.payroll ->> ''amount''::text)::numeric\n            WHEN lk.labour IS NOT NULL THEN (lk.labour ->> ''amount''::text)::numeric');
  d := replace(d, E'    b.counterparty_account\n   FROM base b', E'    b.counterparty_account,\n    lk.labour\n   FROM base b');
  EXECUTE 'CREATE OR REPLACE VIEW public.v_bank_line_status WITH (security_invoker = true) AS ' || d;
END $$;

CREATE OR REPLACE FUNCTION public.bank_line_target_label(s v_bank_line_status)
RETURNS text LANGUAGE sql STABLE SET search_path TO public AS $f$
  SELECT CASE s.reconciled_as
    WHEN 'batch'    THEN s.batch ->> 'label'
    WHEN 'expense'  THEN (SELECT string_agg(x ->> 'label', ', ') FROM jsonb_array_elements(s.expenses) x)
    WHEN 'sale'     THEN (SELECT string_agg(x ->> 'label', ', ') FROM jsonb_array_elements(s.sales) x)
    WHEN 'payroll'  THEN s.payroll ->> 'label'
    WHEN 'labour'   THEN 'Labour pay: ' || (s.labour ->> 'label')
    WHEN 'vrf'      THEN s.vrf ->> 'label'
    WHEN 'internal' THEN 'Transfer ' || CASE WHEN s.direction = 'debit' THEN 'to ' ELSE 'from ' END || COALESCE(s.internal ->> 'account_name', 'another account')
    WHEN 'classified' THEN initcap(replace(s.classification, '_', ' '))
    ELSE s.reconciled_as END
$f$;

-- Who is behind a line: the staff on its account (several when a leader is
-- paid for a gang, or a record was made twice), else by name.
CREATE OR REPLACE FUNCTION public.bank_line_staff(p_line_id uuid)
RETURNS TABLE(staff_id uuid, how text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH l AS (SELECT counterparty_name AS n, bank_party_digits(counterparty_account) AS a
               FROM bank_statement_lines WHERE id = p_line_id AND NOT bank_party_clearing(counterparty_name)),
  acct AS (
    SELECT d.id AS staff_id, 'account'::text AS how FROM l JOIN bank_party_directory d
      ON d.kind = 'staff' AND d.account_number = l.a WHERE length(l.a) >= 8
    UNION
    SELECT k.staff_id, 'account' FROM l JOIN bank_payee_links k ON k.account_number = l.a AND k.staff_id IS NOT NULL
  )
  SELECT * FROM acct
  UNION ALL
  SELECT b.id, 'name' FROM l, bank_party_by_name(l.n, true) b
   WHERE b.kind = 'staff' AND NOT EXISTS (SELECT 1 FROM acct)
     AND NOT EXISTS (SELECT 1 FROM l, bank_party_directory d WHERE d.account_number = l.a AND d.kind <> 'staff');
$f$;
REVOKE ALL ON FUNCTION public.bank_line_staff(uuid) FROM PUBLIC, anon, authenticated;

-- The labour pay a line could be: per batch (or bill alone), all of these
-- people's open rows there, else one row, within a 25-birr fee.
CREATE OR REPLACE FUNCTION public.bank_labour_candidates(p_line_id uuid)
RETURNS TABLE(group_id uuid, label text, detail text, amount numeric, target_date date, row_ids uuid[], ready boolean, score integer, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH l AS (
    SELECT b.id, b.value_date, COALESCE(b.debit_amount, 0) AS amount, b.counterparty_name AS cp
      FROM bank_statement_lines b WHERE b.id = p_line_id AND COALESCE(b.debit_amount, 0) > 0
  ), who AS (SELECT * FROM bank_line_staff(p_line_id)
  ), r AS (
    SELECT w.id AS row_id, w.subtotal, w.staff_id, btrim(s.employee_name) AS name, e.id AS expense_id, e.expense_code,
           e.payment_state <> 'unpaid' AS ready, COALESCE(bx.batch_payment_id, e.id) AS gid,
           COALESCE(bp.payment_code, e.expense_code) AS glabel, COALESCE(e.rollup_period_end, e.date) AS d,
           btrim(p.project_name) AS project, (SELECT max(how) FROM who WHERE who.staff_id = w.staff_id) AS how
      FROM l, labor_expense_workers w
      JOIN expenses e ON e.id = w.expense_id
      JOIN staff s ON s.id = w.staff_id
      LEFT JOIN projects p ON p.id = e.project_id
      LEFT JOIN batch_payment_expenses bx ON bx.expense_id = e.id
      LEFT JOIN batch_payments bp ON bp.id = bx.batch_payment_id
     WHERE w.staff_id IN (SELECT staff_id FROM who) AND w.bank_line_id IS NULL AND COALESCE(w.subtotal, 0) > 0
       AND e.expense_type = 'labor_payment' AND NOT COALESCE(e.is_archived, false)
       AND e.transfer_id IS NULL AND NOT e.in_parts AND e.approval_status::text <> 'rejected'
       AND e.payment_state IN ('unpaid', 'approved_to_pay', 'sent')
       AND COALESCE(e.rollup_period_end, e.date) BETWEEN l.value_date - 150 AND l.value_date + 10
  ), grp AS (   -- everyone of theirs in a batch or bill
    SELECT r.gid, max(r.glabel) AS glabel, array_agg(r.row_id ORDER BY r.row_id) AS rows, sum(r.subtotal) AS total,
           bool_and(r.ready) AS ready, max(r.d) AS d, min(r.how) AS how, count(*) AS n
      FROM r GROUP BY r.gid
  ), one AS (   -- one row, when the whole group doesn't add up
    SELECT DISTINCT ON (r.gid) r.gid, r.glabel, ARRAY[r.row_id] AS rows, r.subtotal AS total, r.ready, r.d, r.how, 1::bigint AS n
      FROM r, l
     WHERE (l.amount - r.subtotal) BETWEEN -0.01 AND 25
       AND NOT EXISTS (SELECT 1 FROM grp g WHERE g.gid = r.gid AND (l.amount - g.total) BETWEEN -0.01 AND 25)
     ORDER BY r.gid, r.d, r.expense_code
  ), c AS (
    SELECT g.* FROM grp g, l WHERE (l.amount - g.total) BETWEEN -0.01 AND 25
    UNION ALL SELECT * FROM one
  )
  SELECT c.gid, c.glabel,
         (SELECT string_agg(DISTINCT r.name, ', ') FROM r WHERE r.row_id = ANY (c.rows))
           || ' · ' || (SELECT string_agg(DISTINCT r.expense_code, ', ') FROM r WHERE r.row_id = ANY (c.rows))
           || COALESCE(' · ' || (SELECT string_agg(DISTINCT r.project, ', ') FROM r WHERE r.row_id = ANY (c.rows)), ''),
         c.total, c.d, c.rows, c.ready,
         (CASE WHEN NOT c.ready THEN 50 WHEN c.how = 'account' THEN 97 ELSE 95 END)::int,
         'Paid to ' || COALESCE(l.cp, 'their account')
           || CASE c.how WHEN 'account' THEN ' (their account on record)' ELSE ' (same name)' END
           || '; their labour pay on ' || c.glabel
           || CASE WHEN c.n > 1 THEN ' (' || c.n || ' rows)' ELSE '' END
           || CASE WHEN abs(l.amount - c.total) <= 0.01 THEN ', same amount' ELSE ', amount plus a ' || round(l.amount - c.total, 2) || ' fee' END
           || CASE WHEN NOT c.ready THEN ' — the bill isn''t approved for payment yet: approve it, then match' ELSE '' END
    FROM c, l;
$f$;
REVOKE ALL ON FUNCTION public.bank_labour_candidates(uuid) FROM PUBLIC, anon, authenticated;

-- Books for a line that paid labour rows: wages payable per bill project,
-- against the bank. Nothing outside the current year (as for salaries).
CREATE OR REPLACE FUNCTION public.labour_post_bank_line(p_line_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE l bank_statement_lines%ROWTYPE; v_cash uuid; v_lines jsonb := '[]'::jsonb; v_codes text; v_total numeric;
BEGIN
  SELECT * INTO l FROM bank_statement_lines WHERE id = p_line_id;
  IF l.id IS NULL THEN RETURN; END IF;
  SELECT string_agg(DISTINCT COALESCE(bp.payment_code, e.expense_code), ', '), COALESCE(sum(w.subtotal), 0)
    INTO v_codes, v_total
    FROM labor_expense_workers w JOIN expenses e ON e.id = w.expense_id
    LEFT JOIN batch_payment_expenses bx ON bx.expense_id = e.id LEFT JOIN batch_payments bp ON bp.id = bx.batch_payment_id
   WHERE w.bank_line_id = p_line_id;
  BEGIN
    IF v_total > 0 AND in_current_fy(l.value_date) THEN
      SELECT id INTO v_cash FROM chart_of_accounts WHERE linked_account_id = l.account_id;
      IF v_cash IS NULL THEN
        PERFORM log_posting_failure('labour_bank_line', p_line_id, 'No ledger cash account is linked to this bank account');
        RETURN;
      END IF;
      SELECT jsonb_agg(ledger_line(coa_id('wages_payable'), x.amt, 'Labour pay sent', x.project_id))
        INTO v_lines
        FROM (SELECT e.project_id, round(sum(w.subtotal), 2) AS amt
                FROM labor_expense_workers w JOIN expenses e ON e.id = w.expense_id
               WHERE w.bank_line_id = p_line_id GROUP BY e.project_id) x;
      v_lines := v_lines || jsonb_build_array(ledger_line(v_cash, -round(v_total, 2), 'Labour pay sent'));
    END IF;
    PERFORM ledger_sync('labour_bank_line', p_line_id, l.value_date, 'Labour paid: ' || COALESCE(v_codes, 'labour pay'), COALESCE(v_lines, '[]'::jsonb));
  EXCEPTION WHEN OTHERS THEN
    PERFORM log_posting_failure('labour_bank_line', p_line_id, SQLERRM);
  END;
END $f$;
REVOKE ALL ON FUNCTION public.labour_post_bank_line(uuid) FROM PUBLIC, anon, authenticated;

-- A bill whose every worker is paid by bank lines is paid: batch wire, the
-- last line's date and account, and a payer as for any bill (the one named
-- now, else the account's usual payer; never its approver).
CREATE OR REPLACE FUNCTION public.labour_bills_settle(p_expense_ids uuid[], p_account uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE e expenses%ROWTYPE; v_payer uuid; v_date date;
BEGIN
  FOR e IN SELECT * FROM expenses WHERE id = ANY (p_expense_ids) AND payment_state IN ('approved_to_pay', 'sent') FOR UPDATE LOOP
    CONTINUE WHEN EXISTS (SELECT 1 FROM labor_expense_workers w WHERE w.expense_id = e.id AND w.bank_line_id IS NULL AND COALESCE(w.subtotal, 0) > 0);
    SELECT max(b.value_date) INTO v_date FROM labor_expense_workers w JOIN bank_statement_lines b ON b.id = w.bank_line_id WHERE w.expense_id = e.id;
    v_payer := e.disbursed_by;
    IF v_payer IS NULL THEN
      v_payer := COALESCE(NULLIF(current_setting('kuncho.bank_payer', true), '')::uuid,
                          (SELECT default_payer_id FROM accounts WHERE id = p_account));
      IF v_payer IS NULL THEN
        RAISE EXCEPTION 'Say who made this payment: % is approved, but nobody is recorded as paying it', COALESCE(e.expense_code, 'the labour bill');
      END IF;
      IF v_payer = e.finance_approved_by THEN
        RAISE EXCEPTION '% approved % — say who else made the payment',
          COALESCE((SELECT full_name FROM user_profiles WHERE id = v_payer), 'The payer'), COALESCE(e.expense_code, 'the labour bill');
      END IF;
    END IF;
    UPDATE expenses SET payment_state = 'paid', payment_method = 'batch_wire', account_id = p_account,
           disbursed_by = v_payer, paid_date = v_date, bank_date = v_date
     WHERE id = e.id;
  END LOOP;
END $f$;
REVOKE ALL ON FUNCTION public.labour_bills_settle(uuid[], uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.match_bank_line_to_labour(p_line_id uuid, p_row_ids uuid[], p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE l v_bank_line_status; v_ids uuid[]; v_n int; v_net numeric; v_diff numeric; v_bad text; v_bills uuid[];
BEGIN
  l := bank_line_guard(p_line_id);
  IF l.direction <> 'debit' THEN RAISE EXCEPTION 'Money coming in cannot pay labour'; END IF;
  SELECT array_agg(DISTINCT x) INTO v_ids FROM unnest(p_row_ids) x WHERE x IS NOT NULL;
  IF v_ids IS NULL THEN RAISE EXCEPTION 'Pick who this line paid'; END IF;

  SELECT count(*), COALESCE(sum(w.subtotal), 0), array_agg(DISTINCT w.expense_id) INTO v_n, v_net, v_bills
    FROM labor_expense_workers w WHERE w.id = ANY (v_ids);
  IF v_n <> cardinality(v_ids) THEN RAISE EXCEPTION 'Some of the labour pay picked no longer exists'; END IF;
  SELECT string_agg(btrim(s.employee_name), ', ') INTO v_bad FROM labor_expense_workers w JOIN staff s ON s.id = w.staff_id
   WHERE w.id = ANY (v_ids) AND w.bank_line_id IS NOT NULL;
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '% already paid by another bank line', v_bad; END IF;
  SELECT string_agg(DISTINCT e.expense_code, ', ') INTO v_bad FROM labor_expense_workers w JOIN expenses e ON e.id = w.expense_id
   WHERE w.id = ANY (v_ids) AND (e.expense_type <> 'labor_payment' OR COALESCE(e.is_archived, false) OR e.transfer_id IS NOT NULL OR e.in_parts);
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '% can''t be paid worker by worker', v_bad; END IF;
  SELECT string_agg(DISTINCT e.expense_code, ', ') INTO v_bad FROM labor_expense_workers w JOIN expenses e ON e.id = w.expense_id
   WHERE w.id = ANY (v_ids) AND e.payment_state NOT IN ('approved_to_pay', 'sent');
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION '% isn''t approved for payment yet — approve it, then match', v_bad; END IF;

  v_diff := round(l.amount - v_net, 2);
  IF v_diff < -0.01 THEN
    RAISE EXCEPTION 'The pay picked is %, more than the line (%)', to_char(v_net, 'FM999,999,999,990.00'), to_char(l.amount, 'FM999,999,999,990.00');
  END IF;
  IF v_diff > 25 AND NULLIF(btrim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'The line is % more than the pay picked — pick who else it paid, or say why in a note', to_char(v_diff, 'FM999,999,990.00');
  END IF;

  UPDATE labor_expense_workers SET bank_line_id = p_line_id WHERE id = ANY (v_ids);
  UPDATE bank_statement_lines SET matched_expense_amount = v_net, variance_amount = v_diff, match_status = 'manual' WHERE id = p_line_id;
  PERFORM labour_post_bank_line(p_line_id);
  IF NULLIF(btrim(p_note), '') IS NOT NULL THEN
    UPDATE journal_entries SET description = description || ' — ' || btrim(p_note)
     WHERE source_table = 'labour_bank_line' AND source_id = p_line_id;
  END IF;
  PERFORM labour_bills_settle(v_bills, l.account_id);
  IF COALESCE(current_setting('kuncho.bank_auto', true), '') <> 'on' THEN
    PERFORM sync_bank_line_charges(NULL, p_line_id);
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.match_bank_line_to_labour(uuid, uuid[], text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.match_bank_line_to_labour(uuid, uuid[], text) TO authenticated;

-- A suggestion of kind 'labour' (its target the batch or bill) applied.
CREATE OR REPLACE FUNCTION public.apply_bank_line_labour(p_line_id uuid, p_group_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_rows uuid[];
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can reconcile bank lines';
  END IF;
  SELECT c.row_ids INTO v_rows FROM bank_labour_candidates(p_line_id) c WHERE c.group_id = p_group_id
   ORDER BY cardinality(c.row_ids) DESC LIMIT 1;
  IF v_rows IS NULL THEN RAISE EXCEPTION 'That labour pay no longer adds up to this line — pick who it paid'; END IF;
  PERFORM match_bank_line_to_labour(p_line_id, v_rows, NULL);
END $f$;
REVOKE ALL ON FUNCTION public.apply_bank_line_labour(uuid, uuid) FROM PUBLIC, anon, authenticated;

-- The open labour rows behind a line, for picking by hand.
CREATE OR REPLACE FUNCTION public.bank_line_labour_rows(p_line_id uuid)
RETURNS TABLE(row_id uuid, staff_id uuid, name text, how text, expense_id uuid, expense_code text, batch_code text,
              project_name text, period_end date, amount numeric, ready boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT w.id, w.staff_id, btrim(s.employee_name), who.how, e.id, e.expense_code, bp.payment_code,
         btrim(p.project_name), COALESCE(e.rollup_period_end, e.date), w.subtotal, e.payment_state <> 'unpaid'
    FROM bank_line_staff(p_line_id) who
    JOIN labor_expense_workers w ON w.staff_id = who.staff_id
    JOIN expenses e ON e.id = w.expense_id
    JOIN staff s ON s.id = w.staff_id
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN batch_payment_expenses bx ON bx.expense_id = e.id
    LEFT JOIN batch_payments bp ON bp.id = bx.batch_payment_id
   WHERE COALESCE(get_user_role()::text IN ('admin', 'finance'), false)
     AND w.bank_line_id IS NULL AND COALESCE(w.subtotal, 0) > 0
     AND e.expense_type = 'labor_payment' AND NOT COALESCE(e.is_archived, false)
     AND e.transfer_id IS NULL AND NOT e.in_parts AND e.approval_status::text <> 'rejected'
     AND e.payment_state IN ('unpaid', 'approved_to_pay', 'sent')
   ORDER BY COALESCE(e.rollup_period_end, e.date) DESC, e.expense_code, s.employee_name;
$f$;
REVOKE ALL ON FUNCTION public.bank_line_labour_rows(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bank_line_labour_rows(uuid) TO authenticated;

-- Undoing a labour line: rows free again, posting reversed, a bill it had
-- turned paid back to sent (the bank lines were its payment).
CREATE OR REPLACE FUNCTION public.labour_release_bank_line(p_line_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_bills uuid[]; l bank_statement_lines%ROWTYPE;
BEGIN
  SELECT array_agg(DISTINCT expense_id) INTO v_bills FROM labor_expense_workers WHERE bank_line_id = p_line_id;
  IF v_bills IS NULL THEN RETURN; END IF;
  SELECT * INTO l FROM bank_statement_lines WHERE id = p_line_id;
  PERFORM set_config('kuncho.expense_admin_op', 'on', true);
  UPDATE expenses SET payment_state = 'sent', payment_method = 'batch_wire'
   WHERE id = ANY (v_bills) AND payment_state = 'paid' AND payment_method = 'batch_wire'
     AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_table = 'expenses' AND je.source_id = expenses.id);
  PERFORM set_config('kuncho.expense_admin_op', 'off', true);
  UPDATE labor_expense_workers SET bank_line_id = NULL WHERE bank_line_id = p_line_id;
  PERFORM ledger_sync('labour_bank_line', p_line_id, l.value_date, 'Labour payment undone', '[]'::jsonb);
END $f$;
REVOKE ALL ON FUNCTION public.labour_release_bank_line(uuid) FROM PUBLIC, anon, authenticated;

-- Patches to existing functions, each checked to apply exactly once.
DO $$
DECLARE d text; n int;
BEGIN
  -- apply_bank_line_match: kind 'labour'.
  d := pg_get_functiondef('public.apply_bank_line_match(uuid, text, uuid)'::regprocedure);
  IF position('apply_bank_line_labour' IN d) = 0 THEN
    n := (length(d) - length(replace(d, E'BEGIN\n  l := bank_line_guard(p_line_id);\n', ''))) / length(E'BEGIN\n  l := bank_line_guard(p_line_id);\n');
    IF n <> 1 THEN RAISE EXCEPTION 'apply_bank_line_match: start not found once (%)', n; END IF;
    d := replace(d, E'BEGIN\n  l := bank_line_guard(p_line_id);\n',
      E'BEGIN\n  -- 560: labour pay, worker by worker.\n  IF p_kind = ''labour'' THEN PERFORM apply_bank_line_labour(p_line_id, p_target_id); RETURN; END IF;\n  l := bank_line_guard(p_line_id);\n');
    EXECUTE d;
  END IF;

  -- unmatch_bank_line: release labour rows first.
  d := pg_get_functiondef('public.unmatch_bank_line(uuid, text)'::regprocedure);
  IF position('labour_release_bank_line' IN d) = 0 THEN
    IF position(E'  ELSE\n    UPDATE batch_payments SET transfer_id = NULL WHERE transfer_id = l.transfer_id;' IN d) = 0 THEN
      RAISE EXCEPTION 'unmatch_bank_line: not shaped as expected';
    END IF;
    d := replace(d, E'  ELSE\n    UPDATE batch_payments SET transfer_id = NULL WHERE transfer_id = l.transfer_id;',
      E'  ELSE\n    PERFORM labour_release_bank_line(p_line_id);\n    UPDATE batch_payments SET transfer_id = NULL WHERE transfer_id = l.transfer_id;');
    EXECUTE d;
  END IF;

  -- The bill's own whole payment posting stays out when its workers were
  -- paid by bank lines (labour_bank_line posted it).
  d := pg_get_functiondef('public.post_expense_payment_to_ledger()'::regprocedure);
  IF position('labour_bank_line' IN d) = 0 THEN
    IF position(E'BEGIN\n  v_is_advance_close := ' IN d) = 0 THEN RAISE EXCEPTION 'post_expense_payment_to_ledger: not shaped as expected'; END IF;
    d := replace(d, E'BEGIN\n  v_is_advance_close := ',
      E'BEGIN\n  -- 560: paid worker by worker from bank lines, each posted as labour_bank_line.\n'
      || E'  IF NEW.expense_type = ''labor_payment'' AND NEW.payment_method = ''batch_wire''\n'
      || E'     AND EXISTS (SELECT 1 FROM labor_expense_workers w WHERE w.expense_id = NEW.id AND w.bank_line_id IS NOT NULL)\n'
      || E'     AND NOT EXISTS (SELECT 1 FROM labor_expense_workers w WHERE w.expense_id = NEW.id AND w.bank_line_id IS NULL AND COALESCE(w.subtotal, 0) > 0) THEN\n'
      || E'    RETURN NEW;\n  END IF;\n  v_is_advance_close := ');
    EXECUTE d;
  END IF;

  -- Whole-bill and whole-batch suggestions leave out labour paid line by line.
  d := pg_get_functiondef('public.suggest_bank_line_matches_core(uuid)'::regprocedure);
  IF position('lw.bank_line_id' IN d) = 0 THEN
    IF position(E'      AND NOT EXISTS (SELECT 1 FROM batch_payment_expenses x WHERE x.expense_id = e.id)\n' IN d) = 0
       OR position(E'    WHERE l.direction = ''debit'' AND b.transfer_id IS NULL\n' IN d) = 0 THEN
      RAISE EXCEPTION 'suggest_bank_line_matches_core: not shaped as expected';
    END IF;
    d := replace(d, E'      AND NOT EXISTS (SELECT 1 FROM batch_payment_expenses x WHERE x.expense_id = e.id)\n',
      E'      AND NOT EXISTS (SELECT 1 FROM batch_payment_expenses x WHERE x.expense_id = e.id)\n'
      || E'      AND NOT EXISTS (SELECT 1 FROM labor_expense_workers lw WHERE lw.expense_id = e.id AND lw.bank_line_id IS NOT NULL)\n');
    d := replace(d, E'    WHERE l.direction = ''debit'' AND b.transfer_id IS NULL\n',
      E'    WHERE l.direction = ''debit'' AND b.transfer_id IS NULL\n'
      || E'      AND NOT EXISTS (SELECT 1 FROM batch_payment_expenses x2 JOIN labor_expense_workers lw ON lw.expense_id = x2.expense_id\n'
      || E'                       WHERE x2.batch_payment_id = b.id AND lw.bank_line_id IS NOT NULL)\n');
    EXECUTE d;
  END IF;

  -- The payee's open items include their labour pay.
  d := pg_get_functiondef('public.bank_party_records(uuid)'::regprocedure);
  IF position('bank_labour_candidates' IN d) = 0 THEN
    IF position(E'  FROM f, l;' IN d) = 0 THEN RAISE EXCEPTION 'bank_party_records: not shaped as expected'; END IF;
    d := replace(d, E'  FROM f, l;',
      E'  FROM f, l\n  UNION ALL\n  -- 560: their labour pay, worker by worker.\n'
      || E'  SELECT ''labour'', c.group_id, c.label, c.detail, round(c.amount, 2), c.target_date, c.score, c.reason\n'
      || E'    FROM bank_labour_candidates(p_line_id) c;');
    EXECUTE d;
  END IF;
END $$;

-- The fee on a labour line is booked as a bank charge, as for salaries.
DO $$
DECLARE d text; v_opts text;
BEGIN
  d := pg_get_viewdef('public.v_bank_line_audit'::regclass, true);
  IF position('''labour''' IN d) > 0 THEN RETURN; END IF;
  IF position(E'ARRAY[''expense''::text, ''batch''::text, ''vrf''::text, ''payroll''::text]' IN d) = 0 THEN
    RAISE EXCEPTION 'v_bank_line_audit: not shaped as expected';
  END IF;
  d := replace(d, E'ARRAY[''expense''::text, ''batch''::text, ''vrf''::text, ''payroll''::text]',
                  E'ARRAY[''expense''::text, ''batch''::text, ''vrf''::text, ''payroll''::text, ''labour''::text]');
  d := replace(d, E'ARRAY[''expense''::text, ''batch''::text, ''vrf''::text])',
                  E'ARRAY[''expense''::text, ''batch''::text, ''vrf''::text, ''labour''::text])');
  SELECT array_to_string(reloptions, ', ') INTO v_opts FROM pg_class WHERE oid = 'public.v_bank_line_audit'::regclass;
  EXECUTE 'CREATE OR REPLACE VIEW public.v_bank_line_audit' || COALESCE(' WITH (' || v_opts || ')', '') || ' AS ' || d;
END $$;
-- Automatic matching (558), now asking the payee first and settling labour.
CREATE OR REPLACE FUNCTION public.auto_reconcile_bank_lines_round(
  p_import_id uuid DEFAULT NULL, p_account_id uuid DEFAULT NULL,
  p_after_date date DEFAULT NULL, p_after_no integer DEFAULT NULL, p_after_line uuid DEFAULT NULL,
  p_budget_ms integer DEFAULT 4000, p_retry_all boolean DEFAULT false)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $function$
DECLARE
  r record; ru record; x record; v_linked boolean; v_done int := 0; v_tried int := 0; v_more boolean := false;
  v_date date := p_after_date; v_no int := p_after_no; v_line uuid := p_after_line; v_account uuid := p_account_id;
  v_budget interval := make_interval(secs => greatest(COALESCE(p_budget_ms, 4000), 500) / 1000.0);
  v_t0 timestamptz := clock_timestamp(); v_started timestamptz; v_waiting int;
  v_other_at timestamptz; v_rules_at timestamptz;
  s_kind text; s_target uuid; s_score int; s2_score int; i int; v_fee record; v_own record; v_still boolean;
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can reconcile bank lines';
  END IF;
  PERFORM set_config('kuncho.bank_auto', 'on', true);
  SELECT greatest((SELECT max(updated_at) FROM batch_payments), (SELECT max(updated_at) FROM payroll)) INTO v_other_at;
  SELECT max(created_at) INTO v_rules_at FROM bank_line_rules WHERE is_active;

  -- On a run's first round: how many open lines are skipped, nothing new.
  IF p_after_date IS NULL AND NOT COALESCE(p_retry_all, false) THEN
    SELECT count(*) INTO v_waiting
      FROM v_bank_line_status st JOIN bank_line_auto_tries t ON t.line_id = st.line_id
     WHERE st.reconciled_as IS NULL AND st.transfer_id IS NOT NULL
       AND (p_import_id IS NULL OR st.import_id = p_import_id)
       AND (p_account_id IS NULL OR st.account_id = p_account_id)
       AND bank_line_auto_need(st.line_id, st.account_id, st.value_date, st.amount,
             bank_ref_norm(COALESCE(st.narration, '') || COALESCE(st.reference, '')), st.counterparty_account,
             t.tried_at, v_other_at, v_rules_at) IS NULL;
  END IF;

  FOR r IN
    SELECT q.* FROM (
      SELECT st.*,
             CASE WHEN COALESCE(p_retry_all, false) THEN 'full'
                  ELSE bank_line_auto_need(st.line_id, st.account_id, st.value_date, st.amount,
                         bank_ref_norm(COALESCE(st.narration, '') || COALESCE(st.reference, '')), st.counterparty_account,
                         t.tried_at, v_other_at, v_rules_at) END AS need
        FROM v_bank_line_status st
        LEFT JOIN bank_line_auto_tries t ON t.line_id = st.line_id
       WHERE st.reconciled_as IS NULL AND st.transfer_id IS NOT NULL
         AND (p_import_id IS NULL OR st.import_id = p_import_id)
         AND (p_account_id IS NULL OR st.account_id = p_account_id)
         AND (p_after_date IS NULL
              OR (st.value_date, st.line_no, st.line_id)
                 > (p_after_date, COALESCE(p_after_no, -1), COALESCE(p_after_line, '00000000-0000-0000-0000-000000000000'::uuid)))
         AND NOT bank_period_closed(st.account_id, st.value_date)) q
     WHERE q.need IS NOT NULL
    ORDER BY q.value_date, q.line_no, q.line_id
  LOOP
    IF v_tried > 0 AND clock_timestamp() - v_t0 > v_budget THEN v_more := true; EXIT; END IF;
    v_tried := v_tried + 1; v_date := r.value_date; v_no := r.line_no; v_line := r.line_id;
    v_started := clock_timestamp();
    SELECT reconciled_as IS NULL INTO v_still FROM v_bank_line_status WHERE line_id = r.line_id;
    CONTINUE WHEN NOT COALESCE(v_still, false);

    IF r.need = 'full' THEN
      IF r.reference_code IS NOT NULL THEN
        BEGIN
          v_linked := bank_link_reference(r.line_id);
        EXCEPTION WHEN OTHERS THEN v_linked := false;
        END;
        IF v_linked THEN v_done := v_done + 1; CONTINUE; END IF;
      END IF;

      IF r.direction = 'debit' AND r.amount <= 1000 THEN
        SELECT * INTO v_fee FROM bank_line_fee(r.line_id);
        IF v_fee.reason IS NOT NULL THEN
          BEGIN
            PERFORM classify_bank_line(r.line_id, 'bank_charge', v_fee.reason); v_done := v_done + 1; CONTINUE;
          EXCEPTION WHEN OTHERS THEN NULL;
          END;
        END IF;
      END IF;

      -- Payee first (560): who the line paid, by its account number, and
      -- what of theirs is open. Only when that settles nothing clearly does
      -- the full search over everything open run.
      s_kind := NULL; s_target := NULL; s_score := NULL; s2_score := NULL; i := 0;
      FOR x IN SELECT m.kind, m.target_id, m.score FROM bank_party_records(r.line_id) m ORDER BY m.score DESC LIMIT 2 LOOP
        i := i + 1;
        IF i = 1 THEN s_kind := x.kind; s_target := x.target_id; s_score := x.score; ELSE s2_score := x.score; END IF;
      END LOOP;
      IF NOT (COALESCE(s_score, 0) >= 95 AND (s2_score IS NULL OR s2_score < 95)) THEN
        s_kind := NULL; s_target := NULL; s_score := NULL; s2_score := NULL; i := 0;
        FOR x IN SELECT m.kind, m.target_id, m.score FROM suggest_bank_line_matches(r.line_id) m ORDER BY m.score DESC LIMIT 2 LOOP
          i := i + 1;
          IF i = 1 THEN s_kind := x.kind; s_target := x.target_id; s_score := x.score; ELSE s2_score := x.score; END IF;
        END LOOP;
      END IF;
      IF s_score >= 95 AND s_kind IN ('expense', 'expense_part', 'batch', 'vrf', 'sale', 'payroll', 'labour') AND (s2_score IS NULL OR s2_score < 95) THEN
        BEGIN
          PERFORM apply_bank_line_match(r.line_id, s_kind, s_target); v_done := v_done + 1; CONTINUE;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;

      SELECT * INTO v_own FROM bank_own_transfer_partner(r.line_id);
      IF v_own.other_line_id IS NOT NULL OR v_own.other_account_id IS NOT NULL THEN
        BEGIN
          PERFORM pair_internal_transfer(r.line_id, v_own.other_line_id, v_own.other_account_id, v_own.reason);
          v_done := v_done + 1; CONTINUE;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END IF;
    END IF;

    SELECT * INTO ru FROM bank_line_rules b
      WHERE b.is_active AND (b.direction IS NULL OR b.direction = r.direction)
        AND (b.account_id IS NULL OR b.account_id = r.account_id)
        AND upper(COALESCE(r.narration, '') || ' ' || COALESCE(r.reference, '') || ' ' || COALESCE(r.transaction_type, ''))
            LIKE '%' || upper(btrim(b.match_text)) || '%'
      ORDER BY length(b.match_text) DESC LIMIT 1;
    IF ru.id IS NOT NULL THEN
      BEGIN
        IF ru.classification = 'internal_transfer' THEN
          PERFORM pair_internal_transfer(r.line_id, NULL, ru.counter_account_id, ru.note);
        ELSE
          PERFORM classify_bank_line(r.line_id, ru.classification, ru.note);
        END IF;
        UPDATE bank_line_rules SET times_applied = times_applied + 1, last_applied_at = now() WHERE id = ru.id;
        v_done := v_done + 1;
        CONTINUE;
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END IF;

    -- Tried, not settled: remember it, as of when this try began.
    INSERT INTO bank_line_auto_tries (line_id, tried_at) VALUES (r.line_id, v_started)
    ON CONFLICT (line_id) DO UPDATE SET tried_at = EXCLUDED.tried_at;
  END LOOP;
  PERFORM set_config('kuncho.bank_auto', 'off', true);

  IF NOT v_more THEN
    IF v_account IS NULL AND p_import_id IS NOT NULL THEN
      SELECT account_id INTO v_account FROM bank_statement_imports WHERE id = p_import_id;
    END IF;
    PERFORM sync_bank_line_charges(v_account, NULL);
  END IF;

  RETURN jsonb_build_object('matched', v_done, 'tried', v_tried, 'more', v_more,
    'after_date', v_date, 'after_no', v_no, 'after_line', v_line, 'waiting', v_waiting);
END $function$;

-- ─── 560c: when one worker's pay fits several weekly batches ────────────────
-- (Workers are often paid the same every week.) The batch whose other
-- workers the bank paid the same day from the same account is the one;
-- the others are still offered (80) but never settled automatically.
CREATE OR REPLACE FUNCTION public.bank_labour_candidates(p_line_id uuid)
RETURNS TABLE(group_id uuid, label text, detail text, amount numeric, target_date date, row_ids uuid[], ready boolean, score integer, reason text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH l AS (
    SELECT b.id, b.account_id, b.value_date, COALESCE(b.debit_amount, 0) AS amount, b.counterparty_name AS cp
      FROM bank_statement_lines b WHERE b.id = p_line_id AND COALESCE(b.debit_amount, 0) > 0
  ), who AS (SELECT * FROM bank_line_staff(p_line_id)
  ), r AS (
    SELECT w.id AS row_id, w.subtotal, w.staff_id, btrim(s.employee_name) AS name, e.id AS expense_id, e.expense_code,
           e.payment_state <> 'unpaid' AS ready, COALESCE(bx.batch_payment_id, e.id) AS gid,
           COALESCE(bp.payment_code, e.expense_code) AS glabel, COALESCE(e.rollup_period_end, e.date) AS d,
           btrim(p.project_name) AS project, (SELECT max(how) FROM who WHERE who.staff_id = w.staff_id) AS how
      FROM l, labor_expense_workers w
      JOIN expenses e ON e.id = w.expense_id
      JOIN staff s ON s.id = w.staff_id
      LEFT JOIN projects p ON p.id = e.project_id
      LEFT JOIN batch_payment_expenses bx ON bx.expense_id = e.id
      LEFT JOIN batch_payments bp ON bp.id = bx.batch_payment_id
     WHERE w.staff_id IN (SELECT staff_id FROM who) AND w.bank_line_id IS NULL AND COALESCE(w.subtotal, 0) > 0
       AND e.expense_type = 'labor_payment' AND NOT COALESCE(e.is_archived, false)
       AND e.transfer_id IS NULL AND NOT e.in_parts AND e.approval_status::text <> 'rejected'
       AND e.payment_state IN ('unpaid', 'approved_to_pay', 'sent')
       AND COALESCE(e.rollup_period_end, e.date) BETWEEN l.value_date - 150 AND l.value_date + 10
  ), grp AS (
    SELECT r.gid, max(r.glabel) AS glabel, array_agg(r.row_id ORDER BY r.row_id) AS rows, sum(r.subtotal) AS total,
           bool_and(r.ready) AS ready, max(r.d) AS d, min(r.how) AS how, count(*) AS n
      FROM r GROUP BY r.gid
  ), one AS (
    SELECT DISTINCT ON (r.gid) r.gid, r.glabel, ARRAY[r.row_id] AS rows, r.subtotal AS total, r.ready, r.d, r.how, 1::bigint AS n
      FROM r, l
     WHERE (l.amount - r.subtotal) BETWEEN -0.01 AND 25
       AND NOT EXISTS (SELECT 1 FROM grp g WHERE g.gid = r.gid AND (l.amount - g.total) BETWEEN -0.01 AND 25)
     ORDER BY r.gid, r.d, r.expense_code
  ), c AS (
    SELECT g.* FROM grp g, l WHERE (l.amount - g.total) BETWEEN -0.01 AND 25
    UNION ALL SELECT * FROM one
  ), mates AS (
    SELECT COALESCE(bx.batch_payment_id, e.id) AS gid, w.staff_id, w.subtotal,
           EXISTS (SELECT 1 FROM l, bank_statement_lines o
                     JOIN bank_party_directory dd ON dd.kind = 'staff' AND dd.id = w.staff_id
                      AND dd.account_number = bank_party_digits(o.counterparty_account)
                    WHERE o.account_id = l.account_id AND o.value_date = l.value_date
                      AND (COALESCE(o.debit_amount, 0) - w.subtotal) BETWEEN -0.01 AND 25) AS paid_that_day
      FROM labor_expense_workers w
      JOIN expenses e ON e.id = w.expense_id
      LEFT JOIN batch_payment_expenses bx ON bx.expense_id = e.id
     WHERE COALESCE(bx.batch_payment_id, e.id) IN (SELECT c.gid FROM c)
       AND e.expense_type = 'labor_payment' AND COALESCE(w.subtotal, 0) > 0
  ), cov AS (
    SELECT m.gid, count(*) FILTER (WHERE m.paid_that_day) AS hit, count(*) AS of
      FROM mates m GROUP BY m.gid
  ), cc AS (
    SELECT c.*, COALESCE(v.hit, 0) AS hit, COALESCE(v.of, 0) AS of,
           COALESCE(v.hit::numeric / NULLIF(v.of, 0), 0) AS share,
           max(COALESCE(v.hit::numeric / NULLIF(v.of, 0), 0)) OVER () AS best_share,
           count(*) OVER () AS options
      FROM c LEFT JOIN cov v ON v.gid = c.gid
  )
  SELECT cc.gid, cc.glabel,
         (SELECT string_agg(DISTINCT r.name, ', ') FROM r WHERE r.row_id = ANY (cc.rows))
           || ' · ' || (SELECT string_agg(DISTINCT r.expense_code, ', ') FROM r WHERE r.row_id = ANY (cc.rows))
           || COALESCE(' · ' || (SELECT string_agg(DISTINCT r.project, ', ') FROM r WHERE r.row_id = ANY (cc.rows)), ''),
         cc.total, cc.d, cc.rows, cc.ready,
         (CASE WHEN NOT cc.ready THEN 50
               WHEN cc.options > 1 AND cc.share < cc.best_share THEN 80
               WHEN cc.how = 'account' THEN 97 ELSE 95 END)::int,
         'Paid to ' || COALESCE(l.cp, 'their account')
           || CASE cc.how WHEN 'account' THEN ' (their account on record)' ELSE ' (same name)' END
           || '; their labour pay on ' || cc.glabel
           || CASE WHEN cc.n > 1 THEN ' (' || cc.n || ' rows)' ELSE '' END
           || CASE WHEN abs(l.amount - cc.total) <= 0.01 THEN ', same amount' ELSE ', amount plus a ' || round(l.amount - cc.total, 2) || ' fee' END
           || CASE WHEN cc.of > 1 THEN '; ' || cc.hit || ' of the ' || cc.of || ' on it were paid that day' ELSE '' END
           || CASE WHEN NOT cc.ready THEN ' — the bill isn''t approved for payment yet: approve it, then match' ELSE '' END
    FROM cc, l;
$f$;
REVOKE ALL ON FUNCTION public.bank_labour_candidates(uuid) FROM PUBLIC, anon, authenticated;

-- ─── 560d: the rows for picking by hand, with their batch and the suggestion ─
DROP FUNCTION IF EXISTS public.bank_line_labour_rows(uuid);
CREATE FUNCTION public.bank_line_labour_rows(p_line_id uuid)
RETURNS TABLE(row_id uuid, staff_id uuid, name text, how text, expense_id uuid, expense_code text, group_id uuid, group_label text,
              project_name text, period_end date, amount numeric, ready boolean, suggested boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH best AS (
    SELECT c.row_ids FROM bank_labour_candidates(p_line_id) c ORDER BY c.score DESC, cardinality(c.row_ids) DESC LIMIT 1
  )
  SELECT w.id, w.staff_id, btrim(s.employee_name), who.how, e.id, e.expense_code,
         COALESCE(bx.batch_payment_id, e.id), COALESCE(bp.payment_code, e.expense_code),
         btrim(p.project_name), COALESCE(e.rollup_period_end, e.date), w.subtotal, e.payment_state <> 'unpaid',
         EXISTS (SELECT 1 FROM best WHERE w.id = ANY (best.row_ids))
    FROM bank_line_staff(p_line_id) who
    JOIN labor_expense_workers w ON w.staff_id = who.staff_id
    JOIN expenses e ON e.id = w.expense_id
    JOIN staff s ON s.id = w.staff_id
    LEFT JOIN projects p ON p.id = e.project_id
    LEFT JOIN batch_payment_expenses bx ON bx.expense_id = e.id
    LEFT JOIN batch_payments bp ON bp.id = bx.batch_payment_id
   WHERE COALESCE(get_user_role()::text IN ('admin', 'finance'), false)
     AND w.bank_line_id IS NULL AND COALESCE(w.subtotal, 0) > 0
     AND e.expense_type = 'labor_payment' AND NOT COALESCE(e.is_archived, false)
     AND e.transfer_id IS NULL AND NOT e.in_parts AND e.approval_status::text <> 'rejected'
     AND e.payment_state IN ('unpaid', 'approved_to_pay', 'sent')
   ORDER BY COALESCE(e.rollup_period_end, e.date) DESC, 8, s.employee_name;
$f$;
REVOKE ALL ON FUNCTION public.bank_line_labour_rows(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.bank_line_labour_rows(uuid) TO authenticated;
