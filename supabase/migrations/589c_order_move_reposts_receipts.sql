-- 589c: moving an order re-posts its POs' goods receipts too (they cost
-- material onto the order's project), not only its bills: a PO not yet
-- billed has receipts but no bill. And re-post every PO the 589 move touched.
CREATE OR REPLACE FUNCTION repost_bills_for_order(p_order uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e record; b uuid;
BEGIN
  FOR e IN
    SELECT DISTINCT x.id FROM expenses x
      JOIN sourcing_bundle_items sbi ON sbi.bundle_id = x.sourcing_bundle_id
      JOIN order_items oi ON oi.id = sbi.order_item_id
     WHERE oi.order_id = p_order AND x.project_id IS NULL AND NOT COALESCE(x.is_archived, false)
  LOOP
    PERFORM sync_expense_accrual(e.id);
    PERFORM sync_expense_input_vat(e.id);
    PERFORM split_old_bill_onto_projects(e.id);
  END LOOP;
  FOR b IN
    SELECT DISTINCT sbi.bundle_id FROM sourcing_bundle_items sbi JOIN order_items oi ON oi.id = sbi.order_item_id
     WHERE oi.order_id = p_order
  LOOP
    PERFORM sync_bundle_receipt_cost(b);
  END LOOP;
END $$;

DO $$
DECLARE b uuid;
BEGIN
  FOR b IN
    SELECT DISTINCT sbi.bundle_id FROM sourcing_bundle_items sbi
      JOIN order_items oi ON oi.id = sbi.order_item_id
      JOIN orders o ON o.id = oi.order_id
     WHERE is_workshop_supply_request(o.order_name)
        OR o.id IN (SELECT record_id FROM cost_project_reviews WHERE kind = 'order')
    UNION
    SELECT e.sourcing_bundle_id FROM expenses e JOIN cost_project_reviews r ON r.kind = 'expense' AND r.record_id = e.id
     WHERE e.sourcing_bundle_id IS NOT NULL
  LOOP
    PERFORM sync_bundle_receipt_cost(b);
  END LOOP;
END $$;
