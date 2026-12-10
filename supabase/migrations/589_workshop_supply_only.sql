-- 589: the Workshop bucket carries only Zuriyash's workshop supply requests.
--
-- Workshop had become a catch-all: MDF, plywood, primer, tools and transport
-- bought for projects were filed there, so projects looked cheaper than they
-- were. From now on only Zuriyash's daily requests ("Workshop morning
-- request" / "afternoon request", entered by finance for her) reach Workshop.
-- Every other cost that sat in Workshop goes to "needs a project" for its
-- purchaser to say which project it was for.
--
-- PO bills are posted line by line onto their orders' projects when the bill
-- itself names no project (expense_cost_lines / po_project_split), so the
-- order is what decides: a PO mixing Zuriyash's request with a project's
-- order splits between Workshop and that project. Changing an order's project
-- now re-posts the bills that carry it.

-- ── Which orders are Zuriyash's ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION is_workshop_supply_request(p_name text)
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT COALESCE(p_name, '') ~* '^\s*work\s*shop\s*(morning|afternoon|request)'
$$;

CREATE OR REPLACE FUNCTION workshop_project_id()
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT id FROM projects WHERE is_internal AND btrim(project_name) = 'Workshop' ORDER BY created_at LIMIT 1
$$;

-- ── A record of what was moved and who should place it ───────────────────
CREATE TABLE IF NOT EXISTS cost_project_reviews (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                text NOT NULL CHECK (kind IN ('order', 'expense')),
  record_id           uuid NOT NULL,
  from_project_id     uuid REFERENCES projects(id),
  reason              text NOT NULL,
  owner_user_id       uuid,
  created_at          timestamptz NOT NULL DEFAULT now(),
  resolved_at         timestamptz,
  resolved_by         uuid,
  resolved_project_id uuid REFERENCES projects(id),
  UNIQUE (kind, record_id)
);
ALTER TABLE cost_project_reviews ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cost_project_reviews_read ON cost_project_reviews;
CREATE POLICY cost_project_reviews_read ON cost_project_reviews FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
GRANT SELECT ON cost_project_reviews TO authenticated;

