-- 598: mixed ("Multiple") expenses broken down into their own categories.
--
-- 92 expenses (15.4M) sit under "Multiple". 85 are purchase orders whose
-- lines each know what they are: the item's own ledger (521), else the
-- category the goods-received line was given, else the request's
-- sub-category. Reports that group by the expense's category saw one lump.
--
--   v_expense_category_split   one row per expense per category, for
--                              reports. A mixed PO is shared out by its
--                              lines' values; a line nothing can place is
--                              "not sorted yet" (category null).
--   expense_category_splits    finance's own breakdown, for a mixed expense
--                              with no PO lines (the Airtable ones) or to
--                              overrule the lines. It wins when present.
--   set_expense_category_split finance saves (or clears) that breakdown.
--   expense_category_lines     what's inside one expense, line by line.
--
-- The ledger is untouched: GRN lines already post to each item's account
-- (521). The expense keeps "Multiple" as its control category (259).
--
-- The split table links to expenses only. A link to categories as well
-- would make it a junction between expenses and categories, and the API
-- could no longer tell which way "expenses?select=categories(...)" goes
-- (the same trap as 586).

CREATE TABLE IF NOT EXISTS public.expense_category_splits (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id  uuid NOT NULL REFERENCES expenses(id) ON DELETE CASCADE,
  category_id uuid NOT NULL,
  amount      numeric(14,2) NOT NULL CHECK (amount > 0),
  note        text,
  created_by  uuid DEFAULT auth.uid(),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS expense_category_splits_expense ON public.expense_category_splits(expense_id);
ALTER TABLE public.expense_category_splits ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ecs_read ON public.expense_category_splits;
-- Whoever can see the expense can see how it splits.
CREATE POLICY ecs_read ON public.expense_category_splits FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM expenses e WHERE e.id = expense_id));
GRANT SELECT ON public.expense_category_splits TO authenticated;

-- Not a kind of cost: never an answer for a line.
CREATE OR REPLACE FUNCTION public.is_vague_category(p_id uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM categories WHERE id = p_id AND category_name IN ('Multiple', 'Inventory', 'PETTY'))
$$;

