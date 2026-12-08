-- 577: Employee records, part 2.
--
-- 1. Bank accounts are confirmed by finance or admin.
--    Repointing the account a salary goes into is the change most worth a
--    second pair of eyes. An account added or changed by anyone else (HR,
--    the employee's own link, a labour flow), or made primary by them,
--    waits as "not confirmed" until finance or admin confirms it; their own
--    changes are confirmed as they make them. Payroll readiness asks for a
--    confirmed account. Accounts already on file count as confirmed.
--
-- 2. Bank account numbers are read only by admin, finance, HR and
--    executives, and by the employee for their own. Until now every
--    signed-in user could read staff_bank_accounts.
--
-- 3. The employee fills in their own details by link: phone, TIN, pension
--    number, national ID, birthday and bank. Nothing they send changes the
--    record until HR applies it, and a bank account they give still waits
--    for finance or admin to confirm.
--
-- (Salary changes from a chosen date already exist: staff_salary_set, 511.)

-- ── 1. Confirmation ──────────────────────────────────────────────────────
ALTER TABLE staff_bank_accounts ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;
ALTER TABLE staff_bank_accounts ADD COLUMN IF NOT EXISTS confirmed_by uuid;
ALTER TABLE staff_bank_accounts ADD COLUMN IF NOT EXISTS confirmed_by_name text;
COMMENT ON COLUMN staff_bank_accounts.confirmed_at IS 'When finance or admin confirmed this account (577). Null: added or changed by someone else and not confirmed yet.';

UPDATE staff_bank_accounts SET confirmed_at = created_at, confirmed_by_name = 'On file before confirmation began'
 WHERE confirmed_at IS NULL;

CREATE OR REPLACE FUNCTION public.staff_bank_confirm_guard()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE v_fin boolean := COALESCE(get_user_role()::text IN ('admin', 'finance'), false);
BEGIN
  IF TG_OP = 'INSERT'
     OR NEW.account_number IS DISTINCT FROM OLD.account_number OR NEW.bank_id IS DISTINCT FROM OLD.bank_id
     OR NEW.account_holder IS DISTINCT FROM OLD.account_holder OR (NEW.is_primary AND NOT COALESCE(OLD.is_primary, false)) THEN
    IF v_fin THEN
      NEW.confirmed_at := now(); NEW.confirmed_by := auth.uid(); NEW.confirmed_by_name := notify_user_name(auth.uid());
    ELSE
      NEW.confirmed_at := NULL; NEW.confirmed_by := NULL; NEW.confirmed_by_name := NULL;
    END IF;
  ELSIF NEW.confirmed_at IS NOT NULL AND OLD.confirmed_at IS NULL AND NOT v_fin THEN
    RAISE EXCEPTION 'Only finance or admin can confirm a bank account';
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS trg_staff_bank_confirm_guard ON staff_bank_accounts;
CREATE TRIGGER trg_staff_bank_confirm_guard BEFORE INSERT OR UPDATE ON staff_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION staff_bank_confirm_guard();

CREATE OR REPLACE FUNCTION public.confirm_staff_bank_account(p_id uuid)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'finance'), false) THEN
    RAISE EXCEPTION 'Only finance or admin can confirm a bank account';
  END IF;
  UPDATE staff_bank_accounts SET confirmed_at = now(), confirmed_by = auth.uid(), confirmed_by_name = notify_user_name(auth.uid())
   WHERE id = p_id AND confirmed_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'That account is already confirmed, or not found'; END IF;
END $f$;
REVOKE ALL ON FUNCTION public.confirm_staff_bank_account(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_staff_bank_account(uuid) TO authenticated;

-- ── 2. Who reads bank accounts ───────────────────────────────────────────
DROP POLICY IF EXISTS staff_bank_accounts_read ON staff_bank_accounts;
CREATE POLICY staff_bank_accounts_read ON staff_bank_accounts FOR SELECT TO authenticated
  USING (COALESCE(get_user_role()::text IN ('admin', 'finance', 'hr_officer', 'executive'), false)
         OR staff_id IN (SELECT s.id FROM staff s WHERE s.user_id = auth.uid()));

-- ── 3. The employee's own link ───────────────────────────────────────────
-- URL-safe tokens.
CREATE OR REPLACE FUNCTION public.staff_detail_token() RETURNS text LANGUAGE sql VOLATILE SET search_path TO 'public', 'extensions' AS $f$
  SELECT translate(encode(gen_random_bytes(18), 'base64'), '+/=', '-_')
$f$;
CREATE TABLE IF NOT EXISTS public.staff_detail_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token           text NOT NULL UNIQUE DEFAULT staff_detail_token(),
  staff_id        uuid NOT NULL REFERENCES staff(id) ON DELETE CASCADE,
  status          text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'submitted', 'applied', 'cancelled')),
  created_by      uuid DEFAULT auth.uid(),
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  expires_at      timestamptz NOT NULL DEFAULT now() + interval '14 days',
  submitted_at    timestamptz,
  submission      jsonb,
  returned_note   text,
  reviewed_at     timestamptz,
  reviewed_by_name text
);
CREATE INDEX IF NOT EXISTS staff_detail_links_staff_idx ON staff_detail_links (staff_id, created_at DESC);
ALTER TABLE staff_detail_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS staff_detail_links_read ON staff_detail_links;
CREATE POLICY staff_detail_links_read ON staff_detail_links FOR SELECT TO authenticated
  USING (COALESCE(get_user_role()::text IN ('admin', 'hr_officer', 'finance', 'executive'), false));
