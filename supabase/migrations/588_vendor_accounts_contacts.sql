-- Vendor master, part 2 (588): a vendor can hold several bank accounts and
-- several contact people.
--
-- vendors.bank_account / bank_id stay as they are and always hold the
-- primary account, so every payment screen, sheet and tax function that reads
-- them keeps working. vendor_bank_accounts is the full list; the two are kept
-- in step both ways (editing the vendor form updates the primary account,
-- making another account primary updates the vendor).
--
-- Checking: the primary account goes through the vendor's own maker-checker
-- (enforce_vendor_maker_checker / verify_vendor_record), as before. Every other
-- account is checked on its own by verify_vendor_bank_account(), with the same
-- rule: whoever entered it can't check it, and the checker is from the other
-- department (finance ↔ procurement; admin counts as either).
--
-- Five vendors had several accounts typed into the one box ("CBE …\nCOOP …");
-- they are split into separate accounts here, the first (or the one marked
-- "<=") kept as primary. Accounts a vendor was paid into that aren't on file
-- are added as extra accounts waiting to be checked.

-- ── Bank accounts ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS vendor_bank_accounts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id           uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  bank_id             uuid REFERENCES accounts(id),
  account_number      text NOT NULL,
  account_holder      text,
  label               text,
  is_primary          boolean NOT NULL DEFAULT false,
  is_active           boolean NOT NULL DEFAULT true,
  notes               text,
  verification_status text NOT NULL DEFAULT 'pending_verification'
                      CHECK (verification_status IN ('pending_verification', 'verified')),
  entered_by          uuid DEFAULT auth.uid(),
  entered_at          timestamptz DEFAULT now(),
  verified_by         uuid,
  verified_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (vendor_id, account_number)
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_bank_accounts_one_primary
  ON vendor_bank_accounts (vendor_id) WHERE is_primary AND is_active;
CREATE INDEX IF NOT EXISTS vendor_bank_accounts_number_idx ON vendor_bank_accounts (account_number);

ALTER TABLE vendor_bank_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vendor_bank_accounts_read ON vendor_bank_accounts;
CREATE POLICY vendor_bank_accounts_read ON vendor_bank_accounts FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS vendor_bank_accounts_write ON vendor_bank_accounts;
CREATE POLICY vendor_bank_accounts_write ON vendor_bank_accounts FOR ALL TO authenticated
  USING (COALESCE(get_user_role()::text, '') IN ('admin', 'executive', 'finance', 'procurement_officer'))
  WITH CHECK (COALESCE(get_user_role()::text, '') IN ('admin', 'executive', 'finance', 'procurement_officer'));
GRANT SELECT, INSERT, UPDATE, DELETE ON vendor_bank_accounts TO authenticated;

-- ── Contacts ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS vendor_contacts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vendor_id  uuid NOT NULL REFERENCES vendors(id) ON DELETE CASCADE,
  name       text NOT NULL,
  role       text,
  phone      text,
  email      text,
  is_primary boolean NOT NULL DEFAULT false,
  notes      text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS vendor_contacts_one_primary ON vendor_contacts (vendor_id) WHERE is_primary;
CREATE INDEX IF NOT EXISTS vendor_contacts_vendor_idx ON vendor_contacts (vendor_id);

ALTER TABLE vendor_contacts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vendor_contacts_read ON vendor_contacts;
CREATE POLICY vendor_contacts_read ON vendor_contacts FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS vendor_contacts_write ON vendor_contacts;
CREATE POLICY vendor_contacts_write ON vendor_contacts FOR ALL TO authenticated
  USING (COALESCE(get_user_role()::text, '') IN ('admin', 'executive', 'finance', 'procurement_officer'))
  WITH CHECK (COALESCE(get_user_role()::text, '') IN ('admin', 'executive', 'finance', 'procurement_officer'));
GRANT SELECT, INSERT, UPDATE, DELETE ON vendor_contacts TO authenticated;

