-- 574: An approved purchase order can go back to drafting, until it's ordered.
--
-- Once a PO leaves drafting its lines, vendor and discount are frozen
-- (enforce_bundle_drafting_only, 299), so an approval always means the
-- figures that were approved. But a vendor sometimes agrees a discount, or a
-- line turns out wrong, after approval and before anything is ordered
-- (PO-2026-0491: ETB 20,300 off, agreed the same morning). The only way out
-- was the database. Now the people who approve POs without a cap, and the
-- person who approved this one, can send it back with a reason:
--
--   * only while it is 'approved' and nothing has happened on it yet: not
--     ordered, no expense, no goods received, no site delivery, no pickup;
--   * it goes back to drafting with the approval cleared, so it is edited
--     and then submitted and approved again — the freeze is never bypassed;
--   * the printed copy filed in the register (368) is voided with the
--     reason, so its QR code stops vouching for the old figures; printing
--     after the new approval files the next version;
--   * procurement is told it came back (trg_notify_purchase_order already
--     sends "Purchase order sent back" with the reason).
CREATE OR REPLACE FUNCTION public.po_send_back_to_drafting(p_bundle uuid, p_reason text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  b sourcing_bundles;
  v_reason text := NULLIF(btrim(p_reason), '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  SELECT * INTO b FROM sourcing_bundles WHERE id = p_bundle FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Purchase order not found'; END IF;
  IF NOT (get_user_role() = ANY (ARRAY['admin', 'executive', 'finance']::user_role[]) OR b.approved_by = auth.uid()) THEN
    RAISE EXCEPTION 'Only finance, an executive or whoever approved it can send an approved purchase order back';
  END IF;
  IF v_reason IS NULL THEN RAISE EXCEPTION 'Say what needs to change'; END IF;
  IF b.status <> 'approved' THEN
    RAISE EXCEPTION 'Only an approved purchase order that hasn''t been ordered can go back to drafting (this one is %)', b.status;
  END IF;
  IF b.ordered_at IS NOT NULL OR b.expense_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM expenses e WHERE e.sourcing_bundle_id = b.id AND NOT COALESCE(e.is_archived, false)) THEN
    RAISE EXCEPTION 'Money is already moving on this purchase order — record the change on its expense instead';
  END IF;
  IF EXISTS (SELECT 1 FROM goods_received_notes g WHERE g.sourcing_bundle_id = b.id)
     OR EXISTS (SELECT 1 FROM site_delivery_notes s WHERE s.sourcing_bundle_id = b.id)
     OR EXISTS (SELECT 1 FROM transportation_requests t WHERE t.sourcing_bundle_id = b.id AND t.job_status <> 'cancelled') THEN
    RAISE EXCEPTION 'Goods are already moving on this purchase order — it can''t go back to drafting';
  END IF;

  UPDATE sourcing_bundles
     SET status = 'drafting', approved_at = NULL, approved_by = NULL,
         finance_notes = 'Sent back after approval: ' || v_reason
   WHERE id = b.id;

  UPDATE issued_documents
     SET status = 'void', void_reason = 'Sent back to drafting after approval: ' || v_reason, voided_at = now()
   WHERE doc_type = 'purchase_order' AND source_id = b.id AND status = 'issued';
END $function$;

REVOKE ALL ON FUNCTION public.po_send_back_to_drafting(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.po_send_back_to_drafting(uuid, text) TO authenticated;