GRANT SELECT ON staff_detail_links TO authenticated;

-- HR (or admin) makes the link; an open one is reused.
CREATE OR REPLACE FUNCTION public.staff_details_link(p_staff uuid)
 RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE v_token text;
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'hr_officer'), false) THEN RAISE EXCEPTION 'Only HR or admin can send the details link'; END IF;
  IF NOT EXISTS (SELECT 1 FROM staff WHERE id = p_staff) THEN RAISE EXCEPTION 'Employee not found'; END IF;
  SELECT token INTO v_token FROM staff_detail_links WHERE staff_id = p_staff AND status = 'open' AND expires_at > now()
   ORDER BY created_at DESC LIMIT 1;
  IF v_token IS NULL THEN
    UPDATE staff_detail_links SET status = 'cancelled' WHERE staff_id = p_staff AND status = 'open';
    INSERT INTO staff_detail_links (staff_id, created_by_name) VALUES (p_staff, notify_user_name(auth.uid())) RETURNING token INTO v_token;
  ELSE
    UPDATE staff_detail_links SET expires_at = now() + interval '14 days' WHERE token = v_token;
  END IF;
  RETURN v_token;
END $f$;
REVOKE ALL ON FUNCTION public.staff_details_link(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_details_link(uuid) TO authenticated;

-- What the link page shows: the first name, which details are already on
-- file (never the values themselves), the banks to pick from, and HR's note
-- if they sent it back.
CREATE OR REPLACE FUNCTION public.staff_details_open(p_token text)
 RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE l staff_detail_links; s staff;
BEGIN
  SELECT * INTO l FROM staff_detail_links WHERE token = p_token;
  IF NOT FOUND OR l.status = 'cancelled' THEN RETURN jsonb_build_object('state', 'gone'); END IF;
  SELECT * INTO s FROM staff WHERE id = l.staff_id;
  RETURN jsonb_build_object(
    'state', CASE WHEN l.status = 'open' AND l.expires_at <= now() THEN 'expired' ELSE l.status END,
    'name', split_part(btrim(s.employee_name), ' ', 1),
    'returned_note', l.returned_note,
    'on_file', jsonb_build_object(
      'phone', NULLIF(btrim(COALESCE(s.phone_number, '')), '') IS NOT NULL,
      'tin', NULLIF(btrim(COALESCE(s.tin, '')), '') IS NOT NULL,
      'pension_no', NULLIF(btrim(COALESCE(s.pension_no, '')), '') IS NOT NULL OR COALESCE(s.pension_exempt, false),
      'national_id', NULLIF(btrim(COALESCE(s.national_id, '')), '') IS NOT NULL,
      'birth_date', s.birth_date IS NOT NULL,
      'bank', EXISTS (SELECT 1 FROM staff_bank_accounts b WHERE b.staff_id = s.id AND b.is_active AND b.is_primary)),
    'banks', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.account_name) ORDER BY a.account_name)
                         FROM accounts a WHERE a.id IN (SELECT DISTINCT bank_id FROM staff_bank_accounts WHERE bank_id IS NOT NULL)), '[]'::jsonb));
