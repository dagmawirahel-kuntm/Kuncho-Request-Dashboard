-- Shop visits by vendor: which survey items a shop can be asked about.
--
-- Vendors only carry a broad trade (vendors.category, often empty), so what a
-- shop sells is read from our price history instead. For each vendor and each
-- item on the survey list:
--   sold    — they have priced or sold us this item before
--   trade   — shops in the same trade (vendors.category) have priced it
--   similar — at least 2 shops that sell what this vendor sells also sell it
--   none    — nothing suggests they carry it
-- The survey page lists the best shops for what is still needed, then the
-- items a picked shop is likely to have, their own last price first.

CREATE OR REPLACE FUNCTION market_survey_vendor_fit(p_vendor_id uuid DEFAULT NULL)
RETURNS TABLE (vendor_id uuid, stock_item_id uuid, fit text, reason text,
               last_price numeric, last_unit text, last_at timestamptz, times integer)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH basket AS (SELECT b.stock_item_id FROM market_survey_basket b),
  vp AS MATERIALIZED (
    SELECT m.source_vendor_id AS vendor_id, m.stock_item_id, count(*)::integer AS times,
           (array_agg(m.unit_price ORDER BY m.sourced_at DESC))[1] AS last_price,
           (array_agg(m.unit ORDER BY m.sourced_at DESC))[1] AS last_unit,
           max(m.sourced_at) AS last_at
    FROM market_prices m
    WHERE m.source_vendor_id IS NOT NULL AND m.stock_item_id IS NOT NULL AND NOT m.excluded_from_trends
    GROUP BY 1, 2
  ),
  vend AS MATERIALIZED (
    SELECT v.id, v.category FROM vendors v
    WHERE v.active AND (p_vendor_id IS NULL OR v.id = p_vendor_id)
  ),
  item_trade AS (
    SELECT DISTINCT vp.stock_item_id, v.category
    FROM vp JOIN vendors v ON v.id = vp.vendor_id
    WHERE v.category IS NOT NULL AND vp.stock_item_id IN (SELECT stock_item_id FROM basket)
  ),
  co AS (
    SELECT me.vendor_id, oi.stock_item_id, count(DISTINCT oi.vendor_id)::integer AS shops
    FROM vp me
    JOIN vend ON vend.id = me.vendor_id
    JOIN vp oj ON oj.stock_item_id = me.stock_item_id AND oj.vendor_id <> me.vendor_id
    JOIN vp oi ON oi.vendor_id = oj.vendor_id AND oi.stock_item_id IN (SELECT stock_item_id FROM basket)
    GROUP BY 1, 2
  )
  SELECT vend.id, b.stock_item_id,
    CASE WHEN vp.vendor_id IS NOT NULL THEN 'sold'
         WHEN it.category IS NOT NULL THEN 'trade'
         WHEN co.shops >= 2 THEN 'similar'
         ELSE 'none' END,
    CASE WHEN vp.vendor_id IS NOT NULL THEN NULL
         WHEN it.category IS NOT NULL THEN it.category
         WHEN co.shops >= 2 THEN co.shops::text END,
    vp.last_price, vp.last_unit, vp.last_at, vp.times
  FROM vend
  CROSS JOIN basket b
  LEFT JOIN vp ON vp.vendor_id = vend.id AND vp.stock_item_id = b.stock_item_id
  LEFT JOIN item_trade it ON it.stock_item_id = b.stock_item_id AND it.category = vend.category
  LEFT JOIN co ON co.vendor_id = vend.id AND co.stock_item_id = b.stock_item_id
$$;
REVOKE ALL ON FUNCTION market_survey_vendor_fit(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION market_survey_vendor_fit(uuid) TO authenticated;

-- Per vendor, how many of a survey's still-needed items (under 3 vendors,
-- not yet priced by them this month) they have sold before or likely carry.
CREATE OR REPLACE FUNCTION market_survey_vendor_summary(p_survey_id uuid)
RETURNS TABLE (vendor_id uuid, vendor_name text, category text, sold integer, likely integer, quoted integer)
LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  WITH q AS MATERIALIZED (
    SELECT m.stock_item_id, m.source_vendor_id
    FROM market_prices m
    WHERE m.survey_id = p_survey_id AND NOT m.excluded_from_trends AND m.source_vendor_id IS NOT NULL
  ),
  needed AS (
    SELECT b.stock_item_id FROM market_survey_basket b
    WHERE (SELECT count(DISTINCT q.source_vendor_id) FROM q WHERE q.stock_item_id = b.stock_item_id) < 3
  ),
  f AS (
    SELECT f.*, EXISTS (SELECT 1 FROM q WHERE q.stock_item_id = f.stock_item_id AND q.source_vendor_id = f.vendor_id) AS quoted,
           f.stock_item_id IN (SELECT stock_item_id FROM needed) AS is_needed
    FROM market_survey_vendor_fit(NULL) f
  )
  SELECT v.id, v.vendor_name, v.category,
    (count(*) FILTER (WHERE f.fit = 'sold' AND f.is_needed AND NOT f.quoted))::integer,
    (count(*) FILTER (WHERE f.fit IN ('trade', 'similar') AND f.is_needed AND NOT f.quoted))::integer,
    (count(*) FILTER (WHERE f.quoted))::integer
  FROM f JOIN vendors v ON v.id = f.vendor_id
  GROUP BY v.id, v.vendor_name, v.category
$$;
REVOKE ALL ON FUNCTION market_survey_vendor_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION market_survey_vendor_summary(uuid) TO authenticated;