-- ── Tidy + maker-checker on each account ──────────────────────────────────
CREATE OR REPLACE FUNCTION tg_vendor_bank_account_before()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
BEGIN
  NEW.account_number := regexp_replace(COALESCE(NEW.account_number, ''), '\s', '', 'g');
  IF NEW.account_number = '' THEN RAISE EXCEPTION 'Give the account number'; END IF;
  NEW.label := NULLIF(btrim(COALESCE(NEW.label, '')), '');
  NEW.account_holder := NULLIF(btrim(COALESCE(NEW.account_holder, '')), '');
  NEW.updated_at := now();
  IF COALESCE(current_setting('kuncho.vba_sync', true), '') = 'on' THEN
    RETURN NEW;  -- copied from the vendor record, which carries its own check
  END IF;
  IF TG_OP = 'INSERT'
     OR NEW.account_number IS DISTINCT FROM OLD.account_number
     OR NEW.bank_id IS DISTINCT FROM OLD.bank_id THEN
    NEW.verification_status := 'pending_verification';
    NEW.entered_by := auth.uid();
    NEW.entered_at := now();
    NEW.verified_by := NULL;
    NEW.verified_at := NULL;
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS vendor_bank_account_before ON vendor_bank_accounts;
CREATE TRIGGER vendor_bank_account_before BEFORE INSERT OR UPDATE ON vendor_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION tg_vendor_bank_account_before();

-- ── Keep vendors.bank_account = the primary account ───────────────────────
-- Account list → vendor record.
CREATE OR REPLACE FUNCTION tg_vendor_bank_account_after()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_vendor uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.vendor_id ELSE NEW.vendor_id END;
  v_prim   vendor_bank_accounts;
  v_cur    vendors;
BEGIN
  PERFORM bank_party_directory_refresh('vendor', v_vendor);
  IF TG_OP = 'UPDATE' AND OLD.vendor_id IS DISTINCT FROM NEW.vendor_id THEN
    PERFORM bank_party_directory_refresh('vendor', OLD.vendor_id);
  END IF;
  IF COALESCE(current_setting('kuncho.vba_sync', true), '') = 'on' THEN RETURN NULL; END IF;

  SELECT * INTO v_prim FROM vendor_bank_accounts
   WHERE vendor_id = v_vendor AND is_active AND is_primary LIMIT 1;
  IF NOT FOUND THEN
    -- The primary was removed or switched off: the next active account takes
    -- over, checked ones first.
    SELECT * INTO v_prim FROM vendor_bank_accounts
     WHERE vendor_id = v_vendor AND is_active
     ORDER BY (verification_status = 'verified') DESC, created_at LIMIT 1;
    IF FOUND THEN
      PERFORM set_config('kuncho.vba_sync', 'on', true);
      UPDATE vendor_bank_accounts SET is_primary = true WHERE id = v_prim.id;
      PERFORM set_config('kuncho.vba_sync', '', true);
    END IF;
  END IF;

  SELECT * INTO v_cur FROM vendors WHERE id = v_vendor;
  IF NOT FOUND THEN RETURN NULL; END IF;  -- vendor being deleted
  IF v_prim.id IS NULL THEN
    IF v_cur.bank_account IS NOT NULL THEN
      PERFORM set_config('kuncho.vba_sync', 'on', true);
      UPDATE vendors SET bank_account = NULL, bank_id = NULL WHERE id = v_vendor;
      PERFORM set_config('kuncho.vba_sync', '', true);
    END IF;
  ELSIF v_cur.bank_account IS DISTINCT FROM v_prim.account_number OR v_cur.bank_id IS DISTINCT FROM v_prim.bank_id THEN
    PERFORM set_config('kuncho.vba_sync', 'on', true);
    UPDATE vendors SET bank_account = v_prim.account_number, bank_id = v_prim.bank_id WHERE id = v_vendor;
    -- A checked account made primary on a checked vendor needs no new check.
    IF v_prim.verification_status = 'verified' THEN
      UPDATE vendors SET verification_status = 'verified', verified_by = v_prim.verified_by,
             verified_at = v_prim.verified_at, entered_by = COALESCE(v_prim.entered_by, entered_by)
       WHERE id = v_vendor AND v_cur.verification_status = 'verified';
    END IF;
    PERFORM set_config('kuncho.vba_sync', '', true);
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS vendor_bank_account_after ON vendor_bank_accounts;
CREATE TRIGGER vendor_bank_account_after AFTER INSERT OR UPDATE OR DELETE ON vendor_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION tg_vendor_bank_account_after();

