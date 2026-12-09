-- 582: An account number with no bank picked gets its bank suggested from
-- the accounts already saved: 13 digits starting 1000 are CBE, 15–16 digits
-- starting 1611 or 3361 are Zemen, and so on — learned, not hard-coded, so
-- a new bank's pattern is picked up once a few of its accounts are saved.
--
-- * bank_guess(number): the bank most saved accounts like it are with, when
--   at least 3 are and 85% or more agree; NULL otherwise.
-- * bank_accounts_missing_bank(): staff and vendor accounts with no bank,
--   each with its suggestion.
-- * bank_fill_missing(src, id, bank): fills the bank of one of them, only
--   while it is still empty. The usual controls still apply: a vendor goes
--   back to verification, and a staff account filled by HR waits for finance
--   to confirm it (577).
--
-- Why it matters: payroll pays a month's bank half only into accounts at
-- the bank chosen for it (580), so a CBE account with no bank picked was
-- left blank on the CBE transfer list.

CREATE OR REPLACE FUNCTION public.bank_number_digits(p text)
RETURNS text LANGUAGE sql IMMUTABLE AS $f$
  SELECT CASE WHEN length(d) BETWEEN 8 AND 16 THEN d END
    FROM (SELECT regexp_replace(COALESCE(p, ''), '\D', '', 'g') AS d) x;
$f$;

CREATE OR REPLACE FUNCTION public.bank_guess(p_number text)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  WITH n AS (SELECT bank_number_digits(p_number) AS d),
  known AS (
    SELECT bank_id, bank_number_digits(account_number) AS d FROM staff_bank_accounts WHERE bank_id IS NOT NULL
    UNION ALL
    SELECT bank_id, bank_number_digits(bank_account) FROM vendors WHERE bank_id IS NOT NULL
  ),
  -- Narrowest first: same length and first 4 digits, then 3, then 2; last,
  -- the first 3 digits at any length (Awash: 14 or 15 digits, all 013…).
  tiers AS (
    SELECT t.tier, t.lead, t.same_len, k.bank_id, count(*) AS c
      FROM (VALUES (1, 4, true), (2, 3, true), (3, 2, true), (4, 3, false)) t(tier, lead, same_len)
      CROSS JOIN n JOIN known k ON k.d IS NOT NULL AND n.d IS NOT NULL
       AND left(k.d, t.lead) = left(n.d, t.lead) AND (NOT t.same_len OR length(k.d) = length(n.d))
     GROUP BY t.tier, t.lead, t.same_len, k.bank_id
  ),
  ranked AS (
    SELECT t.*, sum(c) OVER (PARTITION BY tier) AS total, row_number() OVER (PARTITION BY tier ORDER BY c DESC) AS rn FROM tiers t
  )
  SELECT jsonb_build_object(
           'bank_id', r.bank_id, 'bank_name', a.account_name, 'examples', r.c, 'share', round(r.c::numeric / r.total, 2),
           'basis', r.c || CASE WHEN r.c = r.total THEN '' ELSE ' of ' || r.total END || ' saved accounts '
                    || CASE WHEN r.same_len THEN 'with ' || length(n.d) || ' digits ' ELSE '' END
                    || 'starting ' || left(n.d, r.lead) || ' are ' || a.account_name)
    FROM ranked r JOIN accounts a ON a.id = r.bank_id, n
   WHERE r.rn = 1 AND r.c >= 3 AND r.c::numeric / r.total >= 0.85 AND auth.uid() IS NOT NULL
   ORDER BY r.tier
   LIMIT 1;
$f$;

CREATE OR REPLACE FUNCTION public.bank_accounts_missing_bank()
RETURNS TABLE(src text, id uuid, owner_id uuid, owner text, number text, bank_id uuid, bank_name text, basis text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO public AS $f$
  SELECT 'staff', b.id, b.staff_id, btrim(s.employee_name), b.account_number,
         (g->>'bank_id')::uuid, g->>'bank_name', g->>'basis'
    FROM staff_bank_accounts b
    JOIN staff s ON s.id = b.staff_id
    CROSS JOIN LATERAL (SELECT bank_guess(b.account_number) AS g) x
   WHERE b.is_active AND b.bank_id IS NULL AND btrim(COALESCE(b.account_number, '')) <> ''
     AND get_user_role()::text IN ('admin', 'finance', 'hr_officer', 'executive')
  UNION ALL
  SELECT 'vendor', v.id, v.id, v.vendor_name, v.bank_account,
         (g->>'bank_id')::uuid, g->>'bank_name', g->>'basis'
    FROM vendors v
    CROSS JOIN LATERAL (SELECT bank_guess(v.bank_account) AS g) x
   WHERE v.active AND v.bank_id IS NULL AND btrim(COALESCE(v.bank_account, '')) <> ''
     AND get_user_role()::text IN ('admin', 'finance', 'procurement_officer', 'executive')
   ORDER BY 1, 4;
$f$;

CREATE OR REPLACE FUNCTION public.bank_fill_missing(p_src text, p_id uuid, p_bank uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path TO public AS $f$
DECLARE v_role text := COALESCE(get_user_role()::text, '');
BEGIN
  IF NOT EXISTS (SELECT 1 FROM accounts WHERE id = p_bank) THEN RAISE EXCEPTION 'Pick a bank'; END IF;
  IF p_src = 'staff' THEN
    IF v_role NOT IN ('admin', 'finance', 'hr_officer') THEN RAISE EXCEPTION 'Only HR, finance or admin can change staff bank accounts'; END IF;
    UPDATE staff_bank_accounts SET bank_id = p_bank WHERE id = p_id AND bank_id IS NULL;
  ELSIF p_src = 'vendor' THEN
    IF v_role NOT IN ('admin', 'finance', 'procurement_officer') THEN RAISE EXCEPTION 'Only procurement, finance or admin can change vendor bank details'; END IF;
    UPDATE vendors SET bank_id = p_bank WHERE id = p_id AND bank_id IS NULL;
  ELSE
    RAISE EXCEPTION 'Unknown account kind %', p_src;
  END IF;
  RETURN FOUND;
END $f$;

GRANT EXECUTE ON FUNCTION public.bank_guess(text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_accounts_missing_bank() TO authenticated;
GRANT EXECUTE ON FUNCTION public.bank_fill_missing(text, uuid, uuid) TO authenticated;
