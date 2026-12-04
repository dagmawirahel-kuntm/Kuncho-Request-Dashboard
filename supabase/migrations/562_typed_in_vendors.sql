-- 562: Typed-in vendor names become vendors.
--
-- A bill paid to "Someone else" keeps only a typed name (vendors_name, no
-- vendor_id): it shows on no vendor's statement, their account isn't known
-- to bank matching, and the same driver is typed three ways ("Enkuneh
-- Mekonnin", "Enkuneh mekonnen", "1000212501461 Enkuneh mekonnin"). On 4 Dec
-- 2026: 199 bills, 93 names, ETB 1.53M.
--
-- typed_vendor_names() groups them by name (account numbers typed in are
-- taken out and kept as the account; word order and case don't matter),
-- with what was paid and the vendor they most look like. Each group is
-- linked to a vendor (link_typed_vendor: every bill with that name gets the
-- vendor) — one found, or one added from it the usual way (the vendor
-- form's rules, including the second person checking bank details) — or
-- set aside as not a vendor (a penalty, a one-off).

SET search_path TO public;

-- The name a typed payee is grouped by: account numbers out, then as
-- vendor_name_key (lower case, words sorted, PLC and the like dropped).
CREATE OR REPLACE FUNCTION public.typed_vendor_key(p text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path TO public AS $f$
  SELECT NULLIF(vendor_name_key(regexp_replace(COALESCE(p, ''), '\d{6,}', ' ', 'g')), '')
$f$;

CREATE TABLE IF NOT EXISTS public.typed_vendor_dismissed (
  key text PRIMARY KEY,
  name text,
  reason text,
  dismissed_by uuid DEFAULT auth.uid(),
  dismissed_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE public.typed_vendor_dismissed IS
  'Typed-in payee names (562) set aside as not a vendor — a penalty, a one-off. Written by dismiss_typed_vendor only.';
ALTER TABLE public.typed_vendor_dismissed ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.typed_vendor_dismissed FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.can_manage_typed_vendors()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance', 'procurement_officer'), false)
$f$;

CREATE OR REPLACE FUNCTION public.typed_vendor_names()
RETURNS TABLE(key text, name text, spellings text[], account_number text, bills integer, total numeric,
              kinds text[], first_date date, last_date date, dismissed boolean, dismiss_reason text,
              match_id uuid, match_name text, match_reasons text[])
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH e AS (
    SELECT typed_vendor_key(x.vendors_name) AS key, regexp_replace(btrim(regexp_replace(x.vendors_name, '\d{6,}', ' ', 'g')), '\s+', ' ', 'g') AS spelt,
           substring(regexp_replace(x.vendors_name, '\s', '', 'g') FROM '\d{8,16}') AS acct,
           COALESCE(x.net_payable, x.amount_etb, 0) AS amt, x.expense_type::text AS kind, x.date
      FROM expenses x
     WHERE x.vendor_id IS NULL AND x.paid_to_staff_id IS NULL AND NOT COALESCE(x.is_archived, false)
       AND typed_vendor_key(x.vendors_name) IS NOT NULL
       AND (SELECT can_manage_typed_vendors())
  ), g AS (
    SELECT e.key,
           (array_agg(e.spelt ORDER BY e.date DESC))[1] AS latest,
           (SELECT array_agg(DISTINCT s) FROM unnest(array_agg(e.spelt)) s) AS spellings,
           (array_agg(e.acct ORDER BY e.date DESC) FILTER (WHERE e.acct IS NOT NULL))[1] AS acct,
           count(*)::int AS bills, sum(e.amt) AS total, array_agg(DISTINCT e.kind) AS kinds,
           min(e.date) AS first_date, max(e.date) AS last_date
      FROM e GROUP BY e.key
  )
  SELECT g.key, initcap(g.latest), g.spellings, g.acct, g.bills, round(g.total, 2), g.kinds, g.first_date, g.last_date,
         d.key IS NOT NULL, d.reason, m.id, m.vendor_name, m.reasons
    FROM g
    LEFT JOIN typed_vendor_dismissed d ON d.key = g.key
    LEFT JOIN LATERAL (SELECT f.id, f.vendor_name, f.reasons FROM find_vendor_matches(g.latest, NULL, g.acct) f LIMIT 1) m ON true
   ORDER BY d.key IS NOT NULL, g.bills DESC, g.total DESC;
$f$;
REVOKE ALL ON FUNCTION public.typed_vendor_names() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.typed_vendor_names() TO authenticated;

-- Every bill typed with that name gets the vendor. The typed name stays on
-- the bill as it was written.
CREATE OR REPLACE FUNCTION public.link_typed_vendor(p_key text, p_vendor_id uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_n int;
BEGIN
  IF NOT can_manage_typed_vendors() THEN
    RAISE EXCEPTION 'Only admin, executive, finance or procurement can link payees to vendors';
  END IF;
  IF p_key IS NULL OR btrim(p_key) = '' THEN RAISE EXCEPTION 'Which name?'; END IF;
  IF NOT EXISTS (SELECT 1 FROM vendors WHERE id = p_vendor_id) THEN RAISE EXCEPTION 'Vendor not found'; END IF;
  UPDATE expenses SET vendor_id = p_vendor_id
   WHERE vendor_id IS NULL AND paid_to_staff_id IS NULL AND NOT COALESCE(is_archived, false)
     AND typed_vendor_key(vendors_name) = p_key;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  DELETE FROM typed_vendor_dismissed WHERE key = p_key;
  RETURN v_n;
END $f$;
REVOKE ALL ON FUNCTION public.link_typed_vendor(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.link_typed_vendor(text, uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.dismiss_typed_vendor(p_key text, p_name text, p_reason text, p_undo boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
BEGIN
  IF NOT can_manage_typed_vendors() THEN
    RAISE EXCEPTION 'Only admin, executive, finance or procurement can set payees aside';
  END IF;
  IF p_undo THEN
    DELETE FROM typed_vendor_dismissed WHERE key = p_key;
  ELSE
    INSERT INTO typed_vendor_dismissed (key, name, reason) VALUES (p_key, p_name, NULLIF(btrim(p_reason), ''))
    ON CONFLICT (key) DO UPDATE SET reason = EXCLUDED.reason, name = EXCLUDED.name, dismissed_by = auth.uid(), dismissed_at = now();
  END IF;
END $f$;
REVOKE ALL ON FUNCTION public.dismiss_typed_vendor(text, text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.dismiss_typed_vendor(text, text, text, boolean) TO authenticated;