-- Vendor record → account list (the vendor form edits the primary account).
CREATE OR REPLACE FUNCTION tg_vendor_primary_account_sync()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_num text := regexp_replace(COALESCE(NEW.bank_account, ''), '\s', '', 'g');
BEGIN
  IF COALESCE(current_setting('kuncho.vba_sync', true), '') = 'on' THEN RETURN NULL; END IF;
  PERFORM set_config('kuncho.vba_sync', 'on', true);
  IF v_num = '' THEN
    UPDATE vendor_bank_accounts SET is_primary = false WHERE vendor_id = NEW.id AND is_primary;
  ELSE
    -- A number replaced in the vendor form is switched off, not left to pick
    -- (it stays listed and can be switched back on).
    UPDATE vendor_bank_accounts SET is_primary = false,
           is_active = CASE WHEN TG_OP = 'UPDATE' AND OLD.bank_account IS DISTINCT FROM NEW.bank_account THEN false ELSE is_active END
     WHERE vendor_id = NEW.id AND is_primary AND account_number <> v_num;
    INSERT INTO vendor_bank_accounts (vendor_id, bank_id, account_number, is_primary, is_active,
                                      verification_status, entered_by, entered_at, verified_by, verified_at)
    VALUES (NEW.id, NEW.bank_id, v_num, true, true,
            COALESCE(NEW.verification_status, 'pending_verification'), NEW.entered_by, NEW.entered_at, NEW.verified_by, NEW.verified_at)
    ON CONFLICT (vendor_id, account_number) DO UPDATE SET
      bank_id = EXCLUDED.bank_id, is_primary = true, is_active = true,
      verification_status = EXCLUDED.verification_status, entered_by = EXCLUDED.entered_by,
      entered_at = EXCLUDED.entered_at, verified_by = EXCLUDED.verified_by, verified_at = EXCLUDED.verified_at;
  END IF;
  PERFORM set_config('kuncho.vba_sync', '', true);
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS vendor_primary_account_sync ON vendors;
CREATE TRIGGER vendor_primary_account_sync
  AFTER INSERT OR UPDATE OF bank_account, bank_id, verification_status ON vendors
  FOR EACH ROW EXECUTE FUNCTION tg_vendor_primary_account_sync();

