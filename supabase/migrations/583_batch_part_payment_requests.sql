-- 583 · A Payment Request (PRQ) for each part payment of a batch
--
-- A batch paid in parts (581) had one PRQ for the whole batch, so the
-- transfer actually sent — say 419,609.35 of a larger batch — had no
-- document of its own to approve, sign and hand to the bank. Now each part
-- payment gets its own PRQ: its own code and revisions, the bills' shares in
-- that payment, and every payment on the batch with the balance after it —
-- the same way a single bill paid in parts already works (430).
--
-- * payment_requests.batch_part_id: the part payment a PRQ is for.
-- * save_batch_part_request(): issues (or re-issues) a part's PRQ.
-- * save_payment_request(): the whole-batch PRQ and the parts' PRQs are
--   kept apart — re-issuing one never supersedes the other.
-- * v_payment_requests: part payments show as "payment N of M", paid when
--   all their bills' parts are paid, void when taken back.

ALTER TABLE public.payment_requests ADD COLUMN IF NOT EXISTS batch_part_id uuid REFERENCES public.batch_payment_parts(id);
CREATE INDEX IF NOT EXISTS payment_requests_batch_part_idx ON public.payment_requests (batch_part_id) WHERE batch_part_id IS NOT NULL;
COMMENT ON COLUMN public.payment_requests.batch_part_id IS 'The batch part payment this request is for (583); null for the whole-batch request';

CREATE OR REPLACE FUNCTION public.save_batch_part_request(
  p_part_id uuid, p_document_html text, p_snapshot jsonb DEFAULT '{}'::jsonb, p_payee_lines jsonb DEFAULT '[]'::jsonb,
  p_title text DEFAULT NULL, p_total_amount numeric DEFAULT 0, p_amount_in_words text DEFAULT NULL,
  p_worker_count integer DEFAULT 0, p_draft_count integer DEFAULT 1,
  p_project_names text[] DEFAULT NULL, p_notes text DEFAULT NULL)
RETURNS payment_requests LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $$
DECLARE p batch_payment_parts%ROWTYPE; v_prev payment_requests%ROWTYPE; v_new payment_requests%ROWTYPE;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'executive', 'finance') THEN
    RAISE EXCEPTION 'Only admin, executive or finance can issue a Payment Request';
  END IF;
  IF p_document_html IS NULL OR length(btrim(p_document_html)) = 0 THEN
    RAISE EXCEPTION 'Cannot save an empty Payment Request document';
  END IF;
  SELECT * INTO p FROM batch_payment_parts WHERE id = p_part_id;
  IF p.id IS NULL THEN RAISE EXCEPTION 'Part payment not found'; END IF;
  IF p.cancelled_at IS NOT NULL THEN RAISE EXCEPTION 'This part payment was taken back'; END IF;

  SELECT * INTO v_prev FROM payment_requests
   WHERE status = 'issued' AND batch_part_id = p_part_id
   ORDER BY revision DESC, issued_at DESC LIMIT 1;
  IF v_prev.id IS NOT NULL THEN
    UPDATE payment_requests SET status = 'superseded', updated_at = now() WHERE id = v_prev.id;
  END IF;
  INSERT INTO payment_requests (
    source_type, batch_payment_id, batch_part_id, bank_scope, title, total_amount, amount_in_words,
    worker_count, draft_count, project_names, payee_lines, document_html, snapshot,
    revision, supersedes_id, issued_by, notes)
  VALUES (
    'batch_payment', p.batch_payment_id, p.id, 'all', p_title, COALESCE(p_total_amount, 0), p_amount_in_words,
    COALESCE(p_worker_count, 0), COALESCE(p_draft_count, 1), p_project_names, COALESCE(p_payee_lines, '[]'::jsonb),
    p_document_html, COALESCE(p_snapshot, '{}'::jsonb),
    COALESCE(v_prev.revision, 0) + 1, v_prev.id, auth.uid(), p_notes)
  RETURNING * INTO v_new;
  RETURN v_new;
END $$;
GRANT EXECUTE ON FUNCTION public.save_batch_part_request(uuid, text, jsonb, jsonb, text, numeric, text, integer, integer, text[], text) TO authenticated;

