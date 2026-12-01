-- 553: Finance → Item Ledgers showed nothing.
--
-- Its three lists (521) and the second opinion (527) ran as the signed-in
-- user, so every GRN, order and bundle row — and every call of
-- grn_line_postings / ledger_category_usable inside them, once per receipt —
-- went through row-level security. As postgres they take 0.02–2.4 s; as a
-- signed-in admin 16 s, 28 s and 37 s, past the API's 8 s statement timeout.
-- The requests failed and the page showed empty lists.
--
-- The rows now come from SECURITY DEFINER functions that check the role once
-- (the roles that may set an item's ledger, as set_item_ledger) and return
-- nothing to anyone else. The views keep their names and columns, so the
-- page and the fixed-asset form read them as before.

SET search_path TO public;

-- 1. The original views become the private sources.
ALTER VIEW public.v_grn_lines_needing_ledger RENAME TO v_grn_lines_needing_ledger_rows;
ALTER VIEW public.v_item_ledger_review       RENAME TO v_item_ledger_review_rows;
ALTER VIEW public.v_equipment_to_register    RENAME TO v_equipment_to_register_rows;
REVOKE ALL ON public.v_grn_lines_needing_ledger_rows, public.v_item_ledger_review_rows,
              public.v_equipment_to_register_rows FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_review_item_ledgers()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT EXISTS (SELECT 1 FROM user_profiles u WHERE u.id = auth.uid()
                  AND u.role::text IN ('admin', 'executive', 'finance', 'stock_manager', 'procurement_officer'));
$f$;

-- 2. Read them as the owner, after one role check.
CREATE OR REPLACE FUNCTION public.grn_lines_needing_ledger_rows()
RETURNS SETOF public.v_grn_lines_needing_ledger_rows
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT * FROM v_grn_lines_needing_ledger_rows WHERE can_review_item_ledgers();
$f$;

CREATE OR REPLACE FUNCTION public.item_ledger_review_rows()
RETURNS SETOF public.v_item_ledger_review_rows
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT * FROM v_item_ledger_review_rows WHERE can_review_item_ledgers();
$f$;

CREATE OR REPLACE FUNCTION public.equipment_to_register_rows()
RETURNS SETOF public.v_equipment_to_register_rows
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT * FROM v_equipment_to_register_rows WHERE can_review_item_ledgers();
$f$;

-- 3. The public views, same names and columns as before.
CREATE VIEW public.v_grn_lines_needing_ledger WITH (security_invoker = on) AS
  SELECT * FROM grn_lines_needing_ledger_rows();
CREATE VIEW public.v_item_ledger_review WITH (security_invoker = on) AS
  SELECT * FROM item_ledger_review_rows();
CREATE VIEW public.v_equipment_to_register WITH (security_invoker = on) AS
  SELECT * FROM equipment_to_register_rows();
GRANT SELECT ON public.v_grn_lines_needing_ledger, public.v_item_ledger_review,
                public.v_equipment_to_register TO authenticated;

-- 4. The second opinion (527): same treatment, same signature.
ALTER FUNCTION public.item_ledger_second_opinion() RENAME TO item_ledger_second_opinion_rows;
REVOKE ALL ON FUNCTION public.item_ledger_second_opinion_rows() FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.item_ledger_second_opinion()
RETURNS TABLE (stock_item_id uuid, category_id uuid, category_name text, group_name text,
               source text, reason text, confidence numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT * FROM item_ledger_second_opinion_rows() WHERE can_review_item_ledgers();
$f$;

REVOKE ALL ON FUNCTION public.can_review_item_ledgers(), public.grn_lines_needing_ledger_rows(),
  public.item_ledger_review_rows(), public.equipment_to_register_rows(),
  public.item_ledger_second_opinion() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_review_item_ledgers(), public.grn_lines_needing_ledger_rows(),
  public.item_ledger_review_rows(), public.equipment_to_register_rows(),
  public.item_ledger_second_opinion() TO authenticated;
