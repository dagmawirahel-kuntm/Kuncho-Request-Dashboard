-- 582 · Paying part of a batch from the app
--
-- The app's database connection refuses an UPDATE without a WHERE clause
-- (pg-safeupdate). pay_batch_amount (581) capped each bill's share with one,
-- so "Pay part" failed from the app with "UPDATE requires a WHERE clause"
-- (nothing was written: the call rolled back). The cap now names the rows
-- it changes.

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
    UPDATE _bp_alloc SET alloc = cash_left WHERE alloc > cash_left;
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