-- ── An order's project decides where its PO lines are costed ─────────────
CREATE OR REPLACE FUNCTION repost_bills_for_order(p_order uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e record;
BEGIN
  FOR e IN
    SELECT DISTINCT x.id, x.in_parts FROM expenses x
      JOIN sourcing_bundle_items sbi ON sbi.bundle_id = x.sourcing_bundle_id
      JOIN order_items oi ON oi.id = sbi.order_item_id
     WHERE oi.order_id = p_order AND x.project_id IS NULL AND NOT COALESCE(x.is_archived, false)
  LOOP
    PERFORM sync_expense_accrual(e.id);
    PERFORM sync_expense_input_vat(e.id);
    PERFORM split_old_bill_onto_projects(e.id);
  END LOOP;
END $$;

CREATE OR REPLACE FUNCTION tg_order_project_changed()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM repost_bills_for_order(NEW.id);
  IF NEW.project_id IS NOT NULL THEN
    UPDATE cost_project_reviews SET resolved_at = now(), resolved_by = auth.uid(), resolved_project_id = NEW.project_id
     WHERE kind = 'order' AND record_id = NEW.id AND resolved_at IS NULL;
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS order_project_changed ON orders;
CREATE TRIGGER order_project_changed AFTER UPDATE OF project_id ON orders
  FOR EACH ROW WHEN (OLD.project_id IS DISTINCT FROM NEW.project_id)
  EXECUTE FUNCTION tg_order_project_changed();

CREATE OR REPLACE FUNCTION tg_expense_project_review_done()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.project_id IS NOT NULL OR NEW.is_overhead THEN
    UPDATE cost_project_reviews SET resolved_at = now(), resolved_by = auth.uid(), resolved_project_id = NEW.project_id
     WHERE kind = 'expense' AND record_id = NEW.id AND resolved_at IS NULL;
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS expense_project_review_done ON expenses;
CREATE TRIGGER expense_project_review_done AFTER UPDATE OF project_id, is_overhead ON expenses
  FOR EACH ROW EXECUTE FUNCTION tg_expense_project_review_done();

-- ── Move the past ────────────────────────────────────────────────────────
DO $move$
DECLARE
  w uuid := workshop_project_id();
  n_in int; n_out int; n_exp int;
BEGIN
  IF w IS NULL THEN RAISE EXCEPTION 'No Workshop project found'; END IF;

  -- 1. Zuriyash's requests with no project go to Workshop (their bills re-post).
  UPDATE orders SET project_id = w
   WHERE is_workshop_supply_request(order_name) AND project_id IS NULL AND NOT COALESCE(is_archived, false);
  GET DIAGNOSTICS n_in = ROW_COUNT;

  -- 2. Every other order in Workshop goes to "needs a project".
  INSERT INTO cost_project_reviews (kind, record_id, from_project_id, reason, owner_user_id)
  SELECT 'order', o.id, w, 'Was in Workshop: only Zuriyash''s workshop requests stay there',
         COALESCE((SELECT sb.procurement_officer_id FROM order_items oi
                     JOIN sourcing_bundle_items sbi ON sbi.order_item_id = oi.id
                     JOIN sourcing_bundles sb ON sb.id = sbi.bundle_id
                    WHERE oi.order_id = o.id AND sb.procurement_officer_id IS NOT NULL LIMIT 1), o.requested_by_user_id)
    FROM orders o
   WHERE o.project_id = w AND NOT is_workshop_supply_request(o.order_name)
  ON CONFLICT (kind, record_id) DO NOTHING;
  UPDATE orders SET project_id = NULL WHERE project_id = w AND NOT is_workshop_supply_request(order_name);
  GET DIAGNOSTICS n_out = ROW_COUNT;

  -- 3. Bills in Workshop. A PO bill stops naming Workshop and is costed by its
  --    lines (Zuriyash's lines stay in Workshop, the rest follow their orders).
  --    A bill stays only if it is all Zuriyash's (a PO of her requests, or
  --    the transport for one); the rest needs a project.
  CREATE TEMP TABLE _ws_bills ON COMMIT DROP AS
  SELECT e.id, e.sourcing_bundle_id IS NOT NULL AS is_po,
         EXISTS (SELECT 1 FROM sourcing_bundles sb
                   JOIN sourcing_bundle_items sbi ON sbi.bundle_id = sb.id
                   JOIN order_items oi ON oi.id = sbi.order_item_id
                   JOIN orders o ON o.id = oi.order_id
                  WHERE e.item_service_description ~* ('\m' || sb.bundle_code || '\M')
                    AND is_workshop_supply_request(o.order_name))
         -- a PO bill whose lines are all Zuriyash's requests stays as it is
         OR (e.sourcing_bundle_id IS NOT NULL
             AND EXISTS (SELECT 1 FROM sourcing_bundle_items sbi JOIN order_items oi ON oi.id = sbi.order_item_id
                           JOIN orders o ON o.id = oi.order_id
                          WHERE sbi.bundle_id = e.sourcing_bundle_id)
             AND NOT EXISTS (SELECT 1 FROM sourcing_bundle_items sbi JOIN order_items oi ON oi.id = sbi.order_item_id
                               JOIN orders o ON o.id = oi.order_id
                              WHERE sbi.bundle_id = e.sourcing_bundle_id AND NOT is_workshop_supply_request(o.order_name))) AS zuri_transport,
         COALESCE(e.purchaser_user_id, (SELECT procurement_officer_id FROM sourcing_bundles WHERE id = e.sourcing_bundle_id)) AS owner
    FROM expenses e
   WHERE e.project_id = w AND NOT COALESCE(e.is_archived, false);

  INSERT INTO cost_project_reviews (kind, record_id, from_project_id, reason, owner_user_id)
  SELECT 'expense', b.id, w,
         CASE WHEN b.is_po THEN 'PO bill was in Workshop: now costed by its lines'
              ELSE 'Was in Workshop: only Zuriyash''s workshop requests stay there' END,
         b.owner
    FROM _ws_bills b WHERE NOT b.zuri_transport
  ON CONFLICT (kind, record_id) DO NOTHING;

  UPDATE expenses e SET project_id = NULL, is_overhead = false
    FROM _ws_bills b WHERE b.id = e.id AND NOT b.zuri_transport;
  GET DIAGNOSTICS n_exp = ROW_COUNT;

  -- PO bills whose lines all have a project now are placed already.
  UPDATE cost_project_reviews r SET resolved_at = now(), resolved_project_id = NULL
    FROM expenses e
   WHERE r.kind = 'expense' AND r.record_id = e.id AND r.resolved_at IS NULL AND e.sourcing_bundle_id IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM sourcing_bundle_items sbi JOIN order_items oi ON oi.id = sbi.order_item_id
                       JOIN orders o ON o.id = oi.order_id
                      WHERE sbi.bundle_id = e.sourcing_bundle_id AND o.project_id IS NULL);

  RAISE NOTICE 'Zuriyash requests into Workshop: %, orders out: %, bills out: %', n_in, n_out, n_exp;
END $move$;

-- Bills already filed as overhead or no project that carry Zuriyash's lines:
-- re-post so those lines land in Workshop.
DO $repost$
DECLARE e record;
BEGIN
  FOR e IN
    SELECT DISTINCT x.id FROM expenses x
      JOIN sourcing_bundle_items sbi ON sbi.bundle_id = x.sourcing_bundle_id
      JOIN order_items oi ON oi.id = sbi.order_item_id
      JOIN orders o ON o.id = oi.order_id
     WHERE x.project_id IS NULL AND NOT COALESCE(x.is_archived, false) AND is_workshop_supply_request(o.order_name)
  LOOP
    PERFORM sync_expense_accrual(e.id);
    PERFORM sync_expense_input_vat(e.id);
    PERFORM split_old_bill_onto_projects(e.id);
  END LOOP;
END $repost$;