END $f$;
REVOKE ALL ON FUNCTION public.staff_details_open(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.staff_details_open(text) TO anon, authenticated;

-- The employee sends what they filled in. Kept aside for HR to apply.
CREATE OR REPLACE FUNCTION public.staff_details_submit(p_token text, p_data jsonb)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE l staff_detail_links; v jsonb := '{}'::jsonb; k text;
BEGIN
  SELECT * INTO l FROM staff_detail_links WHERE token = p_token FOR UPDATE;
  IF NOT FOUND OR l.status NOT IN ('open', 'submitted') OR l.expires_at <= now() THEN
    RAISE EXCEPTION 'This link has expired. Ask HR for a new one · ይህ ሊንክ ጊዜው አልፎበታል፤ አዲስ ከሰው ሀብት ይጠይቁ';
  END IF;
  -- Only the fields the form has, trimmed and kept short.
  FOREACH k IN ARRAY ARRAY['phone', 'tin', 'pension_no', 'national_id', 'birth_date', 'bank_id', 'account_number', 'account_holder', 'note'] LOOP
    IF NULLIF(btrim(COALESCE(p_data->>k, '')), '') IS NOT NULL THEN
      v := v || jsonb_build_object(k, left(btrim(p_data->>k), 200));
    END IF;
  END LOOP;
  IF v = '{}'::jsonb THEN RAISE EXCEPTION 'Fill in at least one detail · ቢያንስ አንድ መረጃ ይሙሉ'; END IF;
  IF v ? 'birth_date' AND (v->>'birth_date') !~ '^\d{4}-\d{2}-\d{2}$' THEN RAISE EXCEPTION 'Birthday is not a date'; END IF;
  IF v ? 'account_number' AND NOT v ? 'bank_id' THEN RAISE EXCEPTION 'Pick the bank for the account · ባንኩን ይምረጡ'; END IF;
  IF v ? 'bank_id' AND NOT EXISTS (SELECT 1 FROM accounts WHERE id::text = v->>'bank_id') THEN RAISE EXCEPTION 'Pick the bank from the list'; END IF;
  UPDATE staff_detail_links SET status = 'submitted', submitted_at = now(), submission = v, returned_note = NULL WHERE id = l.id;
END $f$;
REVOKE ALL ON FUNCTION public.staff_details_submit(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.staff_details_submit(text, jsonb) TO anon, authenticated;

-- HR applies what came in (all of it, or the fields they tick). A bank
-- account becomes the primary and waits for finance or admin to confirm it.
CREATE OR REPLACE FUNCTION public.staff_details_apply(p_link uuid, p_fields text[] DEFAULT NULL)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE l staff_detail_links; v jsonb; f text[]; v_acc uuid; v_num text;
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'hr_officer'), false) THEN RAISE EXCEPTION 'Only HR or admin can apply details'; END IF;
  SELECT * INTO l FROM staff_detail_links WHERE id = p_link FOR UPDATE;
  IF NOT FOUND OR l.status <> 'submitted' THEN RAISE EXCEPTION 'Nothing waiting to be applied'; END IF;
  v := l.submission;
  f := COALESCE(p_fields, ARRAY['phone', 'tin', 'pension_no', 'national_id', 'birth_date', 'bank']);
  UPDATE staff SET
    phone_number = CASE WHEN 'phone' = ANY (f) AND v ? 'phone' THEN v->>'phone' ELSE phone_number END,
    tin          = CASE WHEN 'tin' = ANY (f) AND v ? 'tin' THEN v->>'tin' ELSE tin END,
    pension_no   = CASE WHEN 'pension_no' = ANY (f) AND v ? 'pension_no' THEN v->>'pension_no' ELSE pension_no END,
    national_id  = CASE WHEN 'national_id' = ANY (f) AND v ? 'national_id' THEN v->>'national_id' ELSE national_id END,
    birth_date   = CASE WHEN 'birth_date' = ANY (f) AND v ? 'birth_date' THEN (v->>'birth_date')::date ELSE birth_date END
   WHERE id = l.staff_id;
  IF 'bank' = ANY (f) AND v ? 'account_number' THEN
    v_num := regexp_replace(v->>'account_number', '\s', '', 'g');
    SELECT id INTO v_acc FROM staff_bank_accounts WHERE staff_id = l.staff_id AND account_number = v_num AND bank_id::text = v->>'bank_id';
    IF v_acc IS NULL THEN
      INSERT INTO staff_bank_accounts (staff_id, bank_id, account_number, account_holder, label, is_primary, is_active)
      VALUES (l.staff_id, (v->>'bank_id')::uuid, v_num, v->>'account_holder', 'Given by the employee', false, true)
      RETURNING id INTO v_acc;
    END IF;
    UPDATE staff_bank_accounts SET is_primary = false WHERE staff_id = l.staff_id AND is_primary AND id <> v_acc;
    UPDATE staff_bank_accounts SET is_primary = true, is_active = true WHERE id = v_acc;
  END IF;
  UPDATE staff_detail_links SET status = 'applied', reviewed_at = now(), reviewed_by_name = notify_user_name(auth.uid()) WHERE id = l.id;
END $f$;
REVOKE ALL ON FUNCTION public.staff_details_apply(uuid, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_details_apply(uuid, text[]) TO authenticated;

-- HR sends it back with a note; the same link opens again.
CREATE OR REPLACE FUNCTION public.staff_details_return(p_link uuid, p_note text)
 RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'hr_officer'), false) THEN RAISE EXCEPTION 'Only HR or admin can send details back'; END IF;
  IF NULLIF(btrim(p_note), '') IS NULL THEN RAISE EXCEPTION 'Say what needs fixing'; END IF;
  UPDATE staff_detail_links SET status = 'open', returned_note = btrim(p_note), expires_at = GREATEST(expires_at, now() + interval '7 days')
   WHERE id = p_link AND status = 'submitted';
  IF NOT FOUND THEN RAISE EXCEPTION 'Nothing waiting to be sent back'; END IF;
END $f$;
REVOKE ALL ON FUNCTION public.staff_details_return(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_details_return(uuid, text) TO authenticated;