-- The whole-batch request supersedes only the whole-batch request.
CREATE OR REPLACE FUNCTION public.save_payment_request(p_source_type text, p_source_id uuid, p_document_html text, p_snapshot jsonb DEFAULT '{}'::jsonb, p_payee_lines jsonb DEFAULT '[]'::jsonb, p_title text DEFAULT NULL::text, p_total_amount numeric DEFAULT 0, p_amount_in_words text DEFAULT NULL::text, p_worker_count integer DEFAULT 0, p_draft_count integer DEFAULT 1, p_period_start date DEFAULT NULL::date, p_period_end date DEFAULT NULL::date, p_project_names text[] DEFAULT NULL::text[], p_notes text DEFAULT NULL::text, p_bank_scope text DEFAULT 'all'::text, p_bank_id uuid DEFAULT NULL::uuid)
 RETURNS payment_requests
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  v_prev  payment_requests%ROWTYPE;
  v_new   payment_requests%ROWTYPE;
  v_scope text := COALESCE(p_bank_scope, 'all');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF get_user_role() IS NULL OR get_user_role() NOT IN ('admin', 'executive', 'finance') THEN
    RAISE EXCEPTION 'Only admin, executive or finance can issue a Payment Request';
  END IF;
  IF p_source_type NOT IN ('expense', 'batch_payment', 'payroll', 'vrf') THEN
    RAISE EXCEPTION 'Unknown Payment Request source type: %', p_source_type;
  END IF;
  IF v_scope NOT IN ('all', 'bank', 'unassigned') THEN
    RAISE EXCEPTION 'Unknown Payment Request bank scope: %', v_scope;
  END IF;
  IF v_scope <> 'all' AND p_source_type <> 'payroll' THEN
    RAISE EXCEPTION 'Only a payroll run can be split by bank (got scope % for source %)', v_scope, p_source_type;
  END IF;
  IF v_scope = 'bank' AND p_bank_id IS NULL THEN
    RAISE EXCEPTION 'A per-bank Payment Request must name the bank';
  END IF;
  IF v_scope <> 'bank' AND p_bank_id IS NOT NULL THEN
    RAISE EXCEPTION 'Only a per-bank Payment Request carries a bank (scope was %)', v_scope;
  END IF;
  IF p_document_html IS NULL OR length(btrim(p_document_html)) = 0 THEN
    RAISE EXCEPTION 'Cannot save an empty Payment Request document';
  END IF;
  IF p_source_type = 'expense' THEN
    IF NOT EXISTS (SELECT 1 FROM expenses WHERE id = p_source_id) THEN
      RAISE EXCEPTION 'Expense % not found', p_source_id;
    END IF;
    IF EXISTS (SELECT 1 FROM expenses WHERE id = p_source_id AND in_parts) THEN
      RAISE EXCEPTION 'This expense is paid in parts — issue the Payment Request for the part being paid';
    END IF;
  ELSIF p_source_type = 'batch_payment' THEN
    IF NOT EXISTS (SELECT 1 FROM batch_payments WHERE id = p_source_id) THEN
      RAISE EXCEPTION 'Batch payment % not found', p_source_id;
    END IF;
  ELSIF p_source_type = 'vrf' THEN
    IF NOT EXISTS (SELECT 1 FROM vendor_receipt_facilitation WHERE id = p_source_id AND NOT is_archived) THEN
      RAISE EXCEPTION 'VRF % not found', p_source_id;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM vendor_receipt_facilitation WHERE id = p_source_id AND payment_state IN ('approved', 'sent')) THEN
      RAISE EXCEPTION 'Approve the VRF payment before issuing its Payment Request';
    END IF;
  ELSE
    IF NOT EXISTS (SELECT 1 FROM payroll WHERE id = p_source_id) THEN
      RAISE EXCEPTION 'Payroll run % not found', p_source_id;
    END IF;
    IF v_scope = 'bank' AND NOT EXISTS (SELECT 1 FROM accounts WHERE id = p_bank_id) THEN
      RAISE EXCEPTION 'Bank account % not found', p_bank_id;
    END IF;
  END IF;
  SELECT * INTO v_prev
  FROM payment_requests
  WHERE status = 'issued'
    AND ((p_source_type = 'expense'       AND expense_id       = p_source_id AND expense_payment_id IS NULL)
      OR (p_source_type = 'batch_payment' AND batch_payment_id = p_source_id AND batch_part_id IS NULL)
      OR (p_source_type = 'vrf'           AND vrf_id           = p_source_id)
      OR (p_source_type = 'payroll'       AND payroll_id       = p_source_id
          AND bank_scope = v_scope
          AND bank_id IS NOT DISTINCT FROM p_bank_id))
  ORDER BY revision DESC, issued_at DESC
  LIMIT 1;
  IF v_prev.id IS NOT NULL THEN
    UPDATE payment_requests SET status = 'superseded', updated_at = now() WHERE id = v_prev.id;
  END IF;
  INSERT INTO payment_requests (
    source_type, expense_id, batch_payment_id, payroll_id, vrf_id,
    bank_scope, bank_id,
    title, total_amount, amount_in_words, worker_count, draft_count,
    period_start, period_end, project_names,
    payee_lines, document_html, snapshot,
    revision, supersedes_id, issued_by, notes
  ) VALUES (
    p_source_type,
    CASE WHEN p_source_type = 'expense'       THEN p_source_id END,
    CASE WHEN p_source_type = 'batch_payment' THEN p_source_id END,
    CASE WHEN p_source_type = 'payroll'       THEN p_source_id END,
    CASE WHEN p_source_type = 'vrf'           THEN p_source_id END,
    v_scope, p_bank_id,
    p_title, COALESCE(p_total_amount, 0), p_amount_in_words,
    COALESCE(p_worker_count, 0), COALESCE(p_draft_count, 1),
    p_period_start, p_period_end, p_project_names,
    COALESCE(p_payee_lines, '[]'::jsonb), p_document_html, COALESCE(p_snapshot, '{}'::jsonb),
    COALESCE(v_prev.revision, 0) + 1, v_prev.id, auth.uid(), p_notes
  )
  RETURNING * INTO v_new;
  RETURN v_new;
