-- Market Trends, second pass: trust the numbers, then use them.
--
-- 1. Checks
--    v_market_price_jumps     a price more than 50% above or below the one
--                             before it for the same item and variant. With
--                             fewer than three prices the median outlier test
--                             (372) can't fire, so these slipped through:
--                             most are unit mix-ups. They join the review
--                             queue as reason 'jump' until someone keeps or
--                             leaves them out.
--    v_order_line_checks      bought lines whose requested quantity is far
--                             from what was bought (the curtain line asked for
--                             557,895: its total price, typed as a quantity).
--    check_order_line_quantity  fix the request to the bought quantity, or
--                             mark it right.
--    stock_item_typical_qty   what each item is usually requested in, so the
--                             order form can warn before it's saved.
-- 2. v_vendor_price_compare   items bought from two or more vendors: the last
--                             price paid, the cheapest vendor's latest price,
--                             and what each buy cost over the cheapest other
--                             vendor's price within 45 days of it.
-- 3. v_stock_item_spend       real spend per item from what was bought
--                             (bought quantity × price), its share, and
--                             whether it's a key item (the items that make up
--                             80% of spend, or bought 3+ times in 6 months).
-- 4. Price checks             an owner, and a check closes itself when the
--                             line it came from is bought, or a newer
--                             purchase or quote of the item arrives. A weekly
--                             nudge lists the ones open over a week.
-- 5. Volatility from history  every item read 'moderate'. Items with enough
--                             prices get one from how much their price moves
--                             (coefficient of variation over a year); their
--                             sub-category's items vote for the rest. A value
--                             set by procurement still wins.
-- 6. market_category_index    month by month, what we pay against each item's
--                             usual price (100 = usual), by category.

-- ── 1a. Price jumps ────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW v_market_price_jumps WITH (security_invoker = true) AS
WITH s AS (
  SELECT pp.id, pp.stock_item_id, pp.vkey, pp.per_base, pp.sourced_at,
         lag(pp.per_base) OVER (PARTITION BY pp.stock_item_id, pp.vkey ORDER BY pp.sourced_at, pp.created_at) AS prev_pb
  FROM v_market_price_points pp
  WHERE NOT pp.is_outlier AND pp.per_base > 0
)
SELECT s.id AS price_id, s.stock_item_id, s.vkey,
       round(s.prev_pb, 2) AS previous_per_base, round(s.per_base, 2) AS per_base,
       round((s.per_base - s.prev_pb) / s.prev_pb * 100, 1) AS jump_pct
FROM s
JOIN market_prices m ON m.id = s.id
WHERE s.prev_pb > 0
  AND m.reviewed_at IS NULL
  AND s.sourced_at >= now() - interval '180 days'
  AND (s.per_base > s.prev_pb * 1.5 OR s.per_base < s.prev_pb * 0.5);
GRANT SELECT ON v_market_price_jumps TO authenticated;

-- The review queue gains the jumps (columns appended).
CREATE OR REPLACE VIEW v_price_review_queue WITH (security_invoker = true) AS
SELECT pp.id AS price_id,
    pp.stock_item_id,
    si.item_name,
    si.unit AS item_unit,
    CASE
      WHEN pp.other_unit THEN 'unit'::text
      WHEN pp.variant_id IS NULL AND (EXISTS (SELECT 1 FROM item_variants x WHERE x.stock_item_id = pp.stock_item_id AND x.active)) THEN 'untagged'::text
      WHEN pp.is_outlier THEN 'outlier'::text
      ELSE 'jump'::text
    END AS reason,
    pp.unit_price,
    pp.unit,
    pp.sourced_at,
    pp.source,
    pp.source_reference,
    vd.vendor_name,
    pp.variant_id,
    iv.label AS variant_label,
    round(pp.variant_median::numeric, 2) AS variant_median,
    oi.item_name AS bought_as,
    oi.specifications AS bought_spec,
    ((SELECT count(*) FROM item_variants x WHERE x.stock_item_id = pp.stock_item_id AND x.active))::integer AS variant_count,
    j.previous_per_base AS previous_price,
    j.jump_pct
FROM v_market_price_points pp
  JOIN market_prices m ON m.id = pp.id
  JOIN stock_items si ON si.id = pp.stock_item_id
  LEFT JOIN item_variants iv ON iv.id = pp.variant_id
  LEFT JOIN vendors vd ON vd.id = pp.source_vendor_id
  LEFT JOIN order_items oi ON oi.id = pp.source_order_item_id
  LEFT JOIN v_market_price_jumps j ON j.price_id = pp.id
WHERE NOT pp.excluded_from_trends AND m.reviewed_at IS NULL
  AND (pp.other_unit
       OR pp.variant_id IS NULL AND (EXISTS (SELECT 1 FROM item_variants x WHERE x.stock_item_id = pp.stock_item_id AND x.active))
       OR pp.is_outlier
       OR j.price_id IS NOT NULL);

