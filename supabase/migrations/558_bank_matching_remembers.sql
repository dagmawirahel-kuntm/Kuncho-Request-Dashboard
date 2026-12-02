-- 558: Automatic bank matching remembers what it tried, and runs by itself.
--
-- "Match automatically" tried every open line of the account each time it
-- was pressed: for CBE that is 254 open lines at 0.6–1.3 s each — three to
-- five minutes of the database's heaviest work per press, repeated for
-- lines tried minutes before with nothing new to match them to. On 2 Dec
-- (15:00–15:26) it kept the database so busy that budgets, item ledgers,
-- vendors and the bank pages themselves timed out.
--
-- 1. Each line tried and not matched is remembered (bank_line_auto_tries).
--    It is tried again only when something has come in since that could
--    match it:
--      • a bill, a part payment or a vendor request changed whose amount
--        is within what automatic matching accepts (0.5%, or a 25-birr
--        fee), an invoice within 10% (withholding), or any of them whose
--        bank reference the line's narration or reference carries;
--      • a batch payment or payroll run changed;
--      • a payment request changed whose code the narration names;
--      • a statement line came in on the same account within 3 days, or
--        for the same amount on any account within a week (fees, transfers
--        between Kuncho's own accounts);
--      • the payee of the line's account number was linked;
--      • the line's own payee name or account changed (on import).
--    A new rule only re-checks the rules, not the whole matching — the
--    cheap step. Automatic matching only ever settles a line on a reference,
--    a narration naming the document, or a known payee with a close amount
--    (score 95+), so nothing outside these can make a tried line match.
-- 2. The app matches by itself, on the server, so nobody waits at a button:
--      • every hour 08:37–19:37 Addis: lines with something new;
--      • every night 02:43 Addis: every open line, whatever the memory says
--        (a safety net for anything the list above doesn't see).
--    Rounds of 2 s with a pause between, committed one by one; what they
--    settle is logged as automatic, as before. Each run is recorded in
--    bank_auto_match_runs.
-- 3. A round measures its time budget from its own start, so rounds inside
--    one call (the scheduled run) stay short too.

SET search_path TO public;

-- ─── 1. The memory ──────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bank_line_auto_tries (
  line_id uuid PRIMARY KEY REFERENCES public.bank_statement_lines(id) ON DELETE CASCADE,
  tried_at timestamptz NOT NULL
);
COMMENT ON TABLE public.bank_line_auto_tries IS
  'Bank matching (558): when automatic matching last tried a line without settling it. Written by auto_reconcile_bank_lines_round only.';
ALTER TABLE public.bank_line_auto_tries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.bank_line_auto_tries FROM anon, authenticated;

-- What changed since a try is found by time: keep those lookups instant.
CREATE INDEX IF NOT EXISTS expenses_updated_at_idx ON public.expenses (updated_at);
CREATE INDEX IF NOT EXISTS expense_payments_updated_at_idx ON public.expense_payments (updated_at);
CREATE INDEX IF NOT EXISTS sales_updated_at_idx ON public.sales (updated_at);
CREATE INDEX IF NOT EXISTS vrf_updated_at_idx ON public.vendor_receipt_facilitation (updated_at);
CREATE INDEX IF NOT EXISTS payment_requests_updated_at_idx ON public.payment_requests (updated_at);
CREATE INDEX IF NOT EXISTS bank_statement_lines_created_at_idx ON public.bank_statement_lines (created_at);

-- A line whose payee name or account changes (the import adds them) is
-- tried afresh.
CREATE OR REPLACE FUNCTION public.bank_line_forget_auto_try()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  DELETE FROM bank_line_auto_tries WHERE line_id = NEW.id;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS bank_line_forget_auto_try ON public.bank_statement_lines;
CREATE TRIGGER bank_line_forget_auto_try
  AFTER UPDATE OF counterparty_name, counterparty_account ON public.bank_statement_lines
  FOR EACH ROW
  WHEN (OLD.counterparty_name IS DISTINCT FROM NEW.counterparty_name
        OR OLD.counterparty_account IS DISTINCT FROM NEW.counterparty_account)
  EXECUTE FUNCTION public.bank_line_forget_auto_try();

-- What a tried line still needs: 'full' (try it all again), 'rules' (only a
-- new rule since), or NULL (nothing new — skip it). p_text is the line's
-- narration and reference, upper case, without spaces (as bank_ref_norm).
CREATE OR REPLACE FUNCTION public.bank_line_auto_need(
  p_line_id uuid, p_account_id uuid, p_value_date date, p_amount numeric, p_text text, p_cp_account text,
  p_tried_at timestamptz, p_other_at timestamptz, p_rules_at timestamptz)
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT CASE
    WHEN p_tried_at IS NULL THEN 'full'
    WHEN p_other_at > p_tried_at
      OR EXISTS (SELECT 1 FROM expenses e WHERE e.updated_at > p_tried_at
                  AND (position(bank_ref_norm(e.bank_ref) IN p_text) > 0
                       OR abs(COALESCE(e.net_payable, e.amount_etb) - p_amount) <= greatest(26, p_amount * 0.006)))
      OR EXISTS (SELECT 1 FROM expense_payments q WHERE q.updated_at > p_tried_at
                  AND (position(bank_ref_norm(q.bank_ref) IN p_text) > 0 OR abs(q.cash_etb - p_amount) <= greatest(26, p_amount * 0.006)))
      OR EXISTS (SELECT 1 FROM sales s WHERE s.updated_at > p_tried_at
                  AND (position(bank_ref_norm(s.bank_ref) IN p_text) > 0 OR abs(s.amount - p_amount) <= greatest(25, s.amount * 0.1)))
      OR EXISTS (SELECT 1 FROM vendor_receipt_facilitation f WHERE f.updated_at > p_tried_at
                  AND abs(COALESCE(f.net_sent, f.amount_transferred) - p_amount) <= greatest(26, p_amount * 0.006))
      OR EXISTS (SELECT 1 FROM payment_requests pr WHERE pr.updated_at > p_tried_at
                  AND length(bank_ref_norm(pr.request_code)) >= 4
                  AND position(bank_ref_norm(pr.request_code) IN p_text) > 0)
      OR EXISTS (SELECT 1 FROM bank_statement_lines n WHERE n.created_at > p_tried_at AND n.id <> p_line_id
                  AND ((n.account_id = p_account_id AND n.value_date BETWEEN p_value_date - 3 AND p_value_date + 3)
                       OR (abs(COALESCE(NULLIF(n.debit_amount, 0), n.credit_amount, 0) - p_amount) <= 0.01
                           AND n.value_date BETWEEN p_value_date - 7 AND p_value_date + 7)))
      OR (p_cp_account IS NOT NULL
          AND EXISTS (SELECT 1 FROM bank_payee_links k WHERE k.linked_at > p_tried_at
                       AND k.account_number = bank_party_digits(p_cp_account)))
      THEN 'full'
    WHEN p_rules_at > p_tried_at THEN 'rules'
  END
$f$;
REVOKE ALL ON FUNCTION public.bank_line_auto_need(uuid, uuid, date, numeric, text, text, timestamptz, timestamptz, timestamptz)
  FROM PUBLIC, anon, authenticated;

-- ─── The round ──────────────────────────────────────────────────────────────
-- Same steps as before (499); new: p_retry_all, the memory, and 'waiting'
-- (open lines skipped as nothing new, counted on a run's first round).
DROP FUNCTION IF EXISTS public.auto_reconcile_bank_lines_round(uuid, uuid, date, integer, uuid, integer);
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

      s_kind := NULL; s_target := NULL; s_score := NULL; s2_score := NULL; i := 0;
      FOR x IN SELECT m.kind, m.target_id, m.score FROM suggest_bank_line_matches(r.line_id) m ORDER BY m.score DESC LIMIT 2 LOOP
        i := i + 1;
        IF i = 1 THEN s_kind := x.kind; s_target := x.target_id; s_score := x.score; ELSE s2_score := x.score; END IF;
      END LOOP;
      IF s_score >= 95 AND s_kind IN ('expense', 'expense_part', 'batch', 'vrf', 'sale', 'payroll') AND (s2_score IS NULL OR s2_score < 95) THEN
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

REVOKE ALL ON FUNCTION public.auto_reconcile_bank_lines_round(uuid, uuid, date, integer, uuid, integer, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.auto_reconcile_bank_lines_round(uuid, uuid, date, integer, uuid, integer, boolean) TO authenticated;

-- ─── 2. Matching by itself ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.bank_auto_match_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  retry_all boolean NOT NULL,
  tried integer NOT NULL DEFAULT 0,
  matched integer NOT NULL DEFAULT 0,
  waiting integer,
  complete boolean NOT NULL DEFAULT false,
  error text
);
COMMENT ON TABLE public.bank_auto_match_runs IS
  'Bank matching (558): each scheduled automatic matching run — hourly (lines with something new) and nightly (every open line).';
ALTER TABLE public.bank_auto_match_runs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bank_auto_match_runs_read ON public.bank_auto_match_runs;
CREATE POLICY bank_auto_match_runs_read ON public.bank_auto_match_runs
  FOR SELECT TO authenticated USING ((SELECT get_user_role()::text IN ('admin', 'finance')));
REVOKE ALL ON public.bank_auto_match_runs FROM anon, authenticated;
GRANT SELECT ON public.bank_auto_match_runs TO authenticated;

-- Runs as the scheduler (no caller): it acts as the first active admin, as
-- the bank backfills do (440), so the finance checks inside pass. Rounds of
-- 2 s, each committed, half a second apart, for at most p_max_seconds.
CREATE OR REPLACE PROCEDURE public.bank_auto_match_scheduled(p_retry_all boolean, p_max_seconds integer)
LANGUAGE plpgsql AS $p$
DECLARE
  v_actor uuid; v_r jsonb; v_until timestamptz := clock_timestamp() + make_interval(secs => p_max_seconds);
  v_after_date date; v_after_no int; v_after_line uuid; v_run bigint; v_err text;
  v_tried int := 0; v_matched int := 0; v_waiting int; v_more boolean := true;
BEGIN
  SELECT id INTO v_actor FROM public.user_profiles
   WHERE role = 'admin' AND account_status = 'active' ORDER BY created_at LIMIT 1;
  IF v_actor IS NULL THEN RETURN; END IF;
  INSERT INTO public.bank_auto_match_runs (retry_all) VALUES (p_retry_all) RETURNING id INTO v_run;
  COMMIT;
  LOOP
    -- One round; a failure ends the run and is recorded (a COMMIT can't sit
    -- inside the error handler, so the round alone is wrapped).
    BEGIN
      PERFORM set_config('request.jwt.claims', json_build_object('sub', v_actor, 'role', 'authenticated')::text, true);
      v_r := public.auto_reconcile_bank_lines_round(NULL, NULL, v_after_date, v_after_no, v_after_line, 2000, p_retry_all);
    EXCEPTION WHEN OTHERS THEN
      v_err := SQLERRM;
    END;
    IF v_err IS NOT NULL THEN
      UPDATE public.bank_auto_match_runs SET finished_at = now(), error = v_err WHERE id = v_run;
      COMMIT;
      RETURN;
    END IF;
    v_tried := v_tried + (v_r->>'tried')::int;
    v_matched := v_matched + (v_r->>'matched')::int;
    v_waiting := COALESCE(v_waiting, (v_r->>'waiting')::int);
    v_more := (v_r->>'more')::boolean;
    UPDATE public.bank_auto_match_runs SET tried = v_tried, matched = v_matched, waiting = v_waiting WHERE id = v_run;
    COMMIT;
    EXIT WHEN NOT v_more OR (v_r->>'tried')::int = 0 OR clock_timestamp() > v_until;
    v_after_date := (v_r->>'after_date')::date;
    v_after_no := (v_r->>'after_no')::int;
    v_after_line := (v_r->>'after_line')::uuid;
    PERFORM pg_sleep(0.5);
  END LOOP;
  UPDATE public.bank_auto_match_runs SET finished_at = now(), complete = NOT v_more WHERE id = v_run;
  COMMIT;
END $p$;
REVOKE ALL ON PROCEDURE public.bank_auto_match_scheduled(boolean, integer) FROM PUBLIC, anon, authenticated;

DO $c$
BEGIN
  PERFORM cron.unschedule(j.jobname) FROM cron.job j
   WHERE j.jobname IN ('kuncho-bank-auto-match', 'kuncho-bank-auto-match-nightly');
  -- Hourly 08:37–19:37 Addis (05:37–16:37 UTC): lines with something new.
  PERFORM cron.schedule('kuncho-bank-auto-match', '37 5-16 * * *', 'CALL public.bank_auto_match_scheduled(false, 90)');
  -- Nightly 02:43 Addis (23:43 UTC): every open line.
  PERFORM cron.schedule('kuncho-bank-auto-match-nightly', '43 23 * * *', 'CALL public.bank_auto_match_scheduled(true, 900)');
END $c$;

-- ─── Start from today ───────────────────────────────────────────────────────
-- The open lines were all tried by hand today (2 Dec, several times over):
-- they count as tried now, so the next press only looks at what's new. The
-- nightly run tries every one of them again regardless.
INSERT INTO public.bank_line_auto_tries (line_id, tried_at)
SELECT st.line_id, now() FROM public.v_bank_line_status st
 WHERE st.reconciled_as IS NULL AND st.transfer_id IS NOT NULL
ON CONFLICT (line_id) DO NOTHING;