-- Contact list → vendors.contact_person (the primary contact's name).
CREATE OR REPLACE FUNCTION tg_vendor_contact_after()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_vendor uuid := CASE WHEN TG_OP = 'DELETE' THEN OLD.vendor_id ELSE NEW.vendor_id END;
  v_name   text;
BEGIN
  SELECT name INTO v_name FROM vendor_contacts WHERE vendor_id = v_vendor ORDER BY is_primary DESC, created_at LIMIT 1;
  UPDATE vendors SET contact_person = v_name WHERE id = v_vendor AND contact_person IS DISTINCT FROM v_name;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS vendor_contact_after ON vendor_contacts;
CREATE TRIGGER vendor_contact_after AFTER INSERT OR UPDATE OR DELETE ON vendor_contacts
  FOR EACH ROW EXECUTE FUNCTION tg_vendor_contact_after();

-- ── Checking an extra account ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION verify_vendor_bank_account(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  a vendor_bank_accounts;
  v_maker text;
  v_checker text;
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Not authenticated'; END IF;
  SELECT * INTO a FROM vendor_bank_accounts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found'; END IF;
  IF a.verification_status = 'verified' THEN RETURN; END IF;
  IF a.is_primary AND a.is_active THEN
    RAISE EXCEPTION 'This is the primary account: check it from the vendor (Vendor review → Verify bank details)';
  END IF;
  SELECT role::text INTO v_checker FROM user_profiles WHERE id = auth.uid();
  IF a.entered_by IS NULL THEN
    -- Found on past payments, entered by no one: any finance or procurement
    -- person (or admin) can confirm it.
    IF COALESCE(v_checker, '') NOT IN ('finance', 'procurement_officer', 'admin') THEN
      RAISE EXCEPTION 'Only finance, procurement or admin can check bank accounts';
    END IF;
  ELSE
    IF auth.uid() = a.entered_by THEN
      RAISE EXCEPTION 'The same person cannot both enter and check an account';
    END IF;
    SELECT role::text INTO v_maker FROM user_profiles WHERE id = a.entered_by;
    IF NOT (
      (v_maker IN ('finance', 'admin') AND v_checker IN ('procurement_officer', 'admin'))
      OR (v_maker IN ('procurement_officer', 'admin') AND v_checker IN ('finance', 'admin'))
    ) THEN
      RAISE EXCEPTION 'The checker must be from the other department than whoever entered the account (one finance, one procurement)';
    END IF;
  END IF;
  UPDATE vendor_bank_accounts SET verification_status = 'verified', verified_by = auth.uid(), verified_at = now()
   WHERE id = p_id;
END $$;
REVOKE ALL ON FUNCTION verify_vendor_bank_account(uuid) FROM public;
GRANT EXECUTE ON FUNCTION verify_vendor_bank_account(uuid) TO authenticated;

-- Make an account the primary one in one step (the vendor record follows).
CREATE OR REPLACE FUNCTION set_vendor_primary_account(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  a vendor_bank_accounts;
BEGIN
  IF COALESCE(get_user_role()::text, '') NOT IN ('admin', 'executive', 'finance', 'procurement_officer') THEN
    RAISE EXCEPTION 'Only finance, procurement or admin can change vendor bank accounts';
  END IF;
  SELECT * INTO a FROM vendor_bank_accounts WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account not found'; END IF;
  IF a.is_primary AND a.is_active THEN RETURN; END IF;
  PERFORM set_config('kuncho.vba_sync', 'on', true);
  UPDATE vendor_bank_accounts SET is_primary = false WHERE vendor_id = a.vendor_id AND is_primary;
  UPDATE vendor_bank_accounts SET is_primary = true, is_active = true WHERE id = p_id;
  PERFORM set_config('kuncho.vba_sync', '', true);
  -- Touch it with syncing back on so the vendor record takes the new number.
  UPDATE vendor_bank_accounts SET updated_at = now() WHERE id = p_id;
END $$;
REVOKE ALL ON FUNCTION set_vendor_primary_account(uuid) FROM public;
GRANT EXECUTE ON FUNCTION set_vendor_primary_account(uuid) TO authenticated;

-- Extra accounts waiting to be checked (the primary shows in the vendor queue).
CREATE OR REPLACE VIEW v_vendor_account_checks WITH (security_invoker = true) AS
SELECT a.id, a.vendor_id, v.vendor_name, a.account_number, a.bank_id, b.account_name AS bank_name, a.label,
       a.account_holder, a.entered_by, up.full_name AS entered_by_name, up.role::text AS entered_by_role, a.entered_at,
       (SELECT count(*) FROM expenses e WHERE e.vendor_id = a.vendor_id
          AND regexp_replace(COALESCE(e.vendors_bank_account, ''), '\D', '', 'g') = regexp_replace(a.account_number, '\D', '', 'g')) AS times_paid
  FROM vendor_bank_accounts a
  JOIN vendors v ON v.id = a.vendor_id
  LEFT JOIN accounts b ON b.id = a.bank_id
  LEFT JOIN user_profiles up ON up.id = a.entered_by
 WHERE a.verification_status = 'pending_verification' AND a.is_active AND NOT a.is_primary;
GRANT SELECT ON v_vendor_account_checks TO authenticated;

-- ── Bank-line matching knows every account ────────────────────────────────
CREATE OR REPLACE FUNCTION bank_party_directory_refresh(p_kind text, p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  IF p_id IS NULL THEN RETURN; END IF;
  DELETE FROM bank_party_directory WHERE kind = p_kind AND id = p_id;
  IF p_kind = 'vendor' THEN
    INSERT INTO bank_party_directory (kind, id, name, norm, account_number)
    SELECT 'vendor', v.id, btrim(v.vendor_name), bank_party_norm(v.vendor_name), NULL FROM vendors v WHERE v.id = p_id
    UNION ALL
    SELECT DISTINCT 'vendor', v.id, btrim(v.vendor_name), bank_party_norm(v.vendor_name), n
      FROM vendors v CROSS JOIN LATERAL unnest(bank_account_numbers(v.bank_account)
             || ARRAY(SELECT unnest(bank_account_numbers(x.account_number)) FROM vendor_bank_accounts x
                       WHERE x.vendor_id = v.id AND x.is_active)) n
     WHERE v.id = p_id;
  ELSIF p_kind = 'staff' THEN
    INSERT INTO bank_party_directory (kind, id, name, norm, account_number)
    SELECT 'staff', s.id, btrim(s.employee_name), bank_party_norm(s.employee_name), NULL FROM staff s WHERE s.id = p_id
    UNION ALL
    SELECT DISTINCT 'staff', s.id, btrim(s.employee_name), bank_party_norm(s.employee_name), n
      FROM staff s CROSS JOIN LATERAL unnest(bank_account_numbers(s.bank_account)
             || ARRAY(SELECT unnest(bank_account_numbers(x.account_number)) FROM staff_bank_accounts x WHERE x.staff_id = s.id)) n
     WHERE s.id = p_id;
  ELSIF p_kind = 'client' THEN
    INSERT INTO bank_party_directory (kind, id, name, norm, account_number)
    SELECT 'client', k.id, btrim(k.client_name), bank_party_norm(k.client_name), NULL FROM clients k WHERE k.id = p_id;
  END IF;
END $function$;

-- ── Merging two vendors keeps both sets of accounts and contacts ──────────
DO $do$
DECLARE
  d text := pg_get_functiondef('public.merge_vendors'::regproc);
  anchor text := $a$    v_moved := '{}';$a$;
  addition text := $a$    v_moved := '{}';
    -- 588: the duplicate's accounts and contacts move to the vendor kept
    -- (an account the kept vendor already has is dropped as the same one).
    DELETE FROM vendor_bank_accounts d WHERE d.vendor_id = v_id
       AND EXISTS (SELECT 1 FROM vendor_bank_accounts k WHERE k.vendor_id = p_keep AND k.account_number = d.account_number);
    PERFORM set_config('kuncho.vba_sync', 'on', true);
    UPDATE vendor_bank_accounts SET vendor_id = p_keep, is_primary = false WHERE vendor_id = v_id;
    PERFORM set_config('kuncho.vba_sync', '', true);
    UPDATE vendor_contacts SET vendor_id = p_keep, is_primary = false WHERE vendor_id = v_id;$a$;
  old_note text := $a$THEN ' (its bank account ' || v_dup.bank_account || ' was not kept)' ELSE '' END$a$;
  new_note text := $a$THEN ' (its bank account ' || v_dup.bank_account || ' was kept as an extra account)' ELSE '' END$a$;
BEGIN
  IF position('588: the duplicate' IN d) > 0 THEN RETURN; END IF;
  IF position(anchor IN d) = 0 OR position(old_note IN d) = 0 THEN
    RAISE EXCEPTION 'merge_vendors has changed; patch it by hand';
  END IF;
  d := replace(d, anchor, addition);
  d := replace(d, old_note, new_note);
  EXECUTE d;
END $do$;

-- ── Fill the lists from what's on file ────────────────────────────────────
-- 1. Every vendor's account becomes its primary account, with the vendor's
--    check status. The five vendors with several numbers in the box are split.
CREATE OR REPLACE FUNCTION _vba_bank_from_label(p text, p_num text)
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT id FROM accounts WHERE account_name = CASE
    WHEN p ~* '\mCBE\M|commercial' THEN 'Commercial Bank of Ethiopia'
    WHEN p ~* 'coop|oromia coop' THEN 'COOP'
    WHEN p ~* '\maddis\M' THEN 'Addis Bank S.C.'
    WHEN p ~* '\mnib\M' THEN 'Nib International Bank'
    WHEN p ~* 'zemen' THEN 'ZMNBNK'
    WHEN p ~* 'abyssinia|\mboa\M' THEN 'BOA'
    WHEN p ~* 'dashen' THEN 'Dashen Bank'
    WHEN p ~* 'siinqee|sinqee' THEN 'Siinqee Bank'
    WHEN p ~* 'awash' THEN 'AWBNK'
    WHEN p ~* 'hib(er|re)t' THEN 'Hibret Bank'
    WHEN p ~* 'anbesa' THEN 'Anbesa Bank'
    WHEN p ~* 'berhan' THEN 'Berhan International Bank'
    WHEN p ~* 'abay' THEN 'Abay Bank'
    WHEN p ~* 'wegagen' THEN 'Wegagen Bank'
    WHEN p ~* 'enat' THEN 'Enat Bank'
    WHEN p_num ~ '^1000\d{9}$' THEN 'Commercial Bank of Ethiopia'
  END LIMIT 1
$$;

-- The split vendors keep the same (already checked) numbers: no re-check,
-- and nobody edited them, so updated_at stays.
ALTER TABLE vendors DISABLE TRIGGER trg_enforce_vendor_maker_checker;
ALTER TABLE vendors DISABLE TRIGGER set_updated_at;

DO $seed$
DECLARE
  v record;
  ln record;
  n_lines int;
  prim text;
BEGIN
  PERFORM set_config('kuncho.vba_sync', 'on', true);
  FOR v IN SELECT * FROM vendors WHERE NULLIF(btrim(COALESCE(bank_account, '')), '') IS NOT NULL LOOP
    SELECT count(*) INTO n_lines FROM regexp_matches(v.bank_account, '\d{8,}', 'g');
    IF n_lines <= 1 THEN
      INSERT INTO vendor_bank_accounts (vendor_id, bank_id, account_number, is_primary, verification_status,
                                        entered_by, entered_at, verified_by, verified_at, created_at)
      VALUES (v.id, v.bank_id, regexp_replace(v.bank_account, '\s', '', 'g'), true, v.verification_status,
              v.entered_by, v.entered_at, v.verified_by, v.verified_at, COALESCE(v.entered_at, v.created_at))
      ON CONFLICT (vendor_id, account_number) DO NOTHING;
    ELSE
      prim := NULL;
      FOR ln IN
        SELECT l, (regexp_match(l, '(\d{8,})'))[1] AS num, ord
          FROM regexp_split_to_table(v.bank_account, '\s*(\n|\|)\s*') WITH ORDINALITY AS t(l, ord)
         WHERE l ~ '\d{8,}'
         ORDER BY (l ~ '<=') DESC, ord
      LOOP
        INSERT INTO vendor_bank_accounts (vendor_id, bank_id, account_number, label, is_primary, verification_status,
                                          entered_by, entered_at, verified_by, verified_at, created_at)
        VALUES (v.id, _vba_bank_from_label(ln.l, ln.num), ln.num,
                NULLIF(btrim(regexp_replace(regexp_replace(ln.l, '\d{8,}|<=|[-–:]', '', 'g'), '\s+', ' ', 'g'), ' ()'), ''),
                prim IS NULL, v.verification_status, v.entered_by, v.entered_at, v.verified_by, v.verified_at,
                COALESCE(v.entered_at, v.created_at))
        ON CONFLICT (vendor_id, account_number) DO NOTHING;
        prim := COALESCE(prim, ln.num);
      END LOOP;
      -- The vendor record keeps just the primary number. Same numbers as
      -- were checked, so the check status stays.
      UPDATE vendors SET bank_account = prim,
             bank_id = COALESCE(bank_id, (SELECT bank_id FROM vendor_bank_accounts WHERE vendor_id = v.id AND account_number = prim)),
             notes = concat_ws(E'\n', notes, 'Bank accounts were typed together (' || replace(v.bank_account, E'\n', '; ')
                               || '); split into separate accounts on ' || CURRENT_DATE || '.')
       WHERE id = v.id;
    END IF;
  END LOOP;

  -- 2. Accounts we paid a vendor into that aren't on file: extra accounts,
  --    waiting to be checked.
  INSERT INTO vendor_bank_accounts (vendor_id, account_number, bank_id, label, is_primary, verification_status, entered_by, entered_at)
  SELECT x.vendor_id, x.acct, _vba_bank_from_label('', x.acct),
         'Used on ' || x.n || ' past payment' || CASE WHEN x.n > 1 THEN 's' ELSE '' END, false, 'pending_verification', NULL, x.first_at
    FROM (SELECT e.vendor_id, (regexp_match(e.vendors_bank_account, '(\d{8,})'))[1] AS acct, count(*) AS n, min(e.created_at) AS first_at
            FROM expenses e WHERE e.vendor_id IS NOT NULL AND e.vendors_bank_account ~ '\d{8,}'
           GROUP BY 1, 2) x
   WHERE NOT EXISTS (SELECT 1 FROM vendor_bank_accounts a WHERE a.vendor_id = x.vendor_id
                       AND regexp_replace(a.account_number, '\D', '', 'g') = x.acct)
  ON CONFLICT (vendor_id, account_number) DO NOTHING;

  -- 3. The contact person on file becomes the first contact.
  INSERT INTO vendor_contacts (vendor_id, name, phone, email, is_primary, created_by, created_at)
  SELECT vv.id, btrim(vv.contact_person), vv.phone_contact, vv.email, true, NULL, vv.created_at
    FROM vendors vv
   WHERE NULLIF(btrim(COALESCE(vv.contact_person, '')), '') IS NOT NULL
     AND NOT EXISTS (SELECT 1 FROM vendor_contacts c WHERE c.vendor_id = vv.id);

  PERFORM set_config('kuncho.vba_sync', '', true);
END $seed$;

ALTER TABLE vendors ENABLE TRIGGER set_updated_at;
ALTER TABLE vendors ENABLE TRIGGER trg_enforce_vendor_maker_checker;

DROP FUNCTION _vba_bank_from_label(text, text);

-- Refresh the bank-line directory for vendors that gained accounts.
SELECT bank_party_directory_refresh('vendor', vendor_id) FROM (SELECT DISTINCT vendor_id FROM vendor_bank_accounts) s;
