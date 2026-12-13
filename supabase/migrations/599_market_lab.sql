-- 599: Market Trends as a research lab.
--
--  1. Notes on the price index (what happened that month).
--  2. Birr per US dollar by month, and items marked imported or local, with
--     an index for each so the exchange rate's pull can be seen.
--  3. A monthly price survey: a fixed basket of items, each priced by three
--     or more vendors every month, so the index compares like with like and
--     shows prices from vendors we don't buy from.
--  4. Vendor scorecard: where each vendor's prices sit against the usual
--     price, and whether they charge more than they quoted.
--  5. Buy now or wait, for key items with enough price history.
--  6. Price change on each project since it started.
--  7. Monthly run on the 1st: opens the survey and announces the report.

-- ── 1. Notes on the index ────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS market_index_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month date NOT NULL CHECK (month = date_trunc('month', month)::date),
  category text NOT NULL DEFAULT 'all',
  body text NOT NULL CHECK (length(btrim(body)) BETWEEN 1 AND 500),
  created_by uuid DEFAULT auth.uid(),
  created_by_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS market_index_notes_month ON market_index_notes (month);
ALTER TABLE market_index_notes ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION market_index_notes_stamp()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
BEGIN
  NEW.created_by := auth.uid();
  NEW.created_by_name := (SELECT full_name FROM user_profiles WHERE id = auth.uid());
  NEW.created_at := now();
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS trg_market_index_notes_stamp ON market_index_notes;
CREATE TRIGGER trg_market_index_notes_stamp BEFORE INSERT ON market_index_notes
  FOR EACH ROW EXECUTE FUNCTION market_index_notes_stamp();

DROP POLICY IF EXISTS min_read ON market_index_notes;
CREATE POLICY min_read ON market_index_notes FOR SELECT
  USING ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer','finance']::user_role[]));
DROP POLICY IF EXISTS min_insert ON market_index_notes;
CREATE POLICY min_insert ON market_index_notes FOR INSERT
  WITH CHECK ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer']::user_role[]));
DROP POLICY IF EXISTS min_delete ON market_index_notes;
CREATE POLICY min_delete ON market_index_notes FOR DELETE
  USING (created_by = (SELECT auth.uid()) OR (SELECT get_user_role()) = 'admin'::user_role);
GRANT SELECT, INSERT, DELETE ON market_index_notes TO authenticated;