-- ── 1b. Order lines whose requested quantity doesn't match what was bought ─
ALTER TABLE order_items ADD COLUMN IF NOT EXISTS quantity_checked_at timestamptz;

CREATE OR REPLACE VIEW v_order_line_checks WITH (security_invoker = true) AS
SELECT oi.id AS order_item_id, oi.order_id, o.request_code, o.order_name,
       oi.item_name, oi.unit, oi.quantity AS requested_qty,
       sbi.quantity_actual AS bought_qty, sbi.unit_price_actual AS unit_price,
       round(sbi.quantity_actual * sbi.unit_price_actual, 2) AS bought_amount,
       CASE WHEN oi.quantity IS NOT NULL THEN round(oi.quantity * sbi.unit_price_actual, 2) END AS requested_amount,
       b.bundle_code, COALESCE(b.approved_at, b.submitted_at, b.created_at) AS bought_at,
       CASE WHEN oi.quantity IS NULL OR oi.quantity <= 0 THEN 'missing'
            WHEN oi.quantity >= sbi.quantity_actual * 5 THEN 'more'
            ELSE 'less' END AS reason
FROM sourcing_bundle_items sbi
JOIN order_items oi ON oi.id = sbi.order_item_id
JOIN orders o ON o.id = oi.order_id
JOIN sourcing_bundles b ON b.id = sbi.bundle_id
WHERE sbi.quantity_actual > 0 AND COALESCE(sbi.unit_price_actual, 0) > 0
  AND oi.quantity_checked_at IS NULL
  AND b.status::text IN ('approved', 'ordered', 'fulfilled')
  AND (oi.quantity IS NULL OR oi.quantity <= 0
       OR oi.quantity >= sbi.quantity_actual * 5
       OR sbi.quantity_actual >= oi.quantity * 5);
GRANT SELECT ON v_order_line_checks TO authenticated;