-- ── From now on ──────────────────────────────────────────────────────────
-- Zuriyash's requests land in Workshop by themselves; nothing else can.
CREATE OR REPLACE FUNCTION tg_order_workshop_only_supplies()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE w uuid := workshop_project_id();
BEGIN
  IF w IS NULL THEN RETURN NEW; END IF;
  IF NEW.project_id IS NULL AND is_workshop_supply_request(NEW.order_name) THEN
    NEW.project_id := w;
  ELSIF NEW.project_id = w AND NOT is_workshop_supply_request(NEW.order_name) THEN
    RAISE EXCEPTION 'Workshop takes only Zuriyash''s workshop requests (titled "Workshop morning request" or "Workshop afternoon request"). Pick the project this is for, or leave the project empty for the purchaser to place.';
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS order_workshop_only_supplies ON orders;
CREATE TRIGGER order_workshop_only_supplies BEFORE INSERT OR UPDATE OF project_id, order_name ON orders
  FOR EACH ROW EXECUTE FUNCTION tg_order_workshop_only_supplies();

-- ── What still needs a project ───────────────────────────────────────────
-- Orders with no project (their PO lines are costed nowhere until placed),
-- and bills with no project that aren't PO bills (a PO bill follows its orders).
CREATE OR REPLACE VIEW v_costs_needing_project WITH (security_invoker = true) AS
WITH order_value AS (
  SELECT oi.order_id,
         sum(COALESCE(sbi.quantity_actual, 0) * COALESCE(sbi.unit_price_actual, 0)) AS bought,
         string_agg(DISTINCT sb.bundle_code, ', ') AS po_codes,
         (array_agg(sb.procurement_officer_id) FILTER (WHERE sb.procurement_officer_id IS NOT NULL))[1] AS buyer
    FROM order_items oi
    JOIN sourcing_bundle_items sbi ON sbi.order_item_id = oi.id
    JOIN sourcing_bundles sb ON sb.id = sbi.bundle_id
   GROUP BY oi.order_id
)
SELECT 'order'::text AS kind, o.id, o.request_code AS code, btrim(o.order_name) AS title,
       (SELECT string_agg(oi.item_name, ', ' ORDER BY oi.sort_order) FROM order_items oi WHERE oi.order_id = o.id) AS detail,
       COALESCE(ov.bought, 0) AS amount, ov.po_codes, COALESCE(o.order_date, o.created_at::date) AS on_date,
       COALESCE(r.owner_user_id, ov.buyer, o.requested_by_user_id) AS owner_user_id,
       r.from_project_id, fp.project_name AS from_project, r.reason
  FROM orders o
  LEFT JOIN order_value ov ON ov.order_id = o.id
  LEFT JOIN cost_project_reviews r ON r.kind = 'order' AND r.record_id = o.id
  LEFT JOIN projects fp ON fp.id = r.from_project_id
 WHERE o.project_id IS NULL AND NOT COALESCE(o.is_archived, false) AND o.approval_status <> 'rejected'
UNION ALL
SELECT 'expense', e.id, e.expense_code, btrim(e.item_service_description), e.vendors_name,
       e.amount_etb, NULL, e.date,
       COALESCE(r.owner_user_id, e.purchaser_user_id),
       r.from_project_id, fp.project_name, r.reason
  FROM expenses e
  LEFT JOIN cost_project_reviews r ON r.kind = 'expense' AND r.record_id = e.id
  LEFT JOIN projects fp ON fp.id = r.from_project_id
 WHERE e.project_id IS NULL AND NOT e.is_overhead AND NOT COALESCE(e.is_archived, false)
   AND e.approval_status <> 'rejected' AND e.sourcing_bundle_id IS NULL AND e.split_parent_id IS NULL;

GRANT SELECT ON v_costs_needing_project TO authenticated;

-- Place an order or bill on a project (or a cost bucket).
CREATE OR REPLACE FUNCTION assign_cost_project(p_kind text, p_id uuid, p_project uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_owner uuid;
  v_role text := COALESCE(get_user_role()::text, '');
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  IF p_project IS NULL THEN RAISE EXCEPTION 'Pick a project'; END IF;
  SELECT owner_user_id INTO v_owner FROM v_costs_needing_project WHERE kind = p_kind AND id = p_id;
  IF v_role NOT IN ('admin', 'executive', 'finance', 'procurement_officer', 'operations_manager')
     AND auth.uid() IS DISTINCT FROM v_owner THEN
    RAISE EXCEPTION 'Only the purchaser, procurement, finance or admin can place this cost';
  END IF;
  IF p_kind = 'order' THEN
    UPDATE orders SET project_id = p_project WHERE id = p_id AND project_id IS NULL;
  ELSIF p_kind = 'expense' THEN
    UPDATE expenses SET project_id = p_project WHERE id = p_id AND project_id IS NULL;
  ELSE
    RAISE EXCEPTION 'Unknown kind %', p_kind;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Already placed: refresh the list'; END IF;
END $$;
REVOKE ALL ON FUNCTION assign_cost_project(text, uuid, uuid) FROM public;
GRANT EXECUTE ON FUNCTION assign_cost_project(text, uuid, uuid) TO authenticated;