-- Each line of a purchase order with the category it belongs to and why.
CREATE OR REPLACE FUNCTION public.po_line_categories(p_bundle uuid)
RETURNS TABLE (sourcing_bundle_item_id uuid, item_name text, quantity numeric, unit text, unit_price numeric,
               line_total numeric, category_id uuid, decided_by text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT sbi.id, COALESCE(si.item_name, oi.item_name), sbi.quantity_actual, oi.unit, sbi.unit_price_actual,
         COALESCE(sbi.quantity_actual, 0) * COALESCE(sbi.unit_price_actual, 0),
         COALESCE(item_cat, grn_cat, sub_cat),
         CASE WHEN item_cat IS NOT NULL THEN 'item' WHEN grn_cat IS NOT NULL THEN 'receipt' WHEN sub_cat IS NOT NULL THEN 'request' END
    FROM sourcing_bundle_items sbi
    JOIN order_items oi ON oi.id = sbi.order_item_id
    LEFT JOIN stock_items si ON si.id = oi.stock_item_id
    LEFT JOIN sub_categories sc ON sc.id = oi.sub_category_id
    CROSS JOIN LATERAL (SELECT
      CASE WHEN is_vague_category(si.ledger_category_id) THEN NULL ELSE si.ledger_category_id END AS item_cat,
      (SELECT g.category_id FROM goods_received_note_items g
        WHERE g.sourcing_bundle_item_id = sbi.id AND g.category_id IS NOT NULL AND NOT is_vague_category(g.category_id)
        ORDER BY g.created_at DESC LIMIT 1) AS grn_cat,
      CASE WHEN is_vague_category(sc.parent_category_id) THEN NULL ELSE sc.parent_category_id END AS sub_cat) c
   WHERE sbi.bundle_id = p_bundle
   ORDER BY sbi.sort_order NULLS LAST, sbi.created_at
$$;

CREATE OR REPLACE VIEW public.v_expense_category_split WITH (security_invoker = true) AS
WITH ex AS (
  SELECT e.id, e.expense_code, e.date, e.project_id, e.is_overhead, e.amount_etb, e.category_id, e.sourcing_bundle_id,
         e.category_id IN (SELECT id FROM categories WHERE category_name IN ('Multiple', 'Inventory', 'PETTY')) AS vague,
         EXISTS (SELECT 1 FROM expense_category_splits s WHERE s.expense_id = e.id) AS by_hand
    FROM expenses e
   WHERE NOT COALESCE(e.is_archived, false) AND e.approval_status <> 'rejected' AND e.payment_state IS DISTINCT FROM 'void'
), vague AS (
  SELECT id FROM categories WHERE category_name IN ('Multiple', 'Inventory', 'PETTY')
), grn AS (
  -- The latest real category each received line was given.
  SELECT DISTINCT ON (g.sourcing_bundle_item_id) g.sourcing_bundle_item_id, g.category_id
    FROM goods_received_note_items g
   WHERE g.category_id IS NOT NULL AND g.category_id NOT IN (SELECT id FROM vague)
   ORDER BY g.sourcing_bundle_item_id, g.created_at DESC
), lines AS (
  -- Set-based (one pass over each table) rather than po_line_categories()
  -- per expense: the same rule — item's ledger, else the received line's
  -- category, else the request's sub-category.
  SELECT ex.id AS expense_id,
         COALESCE(CASE WHEN si.ledger_category_id IN (SELECT id FROM vague) THEN NULL ELSE si.ledger_category_id END,
                  grn.category_id,
                  CASE WHEN sc.parent_category_id IN (SELECT id FROM vague) THEN NULL ELSE sc.parent_category_id END) AS category_id,
         sum(COALESCE(sbi.quantity_actual, 0) * COALESCE(sbi.unit_price_actual, 0)) AS line
    FROM ex
    JOIN sourcing_bundle_items sbi ON sbi.bundle_id = ex.sourcing_bundle_id
    JOIN order_items oi ON oi.id = sbi.order_item_id
    LEFT JOIN stock_items si ON si.id = oi.stock_item_id
    LEFT JOIN sub_categories sc ON sc.id = oi.sub_category_id
    LEFT JOIN grn ON grn.sourcing_bundle_item_id = sbi.id
   WHERE ex.vague AND NOT ex.by_hand AND ex.sourcing_bundle_id IS NOT NULL
   GROUP BY 1, 2
), tot AS (
  SELECT expense_id, sum(line) AS total FROM lines GROUP BY 1 HAVING sum(line) > 0
), rows AS (
  SELECT ex.id, s.category_id, sum(s.amount) AS amount, 'by_hand'::text AS source
    FROM ex JOIN expense_category_splits s ON s.expense_id = ex.id
   GROUP BY ex.id, s.category_id
  UNION ALL
  SELECT ex.id, l.category_id, round(ex.amount_etb * l.line / t.total, 2), 'po_lines'
    FROM ex JOIN lines l ON l.expense_id = ex.id JOIN tot t ON t.expense_id = ex.id
  UNION ALL
  SELECT ex.id, ex.category_id, ex.amount_etb, CASE WHEN ex.vague THEN 'mixed' ELSE 'expense' END
    FROM ex
   WHERE NOT ex.by_hand AND NOT EXISTS (SELECT 1 FROM tot t WHERE t.expense_id = ex.id)
)
SELECT r.id AS expense_id, ex.expense_code, ex.date, ex.project_id, ex.is_overhead,
       r.category_id, c.category_name, r.amount, r.source,
       ex.vague AS was_mixed
  FROM rows r JOIN ex ON ex.id = r.id
  LEFT JOIN categories c ON c.id = r.category_id;
GRANT SELECT ON public.v_expense_category_split TO authenticated;

-- What's inside one expense: its lines (a PO) and finance's split, if any.
CREATE OR REPLACE FUNCTION public.expense_category_lines(p_expense uuid)
RETURNS jsonb LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT jsonb_build_object(
    'lines', COALESCE((SELECT jsonb_agg(jsonb_build_object('item', l.item_name, 'quantity', l.quantity, 'unit', l.unit, 'unit_price', l.unit_price,
                         'total', l.line_total, 'category_id', l.category_id, 'category', c.category_name, 'decided_by', l.decided_by))
                       FROM expenses e CROSS JOIN LATERAL po_line_categories(e.sourcing_bundle_id) l
                       LEFT JOIN categories c ON c.id = l.category_id
                      WHERE e.id = p_expense AND e.sourcing_bundle_id IS NOT NULL), '[]'::jsonb),
    'by_hand', COALESCE((SELECT jsonb_agg(jsonb_build_object('category_id', s.category_id, 'category', c.category_name, 'amount', s.amount, 'note', s.note) ORDER BY s.amount DESC)
                         FROM expense_category_splits s LEFT JOIN categories c ON c.id = s.category_id WHERE s.expense_id = p_expense), '[]'::jsonb),
    'split', COALESCE((SELECT jsonb_agg(jsonb_build_object('category_id', v.category_id, 'category', v.category_name, 'amount', v.amount, 'source', v.source) ORDER BY v.amount DESC)
                       FROM v_expense_category_split v WHERE v.expense_id = p_expense), '[]'::jsonb)
  )
$$;
GRANT EXECUTE ON FUNCTION public.expense_category_lines(uuid) TO authenticated;

-- Finance's breakdown: lines must add up to the expense. An empty list
-- clears it (the PO lines, or the plain category, take over again).
CREATE OR REPLACE FUNCTION public.set_expense_category_split(p_expense uuid, p_lines jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_amount numeric; v_sum numeric; v_bad text;
BEGIN
  IF COALESCE(get_user_role()::text, '') NOT IN ('admin', 'finance') THEN
    RAISE EXCEPTION 'Only finance can break an expense down';
  END IF;
  SELECT amount_etb INTO v_amount FROM expenses WHERE id = p_expense;
  IF NOT FOUND THEN RAISE EXCEPTION 'Expense not found'; END IF;
  IF jsonb_typeof(COALESCE(p_lines, '[]'::jsonb)) <> 'array' THEN RAISE EXCEPTION 'Lines must be a list'; END IF;

  DELETE FROM expense_category_splits WHERE expense_id = p_expense;
  IF jsonb_array_length(COALESCE(p_lines, '[]'::jsonb)) = 0 THEN RETURN; END IF;

  SELECT string_agg(COALESCE(x->>'category_id', '(none)'), ', ') INTO v_bad
    FROM jsonb_array_elements(p_lines) x
   WHERE NOT EXISTS (SELECT 1 FROM categories c WHERE c.id::text = x->>'category_id') OR is_vague_category((x->>'category_id')::uuid);
  IF v_bad IS NOT NULL THEN RAISE EXCEPTION 'Pick a real category for every line (not Multiple, Inventory or Petty)'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_lines) x WHERE COALESCE((x->>'amount')::numeric, 0) <= 0) THEN
    RAISE EXCEPTION 'Every line needs an amount';
  END IF;
  SELECT sum((x->>'amount')::numeric) INTO v_sum FROM jsonb_array_elements(p_lines) x;
  IF abs(v_sum - v_amount) > 1 THEN
    RAISE EXCEPTION 'The lines come to %, the expense is %', to_char(v_sum, 'FM999,999,999,990.00'), to_char(v_amount, 'FM999,999,999,990.00');
  END IF;

  INSERT INTO expense_category_splits (expense_id, category_id, amount, note, created_by)
  SELECT p_expense, (x->>'category_id')::uuid, round((x->>'amount')::numeric, 2), NULLIF(btrim(x->>'note'), ''), auth.uid()
    FROM jsonb_array_elements(p_lines) x;
