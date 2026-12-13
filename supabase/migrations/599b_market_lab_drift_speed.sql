-- 599b: project price drift read the price points view four times (8.7 s).
-- Same result, read once.
CREATE OR REPLACE FUNCTION project_price_drift_items()
RETURNS TABLE(project_id uuid, stock_item_id uuid, item_name text, unit text, vkey text, base_from date,
              base_pb double precision, buys integer, spend numeric, extra numeric, last_bought_at timestamptz)
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  WITH pts AS MATERIALIZED (
    SELECT pp.id, pp.stock_item_id, pp.vkey, pp.per_base::double precision AS pb, pp.sourced_at, pp.source
    FROM v_market_price_points pp
    WHERE NOT pp.is_outlier AND pp.per_base > 0
  ), jumps AS MATERIALIZED (
    SELECT price_id FROM v_market_price_jumps
  ), buys AS (
    SELECT p.id, p.stock_item_id, p.vkey, p.pb, p.sourced_at,
           sbi.unit_price_actual * sbi.quantity_actual AS spend,
           COALESCE(oi.used_for_project_id, o.project_id) AS project_id
    FROM pts p
    JOIN market_prices m ON m.id = p.id
    JOIN sourcing_bundle_items sbi ON sbi.id = m.source_bundle_item_id
    JOIN order_items oi ON oi.id = sbi.order_item_id
    JOIN orders o ON o.id = oi.order_id
    WHERE p.source = 'purchase' AND NOT EXISTS (SELECT 1 FROM jumps j WHERE j.price_id = p.id)
  ), proj AS (
    SELECT p.id AS project_id, COALESCE(p.start_date, f.first_order) AS started
    FROM projects p
    LEFT JOIN (SELECT o.project_id, min(o.created_at)::date AS first_order FROM orders o GROUP BY 1) f ON f.project_id = p.id
  ), first_pt AS (
    SELECT p.stock_item_id, p.vkey, min(p.sourced_at)::date AS first_at FROM pts p GROUP BY 1, 2
  ), lines AS (
    SELECT b.*, GREATEST(pr.started, f.first_at) AS base_from
    FROM buys b JOIN proj pr ON pr.project_id = b.project_id
    JOIN first_pt f ON f.stock_item_id = b.stock_item_id AND f.vkey = b.vkey
  ), keys AS (
    SELECT DISTINCT l.stock_item_id, l.vkey, l.base_from FROM lines l
  ), base AS (
    SELECT k.stock_item_id, k.vkey, k.base_from,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY p.pb) AS base_pb
    FROM keys k JOIN pts p ON p.stock_item_id = k.stock_item_id AND p.vkey = k.vkey
     AND p.sourced_at >= k.base_from AND p.sourced_at < k.base_from + 45
    GROUP BY 1, 2, 3
  )
  SELECT l.project_id, l.stock_item_id, si.item_name, si.unit, l.vkey, b.base_from, b.base_pb,
         count(*)::int, sum(l.spend), sum(l.spend * (1 - b.base_pb / l.pb))::numeric, max(l.sourced_at)
  FROM lines l
  JOIN base b ON b.stock_item_id = l.stock_item_id AND b.vkey = l.vkey AND b.base_from = l.base_from
  JOIN stock_items si ON si.id = l.stock_item_id
  WHERE b.base_pb > 0
  GROUP BY l.project_id, l.stock_item_id, si.item_name, si.unit, l.vkey, b.base_from, b.base_pb
$f$;
GRANT EXECUTE ON FUNCTION project_price_drift_items() TO authenticated;

DROP VIEW IF EXISTS v_project_price_drift;
DROP VIEW IF EXISTS v_project_price_drift_items;
CREATE VIEW v_project_price_drift_items WITH (security_invoker = true) AS
SELECT * FROM project_price_drift_items();
GRANT SELECT ON v_project_price_drift_items TO authenticated;

CREATE VIEW v_project_price_drift WITH (security_invoker = true) AS
SELECT d.project_id, p.project_name, p.start_date,
       (p.handed_over_at IS NULL AND p.costing_closed_at IS NULL) AS is_open,
       min(d.base_from) AS base_from,
       count(*)::int AS items, sum(d.buys)::int AS buys,
       sum(d.spend) AS spend, sum(d.extra) AS extra,
       round((100 * sum(d.extra) / NULLIF(sum(d.spend) - sum(d.extra), 0))::numeric, 1) AS extra_pct,
       max(d.last_bought_at) AS last_bought_at
FROM project_price_drift_items() d JOIN projects p ON p.id = d.project_id
GROUP BY d.project_id, p.project_name, p.start_date, p.handed_over_at, p.costing_closed_at;
GRANT SELECT ON v_project_price_drift TO authenticated;