-- p_quantity: the right requested quantity; NULL keeps it and marks it right.
CREATE OR REPLACE FUNCTION check_order_line_quantity(p_order_item_id uuid, p_quantity numeric DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF get_user_role() IS NULL OR get_user_role()::text NOT IN ('admin', 'executive', 'procurement_officer') THEN
    RAISE EXCEPTION 'Only procurement can correct order line quantities';
  END IF;
  IF p_quantity IS NOT NULL AND p_quantity <= 0 THEN RAISE EXCEPTION 'The quantity must be above zero'; END IF;
  UPDATE order_items
     SET quantity = COALESCE(p_quantity, quantity),
         quantity_checked_at = now(), updated_at = now()
   WHERE id = p_order_item_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order line not found'; END IF;
END $$;
REVOKE ALL ON FUNCTION check_order_line_quantity(uuid, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION check_order_line_quantity(uuid, numeric) TO authenticated;

-- What an item is usually requested in (needs three lines). Medians only, so
-- it reads across everyone's orders.
CREATE OR REPLACE FUNCTION stock_item_typical_qty(p_ids uuid[])
RETURNS TABLE (stock_item_id uuid, median_qty numeric, max_qty numeric, lines integer)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT oi.stock_item_id,
         round(percentile_cont(0.5) WITHIN GROUP (ORDER BY oi.quantity)::numeric, 2),
         max(oi.quantity),
         count(*)::integer
  FROM order_items oi
  WHERE oi.stock_item_id = ANY (p_ids) AND oi.quantity > 0
    AND oi.created_at >= now() - interval '365 days'
  GROUP BY oi.stock_item_id
  HAVING count(*) >= 3
$$;
REVOKE ALL ON FUNCTION stock_item_typical_qty(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION stock_item_typical_qty(uuid[]) TO authenticated;

-- The curtain request: 85.83 m² at 6,500 typed as a quantity of 557,895.
-- The purchase recorded 85.83, which is what was bought.
DO $$
BEGIN
  PERFORM set_config('app.notify_off', 'on', true);
  UPDATE order_items oi
     SET quantity = sbi.quantity_actual, quantity_checked_at = now(), updated_at = now()
    FROM sourcing_bundle_items sbi
   WHERE sbi.order_item_id = oi.id
     AND oi.item_name = 'Curtain(85.83m2*6500)'
     AND oi.quantity = 557895
     AND sbi.quantity_actual = 85.83;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'Curtain line not corrected: %', SQLERRM;
END $$;

-- ── 2. Vendors side by side ────────────────────────────────────────────────
CREATE OR REPLACE VIEW v_vendor_price_compare WITH (security_invoker = true) AS
WITH pts AS (
  SELECT pp.id, pp.stock_item_id, pp.vkey, pp.variant_id, pp.per_base::numeric AS pb, pp.base_unit,
         pp.sourced_at, pp.created_at, pp.source_vendor_id AS vid,
         sbi.quantity_actual AS qty, pp.unit_price * sbi.quantity_actual AS amt
  FROM v_market_price_points pp
  JOIN market_prices m ON m.id = pp.id
  JOIN sourcing_bundle_items sbi ON sbi.id = m.source_bundle_item_id
  WHERE pp.source = 'purchase' AND NOT pp.is_outlier AND pp.per_base > 0
    AND pp.source_vendor_id IS NOT NULL AND sbi.quantity_actual > 0
    AND pp.sourced_at >= now() - interval '180 days'
    AND NOT EXISTS (SELECT 1 FROM v_market_price_jumps j WHERE j.price_id = pp.id)
), grp AS (
  SELECT stock_item_id, vkey FROM pts GROUP BY 1, 2 HAVING count(DISTINCT vid) >= 2
), o AS (
  SELECT p.*,
         (SELECT min(x.pb) FROM pts x
           WHERE x.stock_item_id = p.stock_item_id AND x.vkey = p.vkey AND x.vid <> p.vid
             AND abs(extract(epoch FROM x.sourced_at - p.sourced_at)) <= 45 * 86400) AS alt_pb
  FROM pts p JOIN grp g ON g.stock_item_id = p.stock_item_id AND g.vkey = p.vkey
), lv AS (
  SELECT DISTINCT ON (p.stock_item_id, p.vkey, p.vid) p.stock_item_id, p.vkey, p.vid, p.pb, p.sourced_at
  FROM pts p JOIN grp g ON g.stock_item_id = p.stock_item_id AND g.vkey = p.vkey
  ORDER BY p.stock_item_id, p.vkey, p.vid, p.sourced_at DESC, p.created_at DESC
), best AS (
  SELECT DISTINCT ON (stock_item_id, vkey) stock_item_id, vkey, vid, pb, sourced_at
  FROM lv ORDER BY stock_item_id, vkey, pb, sourced_at DESC
), last AS (
  SELECT DISTINCT ON (p.stock_item_id, p.vkey) p.stock_item_id, p.vkey, p.vid, p.pb, p.sourced_at, p.variant_id, p.base_unit
  FROM pts p JOIN grp g ON g.stock_item_id = p.stock_item_id AND g.vkey = p.vkey
  ORDER BY p.stock_item_id, p.vkey, p.sourced_at DESC, p.created_at DESC
), agg AS (
  SELECT stock_item_id, vkey,
         count(DISTINCT vid)::integer AS vendors, count(*)::integer AS buys,
         round(sum(amt), 2) AS spend_180d,
         round(COALESCE(sum(amt * (1 - alt_pb / pb)) FILTER (WHERE alt_pb < pb), 0), 2) AS overpaid_180d,
         count(*) FILTER (WHERE alt_pb < pb * 0.98)::integer AS buys_over
  FROM o GROUP BY 1, 2
)
SELECT a.stock_item_id, si.item_name, si.item_code, si.main_category, sc.item_name AS sub_category_name,
       l.variant_id, iv.label AS variant_label, l.base_unit AS unit,
       a.vendors, a.buys, a.spend_180d, a.overpaid_180d, a.buys_over,
       round(l.pb, 2) AS last_price, l.vid AS last_vendor_id, lvn.vendor_name AS last_vendor_name, l.sourced_at AS last_at,
       round(b.pb, 2) AS best_price, b.vid AS best_vendor_id, bvn.vendor_name AS best_vendor_name, b.sourced_at AS best_at,
       CASE WHEN b.pb > 0 THEN round((l.pb - b.pb) / b.pb * 100, 1) END AS gap_pct
FROM agg a
JOIN last l ON l.stock_item_id = a.stock_item_id AND l.vkey = a.vkey
JOIN best b ON b.stock_item_id = a.stock_item_id AND b.vkey = a.vkey
JOIN stock_items si ON si.id = a.stock_item_id
LEFT JOIN sub_categories sc ON sc.id = si.sub_category_id
LEFT JOIN item_variants iv ON iv.id = l.variant_id
LEFT JOIN vendors lvn ON lvn.id = l.vid
LEFT JOIN vendors bvn ON bvn.id = b.vid;
GRANT SELECT ON v_vendor_price_compare TO authenticated;

-- ── 3. Spend per item, and which items matter ──────────────────────────────
CREATE OR REPLACE VIEW v_stock_item_spend WITH (security_invoker = true) AS
WITH b AS (
  SELECT m.stock_item_id, m.unit_price * sbi.quantity_actual AS amt, sbi.quantity_actual AS qty
  FROM market_prices m
  JOIN sourcing_bundle_items sbi ON sbi.id = m.source_bundle_item_id
  WHERE m.source = 'purchase' AND m.stock_item_id IS NOT NULL
    AND m.sourced_at >= now() - interval '180 days' AND sbi.quantity_actual > 0
), a AS (
  SELECT stock_item_id, sum(amt) AS spend, sum(qty) AS qty, count(*)::integer AS lines FROM b GROUP BY 1
), r AS (
  SELECT a.*, sum(spend) OVER (ORDER BY spend DESC, stock_item_id ROWS UNBOUNDED PRECEDING) AS cum,
         sum(spend) OVER () AS tot,
         row_number() OVER (ORDER BY spend DESC, stock_item_id) AS spend_rank
  FROM a
)
SELECT stock_item_id, round(spend, 2) AS spend_180d, qty AS qty_180d, lines AS lines_180d,
       spend_rank::integer,
       round(spend / NULLIF(tot, 0) * 100, 2) AS share_pct,
       ((cum - spend) < tot * 0.8 OR lines >= 3) AS is_key
FROM r;
GRANT SELECT ON v_stock_item_spend TO authenticated;

-- ── 4. Price checks: an owner, and they close themselves ───────────────────
ALTER TABLE market_price_check_requests
  ADD COLUMN IF NOT EXISTS assigned_to_staff_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS fulfilled_via text;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'mpcr_fulfilled_via_check') THEN
    ALTER TABLE market_price_check_requests ADD CONSTRAINT mpcr_fulfilled_via_check
      CHECK (fulfilled_via IS NULL OR fulfilled_via IN ('answer', 'purchase', 'quote'));
  END IF;
END $$;
UPDATE market_price_check_requests SET fulfilled_via = 'answer' WHERE status = 'fulfilled' AND fulfilled_via IS NULL;

-- A newer purchase or quote of the item answers the check; so does buying
-- the very line that asked for it.
CREATE OR REPLACE FUNCTION close_price_checks_from_price()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_lines uuid[];
BEGIN
  IF NEW.stock_item_id IS NULL OR NEW.excluded_from_trends OR NEW.source NOT IN ('purchase', 'verified_quote')
     OR COALESCE(NEW.unit_price, 0) <= 0 THEN
    RETURN NEW;
  END IF;
  WITH c AS (
    UPDATE market_price_check_requests r
       SET status = 'fulfilled', fulfilled_by_market_price_id = NEW.id, fulfilled_at = now(), updated_at = now(),
           fulfilled_via = CASE WHEN NEW.source = 'purchase' THEN 'purchase' ELSE 'quote' END
     WHERE r.status = 'open' AND r.stock_item_id = NEW.stock_item_id
       AND ((NEW.source_order_item_id IS NOT NULL AND r.order_item_id = NEW.source_order_item_id)
            OR NEW.sourced_at >= r.created_at)
    RETURNING r.order_item_id)
  SELECT array_agg(order_item_id) INTO v_lines FROM c WHERE order_item_id IS NOT NULL;
  IF v_lines IS NOT NULL THEN
    BEGIN
      UPDATE order_items SET needs_market_check = false, updated_at = now()
       WHERE id = ANY (v_lines) AND needs_market_check;
    EXCEPTION WHEN OTHERS THEN
      -- e.g. the project's costing is closed: the check is still answered.
      NULL;
    END;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_market_prices_close_checks ON market_prices;
CREATE TRIGGER trg_market_prices_close_checks
  AFTER INSERT OR UPDATE OF stock_item_id, unit_price, sourced_at, excluded_from_trends ON market_prices
  FOR EACH ROW EXECUTE FUNCTION close_price_checks_from_price();

-- Close the ones already answered by a later price.
DO $$
DECLARE r record;
BEGIN
  PERFORM set_config('app.notify_off', 'on', true);
  FOR r IN
    SELECT DISTINCT ON (q.id) q.id AS request_id, m.id AS price_id, m.source, q.order_item_id
    FROM market_price_check_requests q
    JOIN market_prices m ON m.stock_item_id = q.stock_item_id
     AND m.source IN ('purchase', 'verified_quote') AND NOT m.excluded_from_trends AND m.unit_price > 0
     AND ((m.source_order_item_id IS NOT NULL AND m.source_order_item_id = q.order_item_id) OR m.sourced_at >= q.created_at)
    WHERE q.status = 'open'
    ORDER BY q.id, (m.source_order_item_id IS NOT DISTINCT FROM q.order_item_id) DESC, m.sourced_at DESC
  LOOP
    UPDATE market_price_check_requests
       SET status = 'fulfilled', fulfilled_by_market_price_id = r.price_id, fulfilled_at = now(), updated_at = now(),
           fulfilled_via = CASE WHEN r.source = 'purchase' THEN 'purchase' ELSE 'quote' END
     WHERE id = r.request_id;
    IF r.order_item_id IS NOT NULL THEN
      BEGIN
        UPDATE order_items SET needs_market_check = false, updated_at = now() WHERE id = r.order_item_id AND needs_market_check;
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END IF;
  END LOOP;
END $$;

-- Weekly nudge: the owner, or every procurement officer for unowned ones.
INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order) VALUES
  ('price_check.waiting', 'Purchasing', 'Price checks waiting', 'Procurement: price checks open for more than a week, every Monday', 'normal', 28)
ON CONFLICT (kind) DO UPDATE SET grp = EXCLUDED.grp, label = EXCLUDED.label, description = EXCLUDED.description,
  default_priority = EXCLUDED.default_priority, sort_order = EXCLUDED.sort_order;

CREATE OR REPLACE FUNCTION price_check_nudge_weekly()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE
  v_today date := (now() AT TIME ZONE 'Africa/Addis_Ababa')::date;
  v_proc uuid[] := notify_role_users(ARRAY['procurement_officer']);
  u uuid; v_lines text[]; v_n integer := 0;
BEGIN
  CREATE TEMP TABLE IF NOT EXISTS _pc_waiting (user_id uuid, line text, days integer) ON COMMIT DROP;
  TRUNCATE _pc_waiting;
  INSERT INTO _pc_waiting
  SELECT t.uid, COALESCE(si.item_name, r.item_description, 'Price check') || ' · ' || (v_today - r.created_at::date) || ' days',
         v_today - r.created_at::date
  FROM market_price_check_requests r
  LEFT JOIN stock_items si ON si.id = r.stock_item_id
  CROSS JOIN LATERAL unnest(CASE WHEN r.assigned_to_staff_id IS NOT NULL
                                 THEN ARRAY[notify_staff_user(r.assigned_to_staff_id)] ELSE v_proc END) AS t(uid)
  WHERE r.status = 'open' AND r.created_at < now() - interval '7 days' AND t.uid IS NOT NULL;

  FOR u IN SELECT DISTINCT user_id FROM _pc_waiting LOOP
    SELECT array_agg(line ORDER BY days DESC) INTO v_lines FROM _pc_waiting WHERE user_id = u;
    v_n := v_n + notify(ARRAY[u], 'price_check.waiting',
      CASE WHEN cardinality(v_lines) = 1 THEN 'Price check waiting: ' || v_lines[1]
           ELSE cardinality(v_lines) || ' price checks waiting over a week' END,
      CASE WHEN cardinality(v_lines) = 1 THEN NULL
           ELSE '• ' || array_to_string(v_lines[1:15], E'\n• ')
                || CASE WHEN cardinality(v_lines) > 15 THEN E'\n…and ' || (cardinality(v_lines) - 15) || ' more' ELSE '' END END,
      '/procurement/price-check-requests', NULL, NULL, NULL, 'price_check.waiting:' || v_today, '{}'::jsonb, true);
  END LOOP;
  RETURN v_n;
END $f$;
REVOKE EXECUTE ON FUNCTION price_check_nudge_weekly() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  PERFORM cron.unschedule('kuncho-price-check-nudge') FROM cron.job WHERE jobname = 'kuncho-price-check-nudge';
  PERFORM cron.schedule('kuncho-price-check-nudge', '19 6 * * 1', 'SELECT public.price_check_nudge_weekly()');
END $$;

-- ── 5. Volatility from price history ───────────────────────────────────────
CREATE OR REPLACE VIEW v_item_price_volatility WITH (security_invoker = true) AS
WITH pts AS (
  SELECT pp.stock_item_id, pp.vkey, pp.per_base::numeric AS pb, pp.sourced_at
  FROM v_market_price_points pp
  WHERE NOT pp.is_outlier AND pp.per_base > 0 AND pp.sourced_at >= now() - interval '365 days'
    AND NOT EXISTS (SELECT 1 FROM v_market_price_jumps j WHERE j.price_id = pp.id)
), s AS (
  SELECT stock_item_id, vkey, count(*) AS n, stddev_samp(pb) / NULLIF(avg(pb), 0) AS cv
  FROM pts GROUP BY 1, 2
  HAVING count(*) >= 3 AND count(DISTINCT date_trunc('week', sourced_at)) >= 2
), i AS (
  SELECT stock_item_id, sum(cv * n) / sum(n) AS cv, sum(n)::integer AS n FROM s GROUP BY 1
)
SELECT i.stock_item_id, si.sub_category_id, round(i.cv, 3) AS cv, i.n AS prices,
       CASE WHEN i.cv >= 0.20 THEN 'volatile' WHEN i.cv < 0.05 THEN 'stable' ELSE 'moderate' END AS volatility
FROM i JOIN stock_items si ON si.id = i.stock_item_id;
GRANT SELECT ON v_item_price_volatility TO authenticated;

CREATE OR REPLACE VIEW v_sub_category_price_volatility WITH (security_invoker = true) AS
WITH c AS (
  SELECT sub_category_id, percentile_cont(0.5) WITHIN GROUP (ORDER BY cv) AS cv, count(*)::integer AS items
  FROM v_item_price_volatility WHERE sub_category_id IS NOT NULL
  GROUP BY 1 HAVING count(*) >= 2
)
SELECT sub_category_id, round(cv::numeric, 3) AS cv, items,
       CASE WHEN cv >= 0.20 THEN 'volatile' WHEN cv < 0.05 THEN 'stable' ELSE 'moderate' END AS volatility
FROM c;
GRANT SELECT ON v_sub_category_price_volatility TO authenticated;

CREATE OR REPLACE FUNCTION get_item_volatility(p_stock_item_id uuid)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT COALESCE(si.volatility, sc.volatility, hv.volatility, shv.volatility, 'moderate')
  FROM stock_items si
  LEFT JOIN sub_categories sc ON sc.id = si.sub_category_id
  LEFT JOIN v_item_price_volatility hv ON hv.stock_item_id = si.id
  LEFT JOIN v_sub_category_price_volatility shv ON shv.sub_category_id = si.sub_category_id
  WHERE si.id = p_stock_item_id;
$$;

-- The latest-price view: volatility now falls back on history, and two
-- columns are appended: where the volatility came from, and whether the
-- latest price is an unchecked jump.
CREATE OR REPLACE VIEW v_stock_item_latest_price WITH (security_invoker = true) AS
 WITH items AS (
         SELECT si.id, si.item_name, si.amharic_name, si.item_code, si.unit, si.sub_category_id, si.main_category,
            sc.item_name AS sub_category_name,
            COALESCE(si.volatility, sc.volatility, hv.volatility, shv.volatility, 'moderate'::text) AS volatility,
            CASE WHEN si.volatility IS NOT NULL THEN 'item'
                 WHEN sc.volatility IS NOT NULL THEN 'category'
                 WHEN hv.volatility IS NOT NULL THEN 'history'
                 WHEN shv.volatility IS NOT NULL THEN 'category_history'
                 ELSE 'default' END AS volatility_source
           FROM stock_items si
             LEFT JOIN sub_categories sc ON sc.id = si.sub_category_id
             LEFT JOIN v_item_price_volatility hv ON hv.stock_item_id = si.id
             LEFT JOIN v_sub_category_price_volatility shv ON shv.sub_category_id = si.sub_category_id
          WHERE si.active
        ), p AS MATERIALIZED (
         SELECT pp.id, pp.stock_item_id, pp.variant_id, pp.unit_price, pp.unit, pp.sourced_at, pp.created_at,
            pp.source, pp.source_vendor_id, pp.source_reference, pp.source_order_item_id, pp.excluded_from_trends,
            pp.vkey, pp.per_base, pp.base_unit, pp.other_unit, pp.variant_median, pp.is_outlier,
            row_number() OVER (PARTITION BY pp.stock_item_id ORDER BY pp.sourced_at DESC, pp.created_at DESC) AS rn
           FROM v_market_price_points pp
             JOIN items i ON i.id = pp.stock_item_id
          WHERE NOT pp.other_unit
        ), lat AS (
         SELECT p.* FROM p WHERE p.rn = 1
        ), g AS MATERIALIZED (
         SELECT p.*,
            row_number() OVER (PARTITION BY p.stock_item_id ORDER BY p.sourced_at DESC, p.created_at DESC) AS grn
           FROM p
             JOIN lat ON lat.stock_item_id = p.stock_item_id AND lat.vkey = p.vkey
          WHERE NOT p.is_outlier OR p.rn = 1
        ), all_agg AS (
         SELECT p.stock_item_id,
            count(*) FILTER (WHERE p.sourced_at >= (now() - '180 days'::interval)) AS prices_180d,
            count(*) FILTER (WHERE p.source = 'purchase'::text AND p.sourced_at >= (now() - '180 days'::interval)) AS buys_180d,
            count(DISTINCT p.source_vendor_id) FILTER (WHERE p.sourced_at >= (now() - '180 days'::interval)) AS vendors_180d,
            max(p.sourced_at) FILTER (WHERE p.source = 'purchase'::text) AS last_bought_at,
            count(*) FILTER (WHERE p.variant_id IS NULL AND NOT p.excluded_from_trends AND p.sourced_at >= (now() - '180 days'::interval)) AS untagged_180d
           FROM p
          GROUP BY p.stock_item_id
        ), agg AS (
         SELECT g.stock_item_id,
            min(g.unit_price) FILTER (WHERE g.sourced_at >= (now() - '180 days'::interval) AND NOT g.is_outlier) AS min_180d,
            max(g.unit_price) FILTER (WHERE g.sourced_at >= (now() - '180 days'::interval) AND NOT g.is_outlier) AS max_180d,
            round(avg(g.unit_price) FILTER (WHERE g.sourced_at >= (now() - '180 days'::interval) AND NOT g.is_outlier), 2) AS avg_180d,
            (array_agg(g.unit_price ORDER BY g.sourced_at) FILTER (WHERE g.sourced_at >= (now() - '90 days'::interval) AND NOT g.is_outlier))[1] AS first_90d_price,
            min(g.sourced_at) FILTER (WHERE g.sourced_at >= (now() - '90 days'::interval) AND NOT g.is_outlier) AS first_90d_at
           FROM g
          GROUP BY g.stock_item_id
        ), base90 AS (
         SELECT DISTINCT ON (g.stock_item_id) g.stock_item_id, g.unit_price
           FROM g
          WHERE g.sourced_at <= (now() - '90 days'::interval) AND NOT g.is_outlier
          ORDER BY g.stock_item_id, g.sourced_at DESC
        ), prev AS (
         SELECT g.stock_item_id, g.unit_price, g.sourced_at FROM g WHERE g.grn = 2
        ), ver AS (
         SELECT DISTINCT ON (p.stock_item_id) p.stock_item_id, p.unit_price, p.sourced_at
           FROM p
          WHERE p.source = ANY (ARRAY['verified_quote'::text, 'check_request_response'::text])
          ORDER BY p.stock_item_id, p.sourced_at DESC
        ), vc AS (
         SELECT item_variants.stock_item_id, count(*) AS variant_count
           FROM item_variants
          WHERE item_variants.active
          GROUP BY item_variants.stock_item_id
        ), j AS (
         SELECT i.id, i.item_name, i.amharic_name, i.item_code, i.unit, i.sub_category_id, i.main_category,
            i.sub_category_name, i.volatility, i.volatility_source,
            l.id AS latest_id, l.unit_price AS latest_price, l.sourced_at AS latest_at, l.source AS latest_source,
            l.source_vendor_id AS latest_vendor_id, l.variant_id AS latest_variant_id, l.per_base AS latest_per_base,
            l.base_unit AS latest_base_unit, COALESCE(l.is_outlier, false) AS latest_is_outlier,
            pv.unit_price AS previous_price, pv.sourced_at AS previous_at,
            ver.unit_price AS verified_price, ver.sourced_at AS verified_at,
            aa.prices_180d, aa.buys_180d, aa.vendors_180d, aa.last_bought_at, aa.untagged_180d,
            a.min_180d, a.max_180d, a.avg_180d,
            COALESCE(b90.unit_price,
                CASE WHEN a.first_90d_at <= (l.sourced_at - '7 days'::interval) THEN a.first_90d_price ELSE NULL::numeric END) AS base_90d,
            CASE WHEN l.sourced_at IS NULL THEN NULL::integer
                 ELSE GREATEST(0, (EXTRACT(epoch FROM now() - l.sourced_at) / 86400.0)::integer) END AS days_old,
            COALESCE(vc.variant_count, 0::bigint) AS variant_count
           FROM items i
             LEFT JOIN lat l ON l.stock_item_id = i.id
             LEFT JOIN prev pv ON pv.stock_item_id = i.id
             LEFT JOIN ver ON ver.stock_item_id = i.id
             LEFT JOIN all_agg aa ON aa.stock_item_id = i.id
             LEFT JOIN agg a ON a.stock_item_id = i.id
             LEFT JOIN base90 b90 ON b90.stock_item_id = i.id
             LEFT JOIN vc ON vc.stock_item_id = i.id
        )
 SELECT j.id AS stock_item_id, j.item_name, j.amharic_name, j.item_code, j.unit, j.sub_category_id, j.volatility,
    j.latest_price AS latest_any_price, j.latest_at AS latest_any_sourced_at, j.latest_source AS latest_any_source,
    j.latest_vendor_id AS latest_any_vendor_id, j.verified_price AS latest_verified_price,
    j.verified_at AS latest_verified_sourced_at, j.latest_price AS display_price,
    j.latest_source AS display_price_source, j.latest_at AS display_price_sourced_at,
    j.days_old AS days_since_display_price,
    CASE WHEN j.days_old IS NULL THEN 'outdated'::text
         WHEN j.days_old <= cfg.fresh_days_max THEN 'fresh'::text
         WHEN j.days_old <= cfg.aging_days_max THEN 'aging'::text
         WHEN j.days_old <= cfg.stale_days_max THEN 'stale'::text
         ELSE 'outdated'::text END AS freshness,
    CASE WHEN j.latest_is_outlier OR j.base_90d IS NULL OR j.base_90d = 0::numeric OR j.latest_price IS NULL THEN NULL::numeric
         ELSE round((j.latest_price - j.base_90d) / j.base_90d * 100::numeric, 2) END AS price_trend_90d_pct,
    j.main_category, j.sub_category_name, j.latest_id AS display_price_id, v.vendor_name AS display_vendor_name,
    j.previous_price, j.previous_at AS previous_sourced_at,
    CASE WHEN j.latest_is_outlier OR j.previous_price IS NULL OR j.previous_price = 0::numeric OR j.latest_price IS NULL THEN NULL::numeric
         ELSE round((j.latest_price - j.previous_price) / j.previous_price * 100::numeric, 1) END AS change_vs_previous_pct,
    COALESCE(j.prices_180d, 0::bigint)::integer AS prices_180d,
    COALESCE(j.buys_180d, 0::bigint)::integer AS buys_180d,
    j.min_180d, j.max_180d, j.avg_180d,
    COALESCE(j.vendors_180d, 0::bigint)::integer AS vendors_180d,
    j.last_bought_at, j.latest_variant_id, iv.label AS latest_variant_label,
    round(j.latest_per_base, 2) AS latest_price_per_base, j.latest_base_unit AS base_unit,
    j.latest_is_outlier, j.variant_count::integer AS variant_count,
    CASE WHEN j.variant_count > 0 THEN COALESCE(j.untagged_180d, 0::bigint) ELSE 0::bigint END::integer AS untagged_prices_180d,
    j.volatility_source,
    (jp.price_id IS NOT NULL) AS latest_is_jump
   FROM j
     LEFT JOIN market_price_freshness_config cfg ON cfg.volatility = j.volatility
     LEFT JOIN vendors v ON v.id = j.latest_vendor_id
     LEFT JOIN item_variants iv ON iv.id = j.latest_variant_id
     LEFT JOIN v_market_price_jumps jp ON jp.price_id = j.latest_id;

-- ── 6. What we pay against usual, month by month ───────────────────────────
-- For each item (and variant) bought in two or more months: its median price
-- each month over its median month. A category's month is the geometric mean
-- of its items' ratios, ×100. "All materials" pools every item.
CREATE OR REPLACE FUNCTION market_category_index(p_months integer DEFAULT 12)
RETURNS TABLE (category text, month date, index_value numeric, items integer)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path TO 'public' AS $$
  WITH pts AS (
    SELECT pp.stock_item_id, pp.vkey, pp.per_base::double precision AS pb,
           date_trunc('month', pp.sourced_at)::date AS mon,
           COALESCE(si.main_category, 'not_categorised') AS cat
    FROM v_market_price_points pp
    JOIN stock_items si ON si.id = pp.stock_item_id
    WHERE NOT pp.is_outlier AND pp.per_base > 0
      AND pp.sourced_at >= date_trunc('month', now()) - make_interval(months => GREATEST(p_months, 2) - 1)
      AND NOT EXISTS (SELECT 1 FROM v_market_price_jumps j WHERE j.price_id = pp.id)
  ), im AS (
    SELECT stock_item_id, vkey, cat, mon, percentile_cont(0.5) WITHIN GROUP (ORDER BY pb) AS mpb
    FROM pts GROUP BY 1, 2, 3, 4
  ), ref AS (
    SELECT stock_item_id, vkey, percentile_cont(0.5) WITHIN GROUP (ORDER BY mpb) AS r
    FROM im GROUP BY 1, 2 HAVING count(*) >= 2
  ), rel AS (
    SELECT im.cat, im.mon, ln(im.mpb / ref.r) AS lr
    FROM im JOIN ref ON ref.stock_item_id = im.stock_item_id AND ref.vkey = im.vkey
    WHERE ref.r > 0 AND im.mpb > 0
  )
  SELECT cat, mon, round((100 * exp(avg(lr)))::numeric, 1), count(*)::integer FROM rel GROUP BY 1, 2
  UNION ALL
  SELECT 'all', mon, round((100 * exp(avg(lr)))::numeric, 1), count(*)::integer FROM rel GROUP BY 2
  ORDER BY 1, 2
$$;
GRANT EXECUTE ON FUNCTION market_category_index(integer) TO authenticated;

-- Who can own a price check: active procurement officers' staff records.
-- user_profiles is only readable to its owner, so this hands out names only.
CREATE OR REPLACE FUNCTION price_check_owner_options()
RETURNS TABLE (staff_id uuid, employee_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT s.id, s.employee_name
  FROM user_profiles u
  JOIN staff s ON s.user_id = u.id
  WHERE u.role::text = 'procurement_officer' AND u.account_status IS DISTINCT FROM 'disabled'
    AND get_user_role()::text IN ('admin', 'executive', 'procurement_officer', 'finance')
  ORDER BY s.employee_name
$$;
REVOKE ALL ON FUNCTION price_check_owner_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION price_check_owner_options() TO authenticated;