END $$;
REVOKE ALL ON FUNCTION public.set_expense_category_split(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_expense_category_split(uuid, jsonb) TO authenticated;

-- A mixed PO with a line nothing can place.
CREATE OR REPLACE FUNCTION public.po_has_unsorted_lines(p_bundle uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM po_line_categories(p_bundle) WHERE category_id IS NULL AND line_total > 0)
$$;

-- Fix-records issues (395): a hand split answers "vague ledger", and a
-- mixed PO with lines nothing can place is listed as "mixed, not sorted".
CREATE OR REPLACE FUNCTION public.expense_issues(e expenses)
 RETURNS text[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  SELECT COALESCE(array_agg(i) FILTER (WHERE i IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM expense_issue_dismissals d WHERE d.expense_id = e.id AND d.issue = i)), '{}')
  FROM unnest(ARRAY[
    CASE WHEN e.project_id IS NULL AND NOT e.is_overhead
          AND NOT (e.expense_type = 'purchase_order' AND po_has_line_projects(e.sourcing_bundle_id)) THEN 'no_project' END,
    CASE WHEN e.expense_type IS DISTINCT FROM 'vrf' AND NOT EXISTS (
      SELECT 1 FROM chart_of_accounts c
       WHERE c.category_id = CASE WHEN e.expense_type = 'purchase_order'
                                  THEN COALESCE(resolve_po_posting_category(e.sourcing_bundle_id), e.category_id)
                                  ELSE e.category_id END) THEN 'no_ledger' END,
    CASE WHEN e.vendor_id IS NULL AND e.paid_to_staff_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM labor_expense_workers w WHERE w.expense_id = e.id)
         THEN CASE WHEN btrim(COALESCE(e.vendors_name, '')) <> '' THEN 'typed_payee' ELSE 'no_payee' END END,
    CASE WHEN e.expense_type IS DISTINCT FROM 'purchase_order'
          AND EXISTS (SELECT 1 FROM categories c WHERE c.id = e.category_id AND c.category_name IN ('Multiple', 'PETTY'))
          AND NOT EXISTS (SELECT 1 FROM expense_category_splits s WHERE s.expense_id = e.id)
         THEN 'vague_ledger' END,
    CASE WHEN e.expense_type = 'purchase_order' AND e.sourcing_bundle_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM categories c WHERE c.id = e.category_id AND c.category_name = 'Multiple')
          AND NOT EXISTS (SELECT 1 FROM expense_category_splits s WHERE s.expense_id = e.id)
          AND po_has_unsorted_lines(e.sourcing_bundle_id)
         THEN 'mixed_unsorted' END,
    CASE WHEN e.receipt_url IS NULL AND e.payment_state IN ('paid', 'sent')
          AND e.expense_type IS DISTINCT FROM 'labor_payment' AND COALESCE(e.receipt_available, '') <> 'No'
          AND NOT EXISTS (SELECT 1 FROM vendor_receipts r WHERE r.expense_id = e.id AND r.document_url IS NOT NULL) THEN 'no_receipt' END,
    CASE WHEN e.payment_state = 'paid' AND e.payment_method = 'transfer' AND btrim(COALESCE(e.bank_ref, '')) = '' THEN 'no_bank_ref' END,
    CASE WHEN EXISTS (
      SELECT 1 FROM expenses o
       WHERE o.id <> e.id AND NOT COALESCE(o.is_archived, false)
         AND o.amount_etb = e.amount_etb AND abs(o.date - e.date) <= 3
         AND o.split_parent_id IS DISTINCT FROM e.id AND e.split_parent_id IS DISTINCT FROM o.id
         AND (   (e.vendor_id IS NOT NULL AND o.vendor_id = e.vendor_id)
              OR (e.paid_to_staff_id IS NOT NULL AND o.paid_to_staff_id = e.paid_to_staff_id)
              OR (e.vendor_id IS NULL AND btrim(COALESCE(e.vendors_name, '')) <> '' AND lower(btrim(o.vendors_name)) = lower(btrim(e.vendors_name))))
    ) THEN 'possible_duplicate' END
  ]) AS i
$function$;

-- Speed: admin, finance and the other roles that read every GRN line were
-- also paying for the project manager's per-line project check (2 s to
-- count the table as admin). The PM rule now steps aside for them; who can
-- read what is unchanged (a PM saw 308 lines before and after).
DROP POLICY IF EXISTS grn_items_read_project_manager ON public.goods_received_note_items;
CREATE POLICY grn_items_read_project_manager ON public.goods_received_note_items FOR SELECT TO public
  USING (COALESCE((SELECT get_user_role())::text, '') NOT IN ('admin', 'executive', 'finance', 'procurement_officer', 'stock_manager', 'logistics_officer')
         AND EXISTS (SELECT 1 FROM goods_received_notes g WHERE g.id = goods_received_note_items.grn_id AND bundle_touches_my_projects(g.sourcing_bundle_id)));

NOTIFY pgrst, 'reload schema';
