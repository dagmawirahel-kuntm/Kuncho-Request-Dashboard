-- 581 · Paying a batch in parts
--
-- A batch payment went out in one go. Now finance can pay an amount on it
-- (say 100,000 of 145,300) and the rest later, as often as needed.
--
--   the amount      is spread over the batch's bills by what each still has
--                   to pay, and each bill gets a part of its own
--                   (expense_payments, 430) — so the books post per bill
--                   exactly as for a bill paid in parts, withholding comes
--                   off each bill's last part, and VAT follows each part
--   a part payment  (batch_payment_parts) is one transfer or one cash hand-
--                   over: sent, then marked paid with its bank reference (or
--                   confirmed, for cash). The bank statement line with that
--                   reference links to every bill in it at once. A sent part
--                   payment can be taken back while unpaid
--   the batch       shows paid, sent and what is left. Its bills cannot be
--                   changed, nor the batch dissolved, while it is being paid
--                   in parts
--
-- A batch paid whole works as before.

-- ── Tables ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.batch_payment_parts (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_payment_id uuid NOT NULL REFERENCES batch_payments(id) ON DELETE RESTRICT,
  seq              integer NOT NULL,
  amount_etb       numeric(14,2) NOT NULL CHECK (amount_etb > 0),
  payment_method   text NOT NULL CHECK (payment_method IN ('batch_wire', 'cash')),
  account_id       uuid REFERENCES accounts(id),
  disbursed_by     uuid REFERENCES user_profiles(id),
  bank_ref         text,
  paid_date        date,
  proof_url        text,
  proof_name       text,
  note             text,
  created_by       uuid DEFAULT auth.uid(),
  created_by_name  text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  cancelled_at     timestamptz,
  UNIQUE (batch_payment_id, seq)
);
COMMENT ON TABLE public.batch_payment_parts IS 'An amount paid on a batch payment, spread over its bills as parts of their own (581). amount_etb is the cash sent.';

ALTER TABLE public.expense_payments ADD COLUMN IF NOT EXISTS batch_part_id uuid REFERENCES batch_payment_parts(id);
CREATE INDEX IF NOT EXISTS expense_payments_batch_part_idx ON public.expense_payments (batch_part_id) WHERE batch_part_id IS NOT NULL;
COMMENT ON COLUMN public.expense_payments.batch_part_id IS 'The batch part payment this part went out in (581)';

ALTER TABLE batch_payment_parts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS batch_payment_parts_read ON batch_payment_parts;
CREATE POLICY batch_payment_parts_read ON batch_payment_parts FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM batch_payments b WHERE b.id = batch_payment_parts.batch_payment_id));
GRANT SELECT ON batch_payment_parts TO authenticated;

-- ── Batch members may be paid in parts, through their batch ─────────────────
CREATE OR REPLACE FUNCTION public.expense_parts_check_open(e expenses)
RETURNS void LANGUAGE plpgsql STABLE SET search_path = public AS $$
BEGIN
  IF e.id IS NULL THEN RAISE EXCEPTION 'Expense not found'; END IF;
  IF COALESCE(e.is_archived, false) OR e.payment_state = 'void' THEN
    RAISE EXCEPTION '% is archived or void', COALESCE(e.expense_code, 'This expense');
  END IF;
  IF e.expense_type = 'vrf' OR e.vendor_receipt_facilitation_id IS NOT NULL OR e.payment_method = 'vrf' THEN
    RAISE EXCEPTION 'A VRF payment is paid through its VRF, not in parts';
  END IF;
  IF COALESCE(current_setting('kuncho.batch_part_op', true), '') <> 'on'
     AND EXISTS (SELECT 1 FROM batch_payment_expenses WHERE expense_id = e.id) THEN
    RAISE EXCEPTION '% is in a batch payment — pay part of the batch on the batch''s page', COALESCE(e.expense_code, 'This expense');
  END IF;
END $$;