END $function$;

CREATE OR REPLACE VIEW public.v_payment_requests WITH (security_invoker = on) AS
 SELECT pr.id,
    pr.request_code,
    pr.source_type,
    pr.expense_id,
    pr.batch_payment_id,
    COALESCE(e.expense_code, bp.payment_code, pay.payroll_record, f.record_name) AS source_code,
    pr.title,
    pr.total_amount,
    pr.amount_in_words,
    pr.worker_count,
    pr.draft_count,
    pr.period_start,
    pr.period_end,
    pr.project_names,
    pr.status,
    pr.revision,
    pr.supersedes_id,
    prev.request_code AS supersedes_code,
    pr.issued_by,
    iss.full_name AS issued_by_name,
    pr.issued_at,
    pr.voided_by,
    vby.full_name AS voided_by_name,
    pr.voided_at,
    pr.void_reason,
    pr.notes,
        CASE
            WHEN (pr.batch_part_id IS NOT NULL) THEN
            CASE
                WHEN (bpp.cancelled_at IS NOT NULL) THEN 'void'::text
                WHEN (NOT EXISTS ( SELECT 1 FROM expense_payments q WHERE q.batch_part_id = bpp.id AND q.state <> 'paid'::text)) THEN 'paid'::text
                ELSE 'sent'::text
            END
            WHEN (pr.expense_payment_id IS NOT NULL) THEN
            CASE part.state
                WHEN 'paid'::text THEN 'paid'::text
                WHEN 'sent'::text THEN 'sent'::text
                WHEN 'cancelled'::text THEN 'void'::text
                ELSE e.payment_state
            END
            WHEN (pr.source_type = 'expense'::text) THEN e.payment_state
            WHEN (pr.source_type = 'payroll'::text) THEN
            CASE
                WHEN (pay.payment_status = 'paid'::text) THEN 'paid'::text
                ELSE 'unpaid'::text
            END
            WHEN (pr.source_type = 'vrf'::text) THEN
            CASE
                WHEN (f.payment_state = 'sent'::text) THEN 'paid'::text
                ELSE 'unpaid'::text
            END
            ELSE ( SELECT
                    CASE
                        WHEN bool_and((x.payment_state = 'paid'::text)) THEN 'paid'::text
                        WHEN bool_or((x.payment_state = ANY (ARRAY['sent'::text, 'paid'::text]))) THEN 'sent'::text
                        ELSE 'unpaid'::text
                    END AS "case"
               FROM (batch_payment_expenses bpe
                 JOIN expenses x ON ((x.id = bpe.expense_id)))
              WHERE (bpe.batch_payment_id = pr.batch_payment_id))
        END AS payment_state,
    pr.created_at,
    pr.updated_at,
    pr.payroll_id,
    pr.bank_scope,
    pr.bank_id,
    bank.account_name AS bank_name,
    pr.vrf_id,
    pr.expense_payment_id,
    COALESCE(pos.part_no, bpp.seq) AS part_no,
    COALESCE(pos.part_count, CASE WHEN bpp.id IS NOT NULL THEN (SELECT count(*) FROM batch_payment_parts z
                               WHERE z.batch_payment_id = bpp.batch_payment_id AND z.cancelled_at IS NULL)::integer END) AS part_count,
    pr.batch_part_id
   FROM (((((((((((payment_requests pr
     LEFT JOIN expenses e ON ((e.id = pr.expense_id)))
     LEFT JOIN batch_payments bp ON ((bp.id = pr.batch_payment_id)))
     LEFT JOIN payroll pay ON ((pay.id = pr.payroll_id)))
     LEFT JOIN vendor_receipt_facilitation f ON ((f.id = pr.vrf_id)))
     LEFT JOIN payment_requests prev ON ((prev.id = pr.supersedes_id)))
     LEFT JOIN user_profiles iss ON ((iss.id = pr.issued_by)))
     LEFT JOIN user_profiles vby ON ((vby.id = pr.voided_by)))
     LEFT JOIN accounts bank ON ((bank.id = pr.bank_id)))
     LEFT JOIN expense_payments part ON ((part.id = pr.expense_payment_id)))
     LEFT JOIN batch_payment_parts bpp ON ((bpp.id = pr.batch_part_id)))
     LEFT JOIN LATERAL expense_part_position(pr.expense_payment_id) pos(part_no, part_count) ON ((pr.expense_payment_id IS NOT NULL)))
  WHERE ((get_user_role() = ANY (ARRAY['admin'::user_role, 'executive'::user_role, 'finance'::user_role])) OR (pr.issued_by = auth.uid()));
