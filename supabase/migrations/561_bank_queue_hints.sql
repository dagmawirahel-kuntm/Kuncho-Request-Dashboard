-- 561: The bank queue grouped by what each line needs.
--
-- Automatic matching (hourly, nightly, or the button) works out every line
-- it tries; what it learns about a line it can't settle is kept here, so the
-- queue can group the open lines without asking again for each one:
--   ready     one clear match (90+, nothing close behind) — confirm in one click,
--             alone or all together
--   approve   their bill (or labour pay) fits, but isn't approved for payment
--   choose    two records fit about as well — pick one
--   record    whose account it is is known, but nothing of theirs is open —
--             record the expense from the line
--   look      anything else
-- A hint is as of when it was worked out (computed_at); confirming checks
-- everything again, and a line settled any other way drops out of the queue.

SET search_path TO public;

CREATE TABLE IF NOT EXISTS public.bank_line_hints (
  line_id uuid PRIMARY KEY REFERENCES public.bank_statement_lines(id) ON DELETE CASCADE,
  account_id uuid NOT NULL,
  need text NOT NULL CHECK (need IN ('ready', 'approve', 'choose', 'record', 'look')),
  kind text, target_id uuid, label text, score integer, reason text,
  payee_kind text, payee_id uuid, payee_name text,
  computed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.bank_line_hints IS
  'Bank queue (561): what an open line needs, as automatic matching last worked it out. Written by bank_line_hint_compute only.';
CREATE INDEX IF NOT EXISTS bank_line_hints_account_idx ON public.bank_line_hints (account_id, need);
ALTER TABLE public.bank_line_hints ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bank_line_hints_read ON public.bank_line_hints;
CREATE POLICY bank_line_hints_read ON public.bank_line_hints
  FOR SELECT TO authenticated USING ((SELECT get_user_role()::text IN ('admin', 'finance')));
REVOKE ALL ON public.bank_line_hints FROM anon, authenticated;
GRANT SELECT ON public.bank_line_hints TO authenticated;

CREATE OR REPLACE FUNCTION public.bank_line_hint_compute(p_line_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE l record; t record; t2 record; p record; v_need text;
BEGIN
  SELECT b.id, b.account_id, COALESCE(b.debit_amount, 0) > 0 AS debit INTO l FROM bank_statement_lines b WHERE b.id = p_line_id;
  IF l.id IS NULL THEN RETURN NULL; END IF;
  SELECT * INTO t FROM suggest_bank_line_matches(p_line_id) m ORDER BY m.score DESC LIMIT 1;
  SELECT * INTO t2 FROM suggest_bank_line_matches(p_line_id) m ORDER BY m.score DESC OFFSET 1 LIMIT 1;
  SELECT * INTO p FROM bank_line_party(p_line_id) LIMIT 1;

  v_need := CASE
    WHEN t.score >= 90 AND t.kind <> 'purchase_order' AND COALESCE(t2.score, 0) >= t.score - 5 THEN 'choose'
    WHEN t.score >= 90 AND t.kind <> 'purchase_order' THEN 'ready'
    WHEN t.kind IN ('expense', 'labour') AND t.reason ILIKE '%approved for payment yet%' THEN 'approve'
    WHEN t.kind = 'purchase_order' THEN 'record'
    WHEN p.kind IN ('vendor', 'staff') AND l.debit AND COALESCE(t.score, 0) < 60 THEN 'record'
    ELSE 'look' END;

  INSERT INTO bank_line_hints AS h (line_id, account_id, need, kind, target_id, label, score, reason, payee_kind, payee_id, payee_name, computed_at)
  VALUES (p_line_id, l.account_id, v_need, t.kind, t.target_id, t.label, t.score, t.reason, p.kind, p.id, p.name, now())
  ON CONFLICT (line_id) DO UPDATE SET need = EXCLUDED.need, kind = EXCLUDED.kind, target_id = EXCLUDED.target_id,
    label = EXCLUDED.label, score = EXCLUDED.score, reason = EXCLUDED.reason, payee_kind = EXCLUDED.payee_kind,
    payee_id = EXCLUDED.payee_id, payee_name = EXCLUDED.payee_name, computed_at = EXCLUDED.computed_at;
  RETURN v_need;
END $f$;
REVOKE ALL ON FUNCTION public.bank_line_hint_compute(uuid) FROM PUBLIC, anon, authenticated;

-- Automatic matching keeps the hint of each line it tries and can't settle.
DO $$
DECLARE d text;
BEGIN
  d := pg_get_functiondef('public.auto_reconcile_bank_lines_round(uuid, uuid, date, integer, uuid, integer, boolean)'::regprocedure);
  IF position('bank_line_hint_compute' IN d) > 0 THEN RETURN; END IF;
  IF position(E'    INSERT INTO bank_line_auto_tries (line_id, tried_at) VALUES (r.line_id, v_started)' IN d) = 0 THEN
    RAISE EXCEPTION 'auto_reconcile_bank_lines_round: not shaped as expected';
  END IF;
  d := replace(d, E'    INSERT INTO bank_line_auto_tries (line_id, tried_at) VALUES (r.line_id, v_started)',
    E'    -- 561: what it needs, for the queue.\n'
    || E'    BEGIN PERFORM bank_line_hint_compute(r.line_id); EXCEPTION WHEN OTHERS THEN NULL; END;\n'
    || E'    INSERT INTO bank_line_auto_tries (line_id, tried_at) VALUES (r.line_id, v_started)');
  EXECUTE d;
END $$;

-- The queue asks for a line's hint again after it was worked on by hand
-- (a payee linked, a bill approved) without waiting for the next run.
CREATE OR REPLACE FUNCTION public.refresh_bank_line_hint(p_line_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can reconcile bank lines';
  END IF;
  RETURN bank_line_hint_compute(p_line_id);
END $f$;
REVOKE ALL ON FUNCTION public.refresh_bank_line_hint(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.refresh_bank_line_hint(uuid) TO authenticated;