-- ── 2. Exchange rate and where items come from ───────────────────────────────
CREATE TABLE IF NOT EXISTS market_fx_rates (
  month date PRIMARY KEY CHECK (month = date_trunc('month', month)::date),
  usd_etb numeric NOT NULL CHECK (usd_etb > 0),
  note text,
  entered_by uuid DEFAULT auth.uid(),
  entered_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE market_fx_rates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS mfx_read ON market_fx_rates;
CREATE POLICY mfx_read ON market_fx_rates FOR SELECT
  USING ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer','finance']::user_role[]));
DROP POLICY IF EXISTS mfx_write ON market_fx_rates;
CREATE POLICY mfx_write ON market_fx_rates FOR ALL
  USING ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer','finance']::user_role[]))
  WITH CHECK ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer','finance']::user_role[]));
GRANT SELECT, INSERT, UPDATE, DELETE ON market_fx_rates TO authenticated;

ALTER TABLE sub_categories ADD COLUMN IF NOT EXISTS supply_origin text
  CHECK (supply_origin IN ('imported', 'local'));
ALTER TABLE stock_items ADD COLUMN IF NOT EXISTS supply_origin text
  CHECK (supply_origin IN ('imported', 'local'));
COMMENT ON COLUMN stock_items.supply_origin IS 'imported or local; null = use the sub-category''s';

-- Same reading as market_category_index (100 = each item's usual price),
-- grouped by where the items come from.
CREATE OR REPLACE FUNCTION market_origin_index(p_months integer DEFAULT 12)
RETURNS TABLE(origin text, month date, index_value numeric, items integer)
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  WITH pts AS (
    SELECT pp.stock_item_id, pp.vkey, pp.per_base::double precision AS pb,
           date_trunc('month', pp.sourced_at)::date AS mon,
           COALESCE(si.supply_origin, sc.supply_origin, 'not_set') AS org
    FROM v_market_price_points pp
    JOIN stock_items si ON si.id = pp.stock_item_id
    LEFT JOIN sub_categories sc ON sc.id = si.sub_category_id
    WHERE NOT pp.is_outlier AND pp.per_base > 0
      AND pp.sourced_at >= date_trunc('month', now()) - make_interval(months => GREATEST(p_months, 2) - 1)
      AND NOT EXISTS (SELECT 1 FROM v_market_price_jumps j WHERE j.price_id = pp.id)
  ), im AS (
    SELECT stock_item_id, vkey, org, mon, percentile_cont(0.5) WITHIN GROUP (ORDER BY pb) AS mpb
    FROM pts GROUP BY 1, 2, 3, 4
  ), ref AS (
    SELECT stock_item_id, vkey, percentile_cont(0.5) WITHIN GROUP (ORDER BY mpb) AS r
    FROM im GROUP BY 1, 2 HAVING count(*) >= 2
  ), rel AS (
    SELECT im.org, im.mon, ln(im.mpb / ref.r) AS lr
    FROM im JOIN ref ON ref.stock_item_id = im.stock_item_id AND ref.vkey = im.vkey
    WHERE ref.r > 0 AND im.mpb > 0
  )
  SELECT org, mon, round((100 * exp(avg(lr)))::numeric, 1), count(*)::integer FROM rel GROUP BY 1, 2
  ORDER BY 1, 2
$f$;
GRANT EXECUTE ON FUNCTION market_origin_index(integer) TO authenticated;

-- ── 3. Monthly price survey ──────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS market_survey_basket (
  stock_item_id uuid PRIMARY KEY REFERENCES stock_items(id) ON DELETE CASCADE,
  assigned_to_staff_id uuid REFERENCES staff(id) ON DELETE SET NULL,
  added_by uuid DEFAULT auth.uid(),
  added_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE market_survey_basket ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS msb_read ON market_survey_basket;
CREATE POLICY msb_read ON market_survey_basket FOR SELECT
  USING ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer','finance']::user_role[]));
DROP POLICY IF EXISTS msb_write ON market_survey_basket;
CREATE POLICY msb_write ON market_survey_basket FOR ALL
  USING ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer']::user_role[]))
  WITH CHECK ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer']::user_role[]));
GRANT SELECT, INSERT, UPDATE, DELETE ON market_survey_basket TO authenticated;

CREATE TABLE IF NOT EXISTS market_surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  month date NOT NULL UNIQUE CHECK (month = date_trunc('month', month)::date),
  closes_on date NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE market_surveys ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS ms_read ON market_surveys;
CREATE POLICY ms_read ON market_surveys FOR SELECT
  USING ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer','finance']::user_role[]));
DROP POLICY IF EXISTS ms_write ON market_surveys;
CREATE POLICY ms_write ON market_surveys FOR UPDATE
  USING ((SELECT get_user_role()) = ANY (ARRAY['admin','executive','procurement_officer']::user_role[]));
GRANT SELECT, UPDATE ON market_surveys TO authenticated;

ALTER TABLE market_prices ADD COLUMN IF NOT EXISTS survey_id uuid REFERENCES market_surveys(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS market_prices_survey ON market_prices (survey_id) WHERE survey_id IS NOT NULL;

-- Opens the month's survey if it isn't open yet. Closes on the 20th.
CREATE OR REPLACE FUNCTION market_survey_ensure(p_month date DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE
  v_month date := date_trunc('month', COALESCE(p_month, (now() AT TIME ZONE 'Africa/Addis_Ababa')::date))::date;
  v_id uuid;
BEGIN
  IF auth.uid() IS NOT NULL AND (get_user_role() IS NULL
     OR get_user_role() NOT IN ('admin','executive','procurement_officer')) THEN
    RAISE EXCEPTION 'Only procurement can open a survey';
  END IF;
  INSERT INTO market_surveys (month, closes_on) VALUES (v_month, v_month + 19)
  ON CONFLICT (month) DO NOTHING;
  SELECT id INTO v_id FROM market_surveys WHERE month = v_month;
  RETURN v_id;
END $f$;
GRANT EXECUTE ON FUNCTION market_survey_ensure(date) TO authenticated;

-- A survey quote is a verified quote tagged with the survey (and variant).
CREATE OR REPLACE FUNCTION log_survey_price(p_survey_id uuid, p_stock_item_id uuid, p_unit_price numeric,
  p_vendor_id uuid, p_variant_id uuid DEFAULT NULL, p_reference text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SET search_path TO 'public' AS $f$
DECLARE v_id uuid;
BEGIN
  IF p_vendor_id IS NULL THEN RAISE EXCEPTION 'A survey price needs the vendor'; END IF;
  IF NOT EXISTS (SELECT 1 FROM market_surveys WHERE id = p_survey_id) THEN RAISE EXCEPTION 'Survey not found'; END IF;
  v_id := log_verified_market_price(p_stock_item_id, p_unit_price, p_vendor_id, 'Monthly price survey', p_reference);
  UPDATE market_prices SET survey_id = p_survey_id WHERE id = v_id;
  IF p_variant_id IS NOT NULL THEN
    PERFORM review_market_prices(ARRAY[v_id], p_variant_id, false, NULL);
  END IF;
  RETURN v_id;
END $f$;
GRANT EXECUTE ON FUNCTION log_survey_price(uuid, uuid, numeric, uuid, uuid, text) TO authenticated;

-- One row per survey × basket item.
CREATE OR REPLACE VIEW v_market_survey_items WITH (security_invoker = true) AS
SELECT s.id AS survey_id, s.month, s.closes_on, b.stock_item_id, si.item_name, si.item_code, si.unit,
       b.assigned_to_staff_id,
       COALESCE(q.quotes, 0) AS quotes,
       COALESCE(q.vendors, 0) AS vendors,
       q.lowest, q.lowest_vendor_id, q.last_quote_at,
       lp.unit_price AS last_paid, lp.sourced_at AS last_paid_at
FROM market_surveys s
CROSS JOIN market_survey_basket b
JOIN stock_items si ON si.id = b.stock_item_id
LEFT JOIN LATERAL (
  SELECT count(*)::int AS quotes, count(DISTINCT m.source_vendor_id)::int AS vendors,
         min(m.unit_price) AS lowest,
         (array_agg(m.source_vendor_id ORDER BY m.unit_price))[1] AS lowest_vendor_id,
         max(m.sourced_at) AS last_quote_at
  FROM market_prices m
  WHERE m.survey_id = s.id AND m.stock_item_id = b.stock_item_id AND NOT m.excluded_from_trends
) q ON true
LEFT JOIN LATERAL (
  SELECT m.unit_price, m.sourced_at FROM market_prices m
  WHERE m.stock_item_id = b.stock_item_id AND m.source = 'purchase' AND NOT m.excluded_from_trends
  ORDER BY m.sourced_at DESC LIMIT 1
) lp ON true;
GRANT SELECT ON v_market_survey_items TO authenticated;

-- Start the basket with the 40 regularly bought items we spend most on.
INSERT INTO market_survey_basket (stock_item_id, added_by)
SELECT stock_item_id, NULL FROM v_stock_item_spend
WHERE is_key AND lines_180d >= 3 ORDER BY spend_rank LIMIT 40
ON CONFLICT DO NOTHING;

-- ── 4. Vendor scorecard ─────────────────────────────────────────────────────
-- Over the last year: each vendor's prices against the item's usual price
-- (median of every vendor's prices for it, 3+ prices), and their purchase
-- prices against their own quote for the same item in the 60 days before.
CREATE OR REPLACE VIEW v_vendor_scorecard WITH (security_invoker = true) AS
WITH pts AS (
  SELECT pp.id, pp.stock_item_id, pp.vkey, pp.source, pp.source_vendor_id AS vendor_id,
         pp.per_base::double precision AS pb, pp.unit_price, pp.sourced_at
  FROM v_market_price_points pp
  WHERE NOT pp.is_outlier AND pp.per_base > 0 AND pp.source_vendor_id IS NOT NULL
    AND pp.sourced_at >= now() - interval '365 days'
    AND pp.source IN ('purchase', 'verified_quote')
    AND NOT EXISTS (SELECT 1 FROM v_market_price_jumps j WHERE j.price_id = pp.id)
), usual AS (
  SELECT stock_item_id, vkey, percentile_cont(0.5) WITHIN GROUP (ORDER BY pb) AS med, count(*) AS n
  FROM pts GROUP BY 1, 2
), rel AS (
  SELECT p.vendor_id, ln(p.pb / u.med) AS lr
  FROM pts p JOIN usual u ON u.stock_item_id = p.stock_item_id AND u.vkey = p.vkey
  WHERE u.n >= 3 AND u.med > 0
), pairs AS (
  SELECT b.vendor_id, ln(b.pb / q.pb) AS lr
  FROM pts b
  JOIN LATERAL (
    SELECT q.pb FROM pts q
    WHERE q.vendor_id = b.vendor_id AND q.stock_item_id = b.stock_item_id AND q.vkey = b.vkey
      AND q.source = 'verified_quote' AND q.sourced_at <= b.sourced_at
      AND q.sourced_at > b.sourced_at - interval '60 days'
    ORDER BY q.sourced_at DESC LIMIT 1
  ) q ON true
  WHERE b.source = 'purchase' AND q.pb > 0
), agg AS (
  SELECT vendor_id,
         count(*) FILTER (WHERE source = 'verified_quote')::int AS quotes,
         count(*) FILTER (WHERE source = 'purchase')::int AS buys,
         count(DISTINCT stock_item_id)::int AS items,
         max(sourced_at) AS last_at
  FROM pts GROUP BY 1
)
SELECT a.vendor_id, v.vendor_name, a.quotes, a.buys, a.items, a.last_at,
       (SELECT round(((exp(avg(r.lr)) - 1) * 100)::numeric, 1) FROM rel r WHERE r.vendor_id = a.vendor_id) AS vs_market_pct,
       (SELECT count(*)::int FROM rel r WHERE r.vendor_id = a.vendor_id) AS compared,
       (SELECT round(((exp(avg(p.lr)) - 1) * 100)::numeric, 1) FROM pairs p WHERE p.vendor_id = a.vendor_id) AS paid_vs_quoted_pct,
       (SELECT count(*)::int FROM pairs p WHERE p.vendor_id = a.vendor_id) AS quote_pairs,
       COALESCE((SELECT sum(sbi.unit_price_actual * sbi.quantity_actual) FROM sourcing_bundle_items sbi
                 JOIN sourcing_bundles sb ON sb.id = sbi.bundle_id
                 WHERE sb.vendor_id = a.vendor_id AND sb.approved_at >= now() - interval '365 days'), 0) AS spend_365d
FROM agg a JOIN vendors v ON v.id = a.vendor_id;
GRANT SELECT ON v_vendor_scorecard TO authenticated;

-- ── 5. Buy now or wait ──────────────────────────────────────────────────────
-- Key items only, and only with 270+ days and 6+ prices of history. Compares
-- the last 60 days with the 120 before; an imported item also leans on the
-- exchange rate when the last two months of it are entered.
CREATE OR REPLACE FUNCTION market_buy_signals()
RETURNS TABLE(stock_item_id uuid, item_name text, origin text, signal text, change_pct numeric,
              history_days integer, prices integer, reason text)
LANGUAGE sql STABLE SET search_path TO 'public' AS $f$
  WITH key AS (
    SELECT s.stock_item_id FROM v_stock_item_spend s WHERE s.is_key
  ), pts AS (
    SELECT pp.stock_item_id, pp.vkey, pp.per_base::double precision AS pb, pp.sourced_at
    FROM v_market_price_points pp JOIN key k ON k.stock_item_id = pp.stock_item_id
    WHERE NOT pp.is_outlier AND pp.per_base > 0
      AND NOT EXISTS (SELECT 1 FROM v_market_price_jumps j WHERE j.price_id = pp.id)
  ), main_v AS (
    SELECT DISTINCT ON (stock_item_id) stock_item_id, vkey FROM pts
    GROUP BY 1, 2 ORDER BY stock_item_id, count(*) DESC
  ), hist AS (
    SELECT p.stock_item_id,
           (max(p.sourced_at)::date - min(p.sourced_at)::date) AS span,
           count(*)::int AS n,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY p.pb) FILTER (WHERE p.sourced_at >= now() - interval '60 days') AS recent,
           percentile_cont(0.5) WITHIN GROUP (ORDER BY p.pb) FILTER (WHERE p.sourced_at < now() - interval '60 days'
                                                                      AND p.sourced_at >= now() - interval '180 days') AS prior
    FROM pts p JOIN main_v m ON m.stock_item_id = p.stock_item_id AND m.vkey = p.vkey
    GROUP BY 1
  ), fx AS (
    SELECT (SELECT usd_etb FROM market_fx_rates ORDER BY month DESC LIMIT 1)
         / NULLIF((SELECT usd_etb FROM market_fx_rates ORDER BY month DESC OFFSET 2 LIMIT 1), 0) - 1 AS fx_change
  ), base AS (
    SELECT h.*, si.item_name, COALESCE(si.supply_origin, sc.supply_origin) AS org,
           CASE WHEN h.recent > 0 AND h.prior > 0 THEN h.recent / h.prior - 1 END AS ch,
           (SELECT fx_change FROM fx) AS fxc
    FROM hist h JOIN stock_items si ON si.id = h.stock_item_id
    LEFT JOIN sub_categories sc ON sc.id = si.sub_category_id
  )
  SELECT stock_item_id, item_name, org,
    CASE
      WHEN span < 270 OR n < 6 OR ch IS NULL THEN 'not_enough'
      WHEN ch > 0.03 OR (org = 'imported' AND fxc > 0.02 AND ch > -0.01) THEN 'stock_up'
      WHEN ch < -0.03 THEN 'wait'
      ELSE 'as_needed'
    END,
    round((ch * 100)::numeric, 1), span, n,
    CASE
      WHEN span < 270 OR n < 6 THEN 'Needs 9 months and 6 prices · has ' || span || ' days, ' || n || ' prices'
      WHEN ch IS NULL THEN 'No prices in the last 60 days'
      WHEN org = 'imported' AND fxc > 0.02 THEN 'Imported · birr down ' || round((fxc * 100)::numeric, 1) || '% in 2 months'
      WHEN ch > 0.03 THEN 'Up ' || round((ch * 100)::numeric, 1) || '% on the 4 months before'
      WHEN ch < -0.03 THEN 'Down ' || round((-ch * 100)::numeric, 1) || '% on the 4 months before'
      ELSE 'Steady'
    END
  FROM base
$f$;
GRANT EXECUTE ON FUNCTION market_buy_signals() TO authenticated;

-- ── 6. Price change on each project since it started ────────────────────────
-- For every purchase of a stock item for a project: the item's usual price
-- when the project started (median of the 45 days from the later of the
-- project's start and the item's first price) against what was paid.
-- extra = spend × (1 − start price ÷ price paid).
CREATE OR REPLACE VIEW v_project_price_drift_items WITH (security_invoker = true) AS
WITH buys AS (
  SELECT pp.id, pp.stock_item_id, pp.vkey, pp.per_base::double precision AS pb, pp.sourced_at,
         sbi.unit_price_actual * sbi.quantity_actual AS spend,
         COALESCE(oi.used_for_project_id, o.project_id) AS project_id
  FROM v_market_price_points pp
  JOIN market_prices m ON m.id = pp.id
  JOIN sourcing_bundle_items sbi ON sbi.id = m.source_bundle_item_id
  JOIN order_items oi ON oi.id = sbi.order_item_id
  JOIN orders o ON o.id = oi.order_id
  WHERE pp.source = 'purchase' AND NOT pp.is_outlier AND pp.per_base > 0
    AND NOT EXISTS (SELECT 1 FROM v_market_price_jumps j WHERE j.price_id = pp.id)
), proj AS (
  SELECT p.id AS project_id,
         COALESCE(p.start_date, (SELECT min(o.created_at)::date FROM orders o WHERE o.project_id = p.id)) AS started
  FROM projects p
), first_pt AS (
  SELECT stock_item_id, vkey, min(sourced_at)::date AS first_at
  FROM v_market_price_points WHERE NOT is_outlier AND per_base > 0 GROUP BY 1, 2
), lines AS (
  SELECT b.*, GREATEST(pr.started, f.first_at) AS base_from
  FROM buys b JOIN proj pr ON pr.project_id = b.project_id
  JOIN first_pt f ON f.stock_item_id = b.stock_item_id AND f.vkey = b.vkey
  WHERE b.project_id IS NOT NULL
), base AS (
  SELECT l.project_id, l.stock_item_id, l.vkey, l.base_from,
         (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY pp.per_base::double precision)
            FROM v_market_price_points pp
           WHERE pp.stock_item_id = l.stock_item_id AND pp.vkey = l.vkey AND NOT pp.is_outlier AND pp.per_base > 0
             AND pp.sourced_at >= l.base_from AND pp.sourced_at < l.base_from + 45) AS base_pb
  FROM (SELECT DISTINCT project_id, stock_item_id, vkey, base_from FROM lines) l
)
SELECT l.project_id, l.stock_item_id, si.item_name, si.unit, l.vkey, b.base_from, b.base_pb,
       count(*)::int AS buys, sum(l.spend) AS spend,
       sum(l.spend * (1 - b.base_pb / l.pb)) AS extra,
       max(l.sourced_at) AS last_bought_at
FROM lines l
JOIN base b ON b.project_id = l.project_id AND b.stock_item_id = l.stock_item_id AND b.vkey = l.vkey AND b.base_from = l.base_from
JOIN stock_items si ON si.id = l.stock_item_id
WHERE b.base_pb > 0
GROUP BY l.project_id, l.stock_item_id, si.item_name, si.unit, l.vkey, b.base_from, b.base_pb;
GRANT SELECT ON v_project_price_drift_items TO authenticated;

CREATE OR REPLACE VIEW v_project_price_drift WITH (security_invoker = true) AS
SELECT d.project_id, p.project_name, p.start_date,
       (p.handed_over_at IS NULL AND p.costing_closed_at IS NULL) AS is_open,
       min(d.base_from) AS base_from,
       count(*)::int AS items, sum(d.buys)::int AS buys,
       sum(d.spend) AS spend, sum(d.extra) AS extra,
       round((100 * sum(d.extra) / NULLIF(sum(d.spend) - sum(d.extra), 0))::numeric, 1) AS extra_pct,
       max(d.last_bought_at) AS last_bought_at
FROM v_project_price_drift_items d JOIN projects p ON p.id = d.project_id
GROUP BY d.project_id, p.project_name, p.start_date, p.handed_over_at, p.costing_closed_at;
GRANT SELECT ON v_project_price_drift TO authenticated;

-- ── 7. Monthly run and reminders ────────────────────────────────────────────
INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order) VALUES
  ('market_survey.open', 'Purchasing', 'Price survey opened', 'Procurement: the month''s price survey is open, on the 1st', 'normal', 29),
  ('market_survey.waiting', 'Purchasing', 'Price survey items waiting', 'Procurement: survey items still short of 3 vendors, every Monday', 'normal', 30),
  ('market_report.ready', 'Purchasing', 'Monthly market report', 'The month''s market report is ready, on the 1st', 'normal', 31)
ON CONFLICT (kind) DO UPDATE SET grp = EXCLUDED.grp, label = EXCLUDED.label, description = EXCLUDED.description,
  default_priority = EXCLUDED.default_priority, sort_order = EXCLUDED.sort_order;

CREATE OR REPLACE FUNCTION market_monthly_run()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE
  v_today date := (now() AT TIME ZONE 'Africa/Addis_Ababa')::date;
  v_last date := (date_trunc('month', v_today) - interval '1 month')::date;
  v_n integer := 0;
BEGIN
  PERFORM market_survey_ensure(v_today);
  v_n := v_n + notify(notify_role_users(ARRAY['procurement_officer']), 'market_survey.open',
    to_char(v_today, 'FMMonth') || ' price survey is open',
    (SELECT count(*) FROM market_survey_basket) || ' items, 3 vendors each, by the 20th',
    '/procurement/market-survey', NULL, NULL, NULL, 'market_survey.open:' || v_today, '{}'::jsonb, true);
  v_n := v_n + notify(notify_role_users(ARRAY['admin','executive','procurement_officer','finance']), 'market_report.ready',
    to_char(v_last, 'FMMonth') || ' market report',
    'Prices, project exposure and vendor savings for last month',
    '/procurement/market-report?month=' || to_char(v_last, 'YYYY-MM'), NULL, NULL, NULL,
    'market_report.ready:' || v_last, '{}'::jsonb, true);
  RETURN v_n;
END $f$;

CREATE OR REPLACE FUNCTION market_survey_nudge_weekly()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE
  v_today date := (now() AT TIME ZONE 'Africa/Addis_Ababa')::date;
  v_proc uuid[] := notify_role_users(ARRAY['procurement_officer']);
  v_survey market_surveys;
  u uuid; v_cnt integer; v_n integer := 0;
BEGIN
  SELECT * INTO v_survey FROM market_surveys WHERE month = date_trunc('month', v_today)::date;
  IF v_survey.id IS NULL OR v_today > v_survey.closes_on THEN RETURN 0; END IF;
  FOR u, v_cnt IN
    SELECT t.uid, count(*)
    FROM v_market_survey_items i
    CROSS JOIN LATERAL unnest(CASE WHEN i.assigned_to_staff_id IS NOT NULL
                                   THEN ARRAY[notify_staff_user(i.assigned_to_staff_id)] ELSE v_proc END) AS t(uid)
    WHERE i.survey_id = v_survey.id AND i.vendors < 3 AND t.uid IS NOT NULL
    GROUP BY t.uid
  LOOP
    v_n := v_n + notify(ARRAY[u], 'market_survey.waiting',
      v_cnt || ' survey item' || CASE WHEN v_cnt = 1 THEN '' ELSE 's' END || ' still need prices',
      'The survey closes on ' || to_char(v_survey.closes_on, 'FMDD Mon'),
      '/procurement/market-survey', NULL, NULL, NULL, 'market_survey.waiting:' || v_today, '{}'::jsonb, true);
  END LOOP;
  RETURN v_n;
END $f$;

DO $$
BEGIN
  PERFORM cron.unschedule(jobid) FROM cron.job WHERE jobname IN ('kuncho-market-monthly', 'kuncho-market-survey-nudge');
  PERFORM cron.schedule('kuncho-market-monthly', '13 3 1 * *', 'SELECT public.market_monthly_run()');
  PERFORM cron.schedule('kuncho-market-survey-nudge', '27 6 * * 1', 'SELECT public.market_survey_nudge_weekly()');
END $$;

-- This month's survey, so the page has one to show straight away.
SELECT market_survey_ensure();
