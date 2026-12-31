-- 636: a purchase request bought directly by an expense follows that expense.
--
-- "Create expense" on a request line has always recorded which line the
-- expense covers (expense_order_items), but nothing read it: the line stayed
-- pending, the request stayed open and its page only listed purchase orders.
-- A line could be bought twice because it still looked unbought.
--
-- A line on an expense is now sourced, the same as a line on a PO (partly, if
-- the expense covers part of the quantity). It opens again when the expense is
-- rejected, voided, archived or deleted. A line on a PO keeps following the PO.

-- An expense that still counts.
CREATE OR REPLACE FUNCTION public.expense_is_live(e expenses) RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT e.approval_status::text <> 'rejected' AND e.payment_state IS DISTINCT FROM 'void' AND NOT COALESCE(e.is_archived, false)
$$;

CREATE OR REPLACE FUNCTION public.order_item_follow_expenses(p_item uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE i order_items%ROWTYPE; v_n int; v_qty numeric; v_new text;
BEGIN
  SELECT * INTO i FROM order_items WHERE id = p_item;
  -- Cancelled, or coming from the store: not the expense's to change.
  IF i.id IS NULL OR i.status IN ('cancelled', 'stock_fulfilled', 'stock_pending_dispatch') THEN RETURN; END IF;
  IF EXISTS (SELECT 1 FROM sourcing_bundle_items s JOIN sourcing_bundles b ON b.id = s.bundle_id
              WHERE s.order_item_id = p_item AND b.status::text <> 'cancelled') THEN RETURN; END IF;
  SELECT count(*), sum(COALESCE(x.quantity_covered, i.quantity, 1)) INTO v_n, v_qty
    FROM expense_order_items x JOIN expenses e ON e.id = x.expense_id
   WHERE x.order_item_id = p_item AND expense_is_live(e);
  v_new := CASE WHEN v_n = 0 THEN CASE WHEN i.status IN ('sourced', 'partially_sourced') THEN 'pending' ELSE i.status END
                WHEN v_qty >= COALESCE(i.quantity, 0) THEN 'sourced' ELSE 'partially_sourced' END;
  IF v_new IS DISTINCT FROM i.status THEN UPDATE order_items SET status = v_new, updated_at = now() WHERE id = p_item; END IF;
END $$;
REVOKE ALL ON FUNCTION public.order_item_follow_expenses(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_order_item_follows_link() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN PERFORM order_item_follow_expenses(OLD.order_item_id); END IF;
  IF TG_OP <> 'DELETE' THEN PERFORM order_item_follow_expenses(NEW.order_item_id); END IF;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_order_item_follows_link ON expense_order_items;
CREATE TRIGGER trg_order_item_follows_link AFTER INSERT OR UPDATE OR DELETE ON expense_order_items
  FOR EACH ROW EXECUTE FUNCTION trg_order_item_follows_link();

CREATE OR REPLACE FUNCTION public.trg_order_items_follow_expense() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM order_item_follow_expenses(x.order_item_id) FROM expense_order_items x WHERE x.expense_id = NEW.id;
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_zz_order_items_follow_expense ON expenses;
CREATE TRIGGER trg_zz_order_items_follow_expense AFTER UPDATE OF approval_status, payment_state, is_archived ON expenses
  FOR EACH ROW WHEN (OLD.approval_status IS DISTINCT FROM NEW.approval_status OR OLD.payment_state IS DISTINCT FROM NEW.payment_state
                     OR OLD.is_archived IS DISTINCT FROM NEW.is_archived)
  EXECUTE FUNCTION trg_order_items_follow_expense();

-- The expenses behind a request, for its page. Whoever can open the request
-- sees which expense bought each line and how far it has got; the amount only
-- if they can open the expense itself.
CREATE OR REPLACE FUNCTION public.order_expense_lines(p_items uuid[])
RETURNS TABLE(order_item_id uuid, quantity numeric, expense_id uuid, expense_code text, approval_status text, payment_state text, spent_on date)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT x.order_item_id, x.quantity_covered, e.id, e.expense_code, e.approval_status::text, e.payment_state, e.date
    FROM expense_order_items x JOIN expenses e ON e.id = x.expense_id
   WHERE x.order_item_id = ANY (p_items) AND auth.uid() IS NOT NULL AND e.payment_state IS DISTINCT FROM 'void' AND NOT COALESCE(e.is_archived, false)
$$;
REVOKE ALL ON FUNCTION public.order_expense_lines(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.order_expense_lines(uuid[]) TO authenticated;

CREATE OR REPLACE FUNCTION public.order_expenses_of(p_order uuid)
RETURNS TABLE(order_item_id uuid, quantity numeric, expense_id uuid, expense_code text, approval_status text, payment_state text, spent_on date,
              amount numeric, payee text, can_open boolean)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  SELECT l.*, e.amount_etb, COALESCE(v.vendor_name, s.employee_name, NULLIF(btrim(e.vendors_name), '')), e.id IS NOT NULL
    FROM order_expense_lines(ARRAY(SELECT i.id FROM order_items i WHERE i.order_id = p_order)) l
    LEFT JOIN expenses e ON e.id = l.expense_id
    LEFT JOIN vendors v ON v.id = e.vendor_id
    LEFT JOIN v_staff_directory s ON s.id = e.paid_to_staff_id
   ORDER BY l.spent_on, l.expense_code
$$;
REVOKE ALL ON FUNCTION public.order_expenses_of(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.order_expenses_of(uuid) TO authenticated;

-- One line's direct purchase, for the lists on a job and on a repair:
-- 'paid' once paid expenses cover it, 'open' while they are on the way.
CREATE OR REPLACE FUNCTION public.order_item_bought(p_item uuid) RETURNS TABLE(state text, amount numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT CASE WHEN count(*) = 0 THEN NULL
              WHEN sum(COALESCE(x.quantity_covered, i.quantity, 1)) FILTER (WHERE e.payment_state = 'paid') >= COALESCE(i.quantity, 0) THEN 'paid' ELSE 'open' END,
         CASE WHEN can_see_job_costs() THEN round(sum(e.amount_etb / (SELECT count(*) FROM expense_order_items y WHERE y.expense_id = e.id)), 2) END
    FROM order_items i JOIN expense_order_items x ON x.order_item_id = i.id JOIN expenses e ON e.id = x.expense_id AND expense_is_live(e)
   WHERE i.id = p_item AND auth.uid() IS NOT NULL GROUP BY i.quantity
$$;
REVOKE ALL ON FUNCTION public.order_item_bought(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.order_item_bought(uuid) TO authenticated;

CREATE FUNCTION pg_temp.patch(p_fn regprocedure, VARIADIC p text[]) RETURNS void LANGUAGE plpgsql AS $$
DECLARE d text := pg_get_functiondef(p_fn); i int := 1; n int;
BEGIN
  WHILE i <= array_length(p, 1) LOOP
    n := (length(d) - length(replace(d, p[i], ''))) / length(p[i]);
    IF n <> p[i + 2]::int THEN RAISE EXCEPTION '% : % found % times', p_fn, left(p[i], 60), n; END IF;
    d := replace(d, p[i], p[i + 1]);
    i := i + 3;
  END LOOP;
  EXECUTE d;
END $$;

SELECT pg_temp.patch('maint_job_requests(uuid)',
  'oi.unit_price_est, x.actual, x.due,', 'oi.unit_price_est, NULLIF(COALESCE(x.actual, 0) + COALESCE(q.amount, 0), 0) AS actual, x.due, q.state AS bought,', '1',
  'oi.status = ''stock_fulfilled'' OR x.arrived THEN ''done''', 'oi.status = ''stock_fulfilled'' OR x.arrived OR q.state = ''paid'' THEN ''done''', '1',
  'WHEN x.ordered OR x.sourcing OR oi.status IN', 'WHEN x.ordered OR x.sourcing OR q.state = ''open'' OR oi.status IN', '1',
  'WHEN x.ordered THEN ''Ordered'' WHEN x.sourcing', 'WHEN q.state = ''paid'' THEN ''Bought'' WHEN q.state = ''open'' THEN ''Being paid'' WHEN x.ordered THEN ''Ordered'' WHEN x.sourcing', '1',
  'WHERE s.order_item_id = oi.id) x ON true', 'WHERE s.order_item_id = oi.id) x ON true
      LEFT JOIN LATERAL order_item_bought(oi.id) q ON true', '1',
  'WHEN g.done = g.live THEN ''All arrived''', 'WHEN g.done = g.live THEN CASE WHEN g.bought > 0 THEN ''Bought'' ELSE ''All arrived'' END', '1',
  'g.live || '' arrived''', 'g.live || CASE WHEN g.bought > 0 THEN '' bought'' ELSE '' arrived'' END', '1',
  'WHEN g.moving > 0 THEN ''On its way''', 'WHEN g.moving > 0 THEN CASE WHEN g.paying = g.moving THEN ''Being paid'' ELSE ''On its way'' END', '1',
  'count(*) FILTER (WHERE st = ''moving'') AS moving,', 'count(*) FILTER (WHERE st = ''moving'') AS moving,
             count(*) FILTER (WHERE st = ''done'' AND it.bought = ''paid'') AS bought, count(*) FILTER (WHERE st = ''moving'' AND it.bought = ''open'') AS paying,', '1');

SELECT pg_temp.patch('work_order_requests(uuid)',
  'b.status::text AS bundle_status, b.expected_delivery_date,', 'b.status::text AS bundle_status, q.state AS bought, q.amount AS bought_amount, b.expected_delivery_date,', '1',
  'b.status::text <> ''cancelled''
     WHERE', 'b.status::text <> ''cancelled''
      LEFT JOIN LATERAL order_item_bought(oi.id) q ON true
     WHERE', '1',
  'item_status <> ''cancelled'' AND bundle_status = ''fulfilled'') AS delivered,', 'item_status <> ''cancelled'' AND (bundle_status = ''fulfilled'' OR bought = ''paid'')) AS delivered,
           bool_or(bought = ''paid'') AS any_bought, bool_or(bought = ''open'') AS paying,', '1',
  'FILTER (WHERE bundle_status IS NOT NULL) AS actual,', 'FILTER (WHERE bundle_status IS NOT NULL) AS on_pos, sum(bought_amount) AS direct,', '1',
  'p.ordered OR p.sourcing OR p.from_store THEN ''moving''', 'p.ordered OR p.sourcing OR p.from_store OR p.paying THEN ''moving''', '1',
  'WHEN p.delivered >= p.live THEN ''Delivered''', 'WHEN p.delivered >= p.live THEN CASE WHEN p.any_bought THEN ''Bought'' ELSE ''Delivered'' END', '1',
  'WHEN p.delivered > 0 THEN ''Part delivered''', 'WHEN p.delivered > 0 THEN CASE WHEN p.any_bought THEN ''Part bought'' ELSE ''Part delivered'' END', '1',
  'WHEN p.sourcing THEN ''Being sourced''', 'WHEN p.sourcing THEN ''Being sourced'' WHEN p.paying THEN ''Being paid''', '1',
  'COALESCE(NULLIF(p.actual, 0), p.est), (p.actual IS NULL OR p.actual = 0),', 'COALESCE(NULLIF(COALESCE(p.on_pos, 0) + COALESCE(p.direct, 0), 0), p.est), COALESCE(p.on_pos, 0) + COALESCE(p.direct, 0) = 0,', '1');

-- The requests already bought this way.
SELECT order_item_follow_expenses(x.order_item_id) FROM (SELECT DISTINCT order_item_id FROM expense_order_items) x;