-- A batch being paid in parts keeps its bills.
CREATE OR REPLACE FUNCTION public.guard_batch_parts_membership()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_batch uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.batch_payment_id ELSE NEW.batch_payment_id END;
BEGIN
  IF EXISTS (SELECT 1 FROM batch_payment_parts WHERE batch_payment_id = v_batch AND cancelled_at IS NULL) THEN
    RAISE EXCEPTION '% is being paid in parts, so its bills cannot change',
      COALESCE((SELECT payment_code FROM batch_payments WHERE id = v_batch), 'This batch');
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
DROP TRIGGER IF EXISTS trg_guard_batch_parts_membership ON public.batch_payment_expenses;
CREATE TRIGGER trg_guard_batch_parts_membership BEFORE INSERT OR DELETE OR UPDATE ON public.batch_payment_expenses
  FOR EACH ROW EXECUTE FUNCTION public.guard_batch_parts_membership();

-- ── What is left on each bill ───────────────────────────────────────────────
-- gross still to send, withholding still to take, and the cash that leaves.
CREATE OR REPLACE FUNCTION public.batch_payment_left(p_batch uuid)
RETURNS TABLE(expense_id uuid, expense_code text, in_parts boolean, payment_state text, approved boolean,
              payable numeric, gross_left numeric, wht_left numeric, cash_left numeric, wht_mode text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT e.id, e.expense_code, e.in_parts, e.payment_state,
         e.approval_status::text = 'finance_approved' AND e.finance_approved_by IS NOT NULL,
         expense_parts_payable(e),
         CASE WHEN e.payment_state IN ('paid', 'advance') AND NOT e.in_parts THEN 0
              ELSE round(expense_parts_payable(e) - COALESCE(k.gross, 0), 2) END,
         CASE WHEN e.payment_state IN ('paid', 'advance') AND NOT e.in_parts THEN 0
              ELSE round(GREATEST(COALESCE(e.wht_amount, 0) - COALESCE(k.wht, 0), 0), 2) END,
         CASE WHEN e.payment_state IN ('paid', 'advance') AND NOT e.in_parts THEN 0
              ELSE round(expense_parts_payable(e) - COALESCE(k.gross, 0) - GREATEST(COALESCE(e.wht_amount, 0) - COALESCE(k.wht, 0), 0), 2) END,
         e.wht_mode
    FROM batch_payment_expenses x
    JOIN expenses e ON e.id = x.expense_id
    LEFT JOIN LATERAL (SELECT sum(q.amount_etb) AS gross, sum(q.wht_etb) AS wht FROM expense_payments q
                        WHERE q.expense_id = e.id AND q.state IN ('sent', 'paid')) k ON true
   WHERE x.batch_payment_id = p_batch
$$;
REVOKE ALL ON FUNCTION public.batch_payment_left(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.batch_payment_left(uuid) TO authenticated;

-- ── Paying an amount on a batch ─────────────────────────────────────────────
-- p_amount is the cash that goes out now. It is shared over the bills by the
-- cash each still has to pay; paying all that is left closes every bill.
CREATE OR REPLACE FUNCTION public.pay_batch_amount(p_batch uuid, p_amount numeric, p_disbursed_by uuid, p_method text,
                                                   p_account_id uuid DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  b batch_payments%ROWTYPE; v_part uuid; v_total numeric; v_amt numeric := round(p_amount, 2); v_whole boolean;
  r record; v_alloc numeric; v_gross numeric; v_next uuid; v_paid uuid; v_seq int; v_acc numeric := 0;
  v_largest uuid; v_pm text; v_n int := 0;
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can pay a batch';
  END IF;
  SELECT * INTO b FROM batch_payments WHERE id = p_batch FOR UPDATE;
  IF b.id IS NULL THEN RAISE EXCEPTION 'Batch payment not found'; END IF;
  IF b.dissolved_at IS NOT NULL THEN RAISE EXCEPTION 'This batch was dissolved'; END IF;
  IF p_method NOT IN ('batch_wire', 'cash') THEN RAISE EXCEPTION 'Pay a batch by bank transfer or in cash'; END IF;
  IF p_method = 'batch_wire' AND p_account_id IS NULL THEN RAISE EXCEPTION 'Pick the account it is paid from'; END IF;
  IF v_amt IS NULL OR v_amt <= 0 THEN RAISE EXCEPTION 'Pay more than 0'; END IF;
  IF p_disbursed_by IS NULL THEN RAISE EXCEPTION 'Pick who is paying'; END IF;
  IF COALESCE((SELECT role::text FROM user_profiles WHERE id = p_disbursed_by), '') NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'The payer must be an admin or finance user';
  END IF;

  IF EXISTS (SELECT 1 FROM batch_payment_left(p_batch) WHERE NOT approved AND cash_left > 0) THEN
    RAISE EXCEPTION 'Some bills in this batch are not approved yet — approve them first';
  END IF;
  IF EXISTS (SELECT 1 FROM batch_payment_expenses x JOIN expenses e ON e.id = x.expense_id
              WHERE x.batch_payment_id = p_batch AND e.finance_approved_by = p_disbursed_by) THEN
    RAISE EXCEPTION 'Who approved these bills cannot also pay them — pick someone else';
  END IF;
  IF EXISTS (SELECT 1 FROM batch_payment_expenses x JOIN expenses e ON e.id = x.expense_id
              WHERE x.batch_payment_id = p_batch AND e.payment_state = 'sent' AND NOT e.in_parts AND e.transfer_id IS NOT NULL) THEN
    RAISE EXCEPTION 'This batch is already matched to a bank line';
  END IF;

  SELECT COALESCE(sum(cash_left), 0) INTO v_total FROM batch_payment_left(p_batch) WHERE cash_left > 0;
  IF v_total <= 0 THEN RAISE EXCEPTION 'Nothing is left to pay on this batch'; END IF;
  IF v_amt > v_total + 0.005 THEN
    RAISE EXCEPTION 'Only % is left to pay on this batch', to_char(v_total, 'FM999,999,990.00');
  END IF;
  v_whole := abs(v_amt - v_total) < 0.01;

  PERFORM set_config('kuncho.batch_part_op', 'on', true);

  -- A batch sent whole and not yet paid goes back to waiting, to be sent in parts.
  UPDATE expenses e SET payment_state = 'approved_to_pay'
    FROM batch_payment_expenses x
   WHERE x.batch_payment_id = p_batch AND e.id = x.expense_id AND e.payment_state = 'sent' AND NOT e.in_parts;

  SELECT COALESCE(max(seq), 0) + 1 INTO v_seq FROM batch_payment_parts WHERE batch_payment_id = p_batch;
  INSERT INTO batch_payment_parts (batch_payment_id, seq, amount_etb, payment_method, account_id, disbursed_by, note, created_by_name)
  VALUES (p_batch, v_seq, v_amt, p_method, CASE WHEN p_method = 'cash' THEN NULL ELSE p_account_id END, p_disbursed_by,
          NULLIF(btrim(COALESCE(p_note, '')), ''), notify_user_name(auth.uid()))
  RETURNING id INTO v_part;
  v_pm := CASE WHEN p_method = 'cash' THEN 'cash' ELSE 'transfer' END;

  CREATE TEMP TABLE IF NOT EXISTS _bp_alloc (expense_id uuid, in_parts boolean, payable numeric, gross_left numeric,
                                             cash_left numeric, wht_mode text, alloc numeric) ON COMMIT DROP;
  TRUNCATE _bp_alloc;
  INSERT INTO _bp_alloc
  SELECT l.expense_id, l.in_parts, l.payable, l.gross_left, l.cash_left, l.wht_mode,
         CASE WHEN v_whole THEN l.cash_left ELSE round(v_amt * l.cash_left / v_total, 2) END
    FROM batch_payment_left(p_batch) l WHERE l.cash_left > 0;
  -- The rounding goes to the bill with the most left.
  IF NOT v_whole THEN
    SELECT expense_id INTO v_largest FROM _bp_alloc ORDER BY cash_left DESC, expense_id LIMIT 1;
    UPDATE _bp_alloc SET alloc = alloc + (v_amt - (SELECT sum(alloc) FROM _bp_alloc)) WHERE expense_id = v_largest;
    UPDATE _bp_alloc SET alloc = LEAST(alloc, cash_left);
  END IF;

  FOR r IN SELECT * FROM _bp_alloc WHERE alloc > 0 ORDER BY expense_id LOOP
    -- the gross of this part: all that is left when it closes the bill; else
    -- the cash itself, with withholding left for the bill's last part (or its
    -- share of the withholding when the bill takes some from each part)
    v_gross := CASE
      WHEN abs(r.alloc - r.cash_left) < 0.01 THEN r.gross_left
      WHEN r.wht_mode = 'each' AND r.cash_left > 0 THEN round(r.alloc * r.gross_left / r.cash_left, 2)
      ELSE r.alloc END;
    IF NOT r.in_parts THEN
      PERFORM expense_parts_replace_plan(r.expense_id,
        CASE WHEN abs(v_gross - r.payable) < 0.01
             THEN jsonb_build_array(jsonb_build_object('amount', r.payable, 'kind', 'final', 'due_on', 'now', 'label', 'Batch payment'))
             ELSE jsonb_build_array(
                    jsonb_build_object('amount', v_gross, 'kind', 'installment', 'due_on', 'now', 'label', 'Batch payment'),
                    jsonb_build_object('amount', round(r.payable - v_gross, 2), 'kind', 'final', 'due_on', 'date', 'label', 'Rest of the batch'))
        END, NULL);
    END IF;
    SELECT id INTO v_next FROM expense_payments WHERE expense_id = r.expense_id AND state = 'planned' ORDER BY seq LIMIT 1;
    IF v_next IS NULL THEN RAISE EXCEPTION 'A bill in this batch has nothing left to send'; END IF;
    v_paid := pay_expense_part(v_next, p_disbursed_by, v_pm, p_account_id,
                               CASE WHEN abs(r.alloc - r.cash_left) < 0.01 THEN NULL ELSE v_gross END,
                               NULL, format('Batch %s, payment %s', COALESCE(b.payment_code, ''), v_seq));
    UPDATE expense_payments SET batch_part_id = v_part WHERE id = v_paid;
    v_n := v_n + 1;
  END LOOP;

  PERFORM set_config('kuncho.batch_part_op', 'off', true);
  IF v_n = 0 THEN RAISE EXCEPTION 'That amount is too small to share over the bills'; END IF;
  -- What actually went out, to the cent.
  UPDATE batch_payment_parts SET amount_etb = (SELECT sum(cash_etb) FROM expense_payments WHERE batch_part_id = v_part)
   WHERE id = v_part;
  UPDATE batch_payments SET assignee_id = p_disbursed_by, updated_at = now() WHERE id = p_batch;
  RETURN v_part;
END $$;
REVOKE ALL ON FUNCTION public.pay_batch_amount(uuid, numeric, uuid, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_batch_amount(uuid, numeric, uuid, text, uuid, text) TO authenticated;

-- Take back a part payment that was sent but not paid: its bills' parts go
-- back to waiting.
CREATE OR REPLACE FUNCTION public.cancel_batch_part(p_part uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE bp batch_payment_parts%ROWTYPE; r record;
BEGIN
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can change a payment';
  END IF;
  SELECT * INTO bp FROM batch_payment_parts WHERE id = p_part FOR UPDATE;
  IF bp.id IS NULL OR bp.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Part payment not found'; END IF;
  IF EXISTS (SELECT 1 FROM expense_payments WHERE batch_part_id = bp.id AND state = 'paid') THEN
    RAISE EXCEPTION 'This payment is already paid — undo it in Bank reconciliation, or ask an admin to reverse it';
  END IF;
  PERFORM set_config('kuncho.batch_part_op', 'on', true);
  FOR r IN SELECT id FROM expense_payments WHERE batch_part_id = bp.id AND state = 'sent' LOOP
    PERFORM unsend_expense_part(r.id);
  END LOOP;
  UPDATE expense_payments SET batch_part_id = NULL WHERE batch_part_id = bp.id;
  UPDATE batch_payment_parts SET cancelled_at = now() WHERE id = bp.id;
  PERFORM set_config('kuncho.batch_part_op', 'off', true);
END $$;
REVOKE ALL ON FUNCTION public.cancel_batch_part(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_batch_part(uuid) TO authenticated;

-- ── Marking a part payment paid (mark_payment_paid, kind 'batch_part') ──────
CREATE OR REPLACE FUNCTION public.mark_payment_paid(p_kind text, p_id uuid, p_bank_ref text DEFAULT NULL::text, p_paid_date date DEFAULT NULL::date, p_proof_url text DEFAULT NULL::text, p_proof_name text DEFAULT NULL::text, p_account_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  e expenses%ROWTYPE; q expense_payments%ROWTYPE; b batch_payments%ROWTYPE; bp batch_payment_parts%ROWTYPE;
  v_typed text := NULLIF(btrim(p_bank_ref), ''); v_ref text;
  v_date date := COALESCE(p_paid_date, CURRENT_DATE);
  v_bank boolean; v_state text := 'paid'; v_linked boolean := false;
  v_n int; v_waiting int; v_sent int; v_acct uuid;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only admin or finance can mark a payment paid';
  END IF;
  IF v_date > CURRENT_DATE THEN RAISE EXCEPTION 'The payment date cannot be in the future'; END IF;
  PERFORM set_config('kuncho.ref_autolink', 'off', true);

  IF p_kind = 'expense' THEN
    SELECT * INTO e FROM expenses WHERE id = p_id FOR UPDATE;
    IF e.id IS NULL THEN RAISE EXCEPTION 'Expense not found'; END IF;
    IF e.in_parts THEN RAISE EXCEPTION 'This bill is paid in parts — mark the part paid'; END IF;
    IF EXISTS (SELECT 1 FROM batch_payment_expenses x WHERE x.expense_id = e.id) THEN
      RAISE EXCEPTION 'This bill is in a batch payment — mark the batch paid';
    END IF;
    IF e.payment_state <> 'sent' THEN
      RAISE EXCEPTION 'Only a sent payment can be marked paid (this one is %)', replace(e.payment_state, '_', ' ');
    END IF;
    IF e.payment_method = 'vrf' THEN
      RAISE EXCEPTION 'A VRF payment is paid by the VRF manager from a settled fund';
    END IF;
    v_bank := e.payment_method IN ('transfer', 'cpo', 'cheque', 'batch_wire');
    v_ref := COALESCE(v_typed, NULLIF(btrim(e.bank_ref), ''));
    IF v_bank THEN v_ref := bank_ref_norm(v_ref); END IF;
    IF v_bank AND v_ref IS NULL THEN
      RAISE EXCEPTION 'A % payment is marked paid with its bank reference', replace(e.payment_method, '_', ' ');
    END IF;
    IF v_bank AND COALESCE(p_account_id, e.account_id) IS NULL THEN
      RAISE EXCEPTION 'Pick the account it was paid from';
    END IF;
    IF COALESCE((SELECT sb.payment_pattern = 'pay_in_advance' FROM sourcing_bundles sb
                 WHERE sb.id = e.sourcing_bundle_id), false) THEN
      v_state := 'advance';
    END IF;
    UPDATE expenses SET
      payment_state = v_state, bank_ref = v_ref, paid_date = v_date::timestamptz,
      account_id = COALESCE(p_account_id, account_id),
      payment_certificate_url  = COALESCE(p_proof_url, payment_certificate_url),
      payment_certificate_name = COALESCE(p_proof_name, payment_certificate_name),
      payment_confirmed_by = auth.uid(), payment_confirmed_at = now()
    WHERE id = e.id;

  ELSIF p_kind = 'part' THEN
    SELECT * INTO q FROM expense_payments WHERE id = p_id FOR UPDATE;
    IF q.id IS NULL THEN RAISE EXCEPTION 'Payment part not found'; END IF;
    IF q.batch_part_id IS NOT NULL THEN RAISE EXCEPTION 'This part went out with its batch — mark the batch payment paid'; END IF;
    IF q.state <> 'sent' THEN RAISE EXCEPTION 'Only a sent part can be marked paid (this one is %)', q.state; END IF;
    SELECT * INTO e FROM expenses WHERE id = q.expense_id;
    v_bank := q.payment_method IN ('transfer', 'cpo', 'cheque');
    v_ref := COALESCE(v_typed, NULLIF(btrim(q.bank_ref), ''));
    IF v_bank THEN v_ref := bank_ref_norm(v_ref); END IF;
    IF v_bank AND v_ref IS NULL THEN
      RAISE EXCEPTION 'A % part is marked paid with its bank reference', q.payment_method;
    END IF;
    IF v_bank AND COALESCE(p_account_id, q.account_id, e.account_id) IS NULL THEN
      RAISE EXCEPTION 'Pick the account it was paid from';
    END IF;
    UPDATE expense_payments SET
      state = 'paid', paid_date = v_date, bank_ref = v_ref,
      account_id = COALESCE(p_account_id, account_id),
      proof_url = COALESCE(p_proof_url, proof_url), proof_name = COALESCE(p_proof_name, proof_name),
      confirmed_by = auth.uid()
    WHERE id = q.id;

  ELSIF p_kind = 'batch_part' THEN
    SELECT * INTO bp FROM batch_payment_parts WHERE id = p_id FOR UPDATE;
    IF bp.id IS NULL OR bp.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'Part payment not found'; END IF;
    IF NOT EXISTS (SELECT 1 FROM expense_payments WHERE batch_part_id = bp.id AND state = 'sent') THEN
      RAISE EXCEPTION 'This payment is already paid';
    END IF;
    v_bank := bp.payment_method <> 'cash';
    v_ref := COALESCE(v_typed, NULLIF(btrim(bp.bank_ref), ''));
    IF v_bank THEN v_ref := bank_ref_norm(v_ref); END IF;
    IF v_bank AND v_ref IS NULL THEN
      RAISE EXCEPTION 'A batch transfer is marked paid with its bank reference';
    END IF;
    IF v_bank AND COALESCE(p_account_id, bp.account_id) IS NULL THEN
      RAISE EXCEPTION 'Pick the account it was paid from';
    END IF;
    UPDATE batch_payment_parts SET
      bank_ref = v_ref, paid_date = v_date, account_id = COALESCE(p_account_id, account_id),
      proof_url = COALESCE(p_proof_url, proof_url), proof_name = COALESCE(p_proof_name, proof_name)
    WHERE id = bp.id;
    UPDATE expense_payments SET
      state = 'paid', paid_date = v_date, bank_ref = v_ref,
      account_id = COALESCE(p_account_id, account_id),
      proof_url = COALESCE(p_proof_url, proof_url), proof_name = COALESCE(p_proof_name, proof_name),
      confirmed_by = auth.uid()
    WHERE batch_part_id = bp.id AND state = 'sent';

  ELSIF p_kind = 'batch' THEN
    SELECT * INTO b FROM batch_payments WHERE id = p_id FOR UPDATE;
    IF b.id IS NULL THEN RAISE EXCEPTION 'Batch payment not found'; END IF;
    IF EXISTS (SELECT 1 FROM batch_payment_parts WHERE batch_payment_id = b.id AND cancelled_at IS NULL) THEN
      RAISE EXCEPTION 'This batch is being paid in parts — pay the rest as a part payment';
    END IF;
    SELECT count(*), count(*) FILTER (WHERE e2.payment_state NOT IN ('sent', 'paid', 'advance')),
           count(*) FILTER (WHERE e2.payment_state = 'sent'),
           COALESCE(bool_or(e2.payment_method IS DISTINCT FROM 'cash'), false),
           (array_agg(e2.account_id) FILTER (WHERE e2.account_id IS NOT NULL))[1]
      INTO v_n, v_waiting, v_sent, v_bank, v_acct
      FROM batch_payment_expenses x JOIN expenses e2 ON e2.id = x.expense_id
     WHERE x.batch_payment_id = b.id;
    IF v_n = 0 THEN RAISE EXCEPTION 'This batch has no bills'; END IF;
    IF v_waiting > 0 THEN RAISE EXCEPTION 'Send the batch first — % of its bills are not sent yet', v_waiting; END IF;
    IF v_sent = 0 THEN RAISE EXCEPTION 'Every bill in this batch is already paid'; END IF;
    v_ref := COALESCE(v_typed, NULLIF(btrim(b.bank_ref), ''));
    IF v_bank THEN v_ref := bank_ref_norm(v_ref); END IF;
    IF v_bank AND v_ref IS NULL THEN
      RAISE EXCEPTION 'A batch wire is marked paid with its bank reference';
    END IF;
    IF v_bank AND COALESCE(p_account_id, v_acct) IS NULL THEN
      RAISE EXCEPTION 'Pick the account the batch was paid from';
    END IF;
    UPDATE batch_payments SET
      bank_ref = v_ref, paid_date = v_date,
      proof_url = COALESCE(p_proof_url, proof_url), proof_name = COALESCE(p_proof_name, proof_name)
    WHERE id = b.id;
    UPDATE expenses e2 SET
      payment_state = CASE WHEN EXISTS (SELECT 1 FROM sourcing_bundles sb
                                        WHERE sb.id = e2.sourcing_bundle_id AND sb.payment_pattern = 'pay_in_advance')
                           THEN 'advance' ELSE 'paid' END,
      bank_ref = COALESCE(v_ref, e2.bank_ref), paid_date = v_date::timestamptz,
      account_id = COALESCE(p_account_id, e2.account_id),
      payment_confirmed_by = auth.uid(), payment_confirmed_at = now()
    FROM batch_payment_expenses x
    WHERE x.batch_payment_id = b.id AND e2.id = x.expense_id AND e2.payment_state = 'sent';

  ELSE
    RAISE EXCEPTION 'Unknown payment kind % (expense, part, batch or batch part)', p_kind;
  END IF;
  PERFORM set_config('kuncho.ref_autolink', 'on', true);

  IF v_bank AND v_ref IS NOT NULL THEN
    v_linked := bank_try_link_reference(v_ref);
  END IF;
  RETURN jsonb_build_object('state', v_state, 'linked', v_linked);
END $function$;

-- ── Reading ─────────────────────────────────────────────────────────────────
-- Each part payment with where it stands: sent, paid (all its bills' parts
-- paid), and whether the bank statement has it.
CREATE OR REPLACE VIEW public.v_batch_payment_parts WITH (security_invoker = on) AS
SELECT bp.id, bp.batch_payment_id, bp.seq, bp.amount_etb, bp.payment_method, bp.account_id, a.account_name,
       bp.disbursed_by, u.full_name AS disbursed_by_name, bp.bank_ref, bp.paid_date, bp.proof_url, bp.proof_name,
       bp.note, bp.created_at, bp.created_by_name, bp.cancelled_at,
       count(q.id) AS bills,
       count(q.id) FILTER (WHERE q.state = 'paid') AS bills_paid,
       COALESCE(sum(q.cash_etb), 0) AS cash_etb,
       COALESCE(sum(q.wht_etb), 0) AS wht_etb,
       CASE WHEN bp.cancelled_at IS NOT NULL THEN 'cancelled'
            WHEN count(q.id) > 0 AND count(q.id) = count(q.id) FILTER (WHERE q.state = 'paid') THEN 'paid'
            ELSE 'sent' END AS state,
       count(q.id) > 0 AND count(q.id) = count(q.id) FILTER (WHERE q.transfer_id IS NOT NULL) AS on_statement
  FROM batch_payment_parts bp
  LEFT JOIN expense_payments q ON q.batch_part_id = bp.id
  LEFT JOIN accounts a ON a.id = bp.account_id
  LEFT JOIN user_profiles u ON u.id = bp.disbursed_by
 GROUP BY bp.id, a.account_name, u.full_name;
GRANT SELECT ON public.v_batch_payment_parts TO authenticated;

-- A batch's total, what is paid, what is sent and what is left (cash).
CREATE OR REPLACE VIEW public.v_batch_payment_progress WITH (security_invoker = on) AS
SELECT b.id AS batch_payment_id,
       COALESCE(sum(round(expense_parts_payable(e) - COALESCE(e.wht_amount, 0), 2)), 0) AS total_cash,
       COALESCE(sum(CASE WHEN e.in_parts THEN (SELECT COALESCE(sum(q.cash_etb), 0) FROM expense_payments q WHERE q.expense_id = e.id AND q.state = 'paid')
                         WHEN e.payment_state IN ('paid', 'advance') THEN round(expense_parts_payable(e) - COALESCE(e.wht_amount, 0), 2)
                         ELSE 0 END), 0) AS paid_cash,
       COALESCE(sum(CASE WHEN e.in_parts THEN (SELECT COALESCE(sum(q.cash_etb), 0) FROM expense_payments q WHERE q.expense_id = e.id AND q.state = 'sent')
                         WHEN e.payment_state = 'sent' THEN round(expense_parts_payable(e) - COALESCE(e.wht_amount, 0), 2)
                         ELSE 0 END), 0) AS sent_cash,
       EXISTS (SELECT 1 FROM batch_payment_parts p WHERE p.batch_payment_id = b.id AND p.cancelled_at IS NULL) AS in_parts
  FROM batch_payments b
  LEFT JOIN batch_payment_expenses x ON x.batch_payment_id = b.id
  LEFT JOIN expenses e ON e.id = x.expense_id
 GROUP BY b.id;
GRANT SELECT ON public.v_batch_payment_progress TO authenticated;
