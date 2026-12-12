-- 591: IVECO loading / unloading sheet for day workers.
--
-- When the IVECO goes out, day workers load and unload it. The sheet records
-- who, for which trip (and so which project), and what each is paid, with
-- each person's bank and account. Submitting it makes one labour payment on
-- the trip's project, one line per worker, so the cost lands on the project
-- that used the truck and finance pays it like any other labour bill.
--
-- A loader not yet on file is added as a day worker (tier 2, trade "Loader")
-- with the bank details given; one already on file is found by phone or
-- account number. An account that differs from the one on file is kept as an
-- extra account on their record for HR to confirm: the payment goes to the
-- account on file until then.

INSERT INTO tier2_trade_roster (trade_tag, codename_amharic, codename_english, icon_emoji, color_accent, color_accent_2, sort_order)
VALUES ('loader', 'ጫኝ አውራጅ', 'Loader', '📦', '#b45309', '#78350f', 125)
ON CONFLICT (trade_tag) DO NOTHING;

CREATE TABLE IF NOT EXISTS trip_loader_sheets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id         uuid REFERENCES transportation_requests(id) ON DELETE SET NULL,
  work_date       date NOT NULL DEFAULT CURRENT_DATE,
  vehicle_id      uuid REFERENCES vehicles(id),
  project_id      uuid REFERENCES projects(id),
  kind            text NOT NULL DEFAULT 'both' CHECK (kind IN ('loading', 'unloading', 'both')),
  note            text,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted')),
  expense_id      uuid REFERENCES expenses(id) ON DELETE SET NULL,
  created_by      uuid DEFAULT auth.uid(),
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  submitted_at    timestamptz
);

CREATE TABLE IF NOT EXISTS trip_loader_lines (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  sheet_id       uuid NOT NULL REFERENCES trip_loader_sheets(id) ON DELETE CASCADE,
  staff_id       uuid NOT NULL REFERENCES staff(id),
  amount         numeric(12,2) NOT NULL CHECK (amount > 0),
  bank_id        uuid REFERENCES accounts(id),
  account_number text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sheet_id, staff_id)
);
CREATE INDEX IF NOT EXISTS trip_loader_lines_sheet_idx ON trip_loader_lines (sheet_id);

CREATE OR REPLACE FUNCTION can_record_loaders()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text, '') IN
    ('admin', 'executive', 'operations_manager', 'logistics_officer', 'finance', 'project_manager', 'procurement_officer')
$$;
GRANT EXECUTE ON FUNCTION can_record_loaders() TO authenticated;

ALTER TABLE trip_loader_sheets ENABLE ROW LEVEL SECURITY;
ALTER TABLE trip_loader_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS trip_loader_sheets_read ON trip_loader_sheets;
CREATE POLICY trip_loader_sheets_read ON trip_loader_sheets FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS trip_loader_sheets_write ON trip_loader_sheets;
CREATE POLICY trip_loader_sheets_write ON trip_loader_sheets FOR ALL TO authenticated
  USING (can_record_loaders() AND status = 'draft') WITH CHECK (can_record_loaders() AND status = 'draft');
DROP POLICY IF EXISTS trip_loader_lines_read ON trip_loader_lines;
CREATE POLICY trip_loader_lines_read ON trip_loader_lines FOR SELECT TO authenticated USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS trip_loader_lines_write ON trip_loader_lines;
CREATE POLICY trip_loader_lines_write ON trip_loader_lines FOR ALL TO authenticated
  USING (can_record_loaders() AND EXISTS (SELECT 1 FROM trip_loader_sheets s WHERE s.id = sheet_id AND s.status = 'draft'))
  WITH CHECK (can_record_loaders() AND EXISTS (SELECT 1 FROM trip_loader_sheets s WHERE s.id = sheet_id AND s.status = 'draft'));
GRANT SELECT, INSERT, UPDATE, DELETE ON trip_loader_sheets, trip_loader_lines TO authenticated;

-- A trip fills the sheet's vehicle, date and project.
CREATE OR REPLACE FUNCTION tg_loader_sheet_from_trip()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE t transportation_requests;
BEGIN
  IF NEW.trip_id IS NOT NULL THEN
    SELECT * INTO t FROM transportation_requests WHERE id = NEW.trip_id;
    NEW.vehicle_id := COALESCE(NEW.vehicle_id, t.vehicle_id);
    NEW.project_id := COALESCE(NEW.project_id, t.project_id);
    NEW.work_date := COALESCE(t.requested_date, NEW.work_date);
  END IF;
  IF TG_OP = 'INSERT' THEN NEW.created_by_name := (SELECT full_name FROM user_profiles WHERE id = auth.uid()); END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS loader_sheet_from_trip ON trip_loader_sheets;
CREATE TRIGGER loader_sheet_from_trip BEFORE INSERT OR UPDATE OF trip_id ON trip_loader_sheets
  FOR EACH ROW EXECUTE FUNCTION tg_loader_sheet_from_trip();

-- Find or add a loader. Returns who they are and whether the account given
-- differs from the one on file.
CREATE OR REPLACE FUNCTION loader_person(p_name text, p_phone text, p_bank uuid, p_account text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_phone text := NULLIF(regexp_replace(COALESCE(p_phone, ''), '[^0-9+]', '', 'g'), '');
  v_acct text := NULLIF(regexp_replace(COALESCE(p_account, ''), '\s', '', 'g'), '');
  v_me text := (SELECT full_name FROM user_profiles WHERE id = auth.uid());
  s staff%ROWTYPE;
  v_differs boolean := false;
BEGIN
  IF NOT can_record_loaders() THEN RAISE EXCEPTION 'You can''t record loaders'; END IF;
  IF NULLIF(btrim(COALESCE(p_name, '')), '') IS NULL THEN RAISE EXCEPTION 'Give the loader''s full name'; END IF;
  IF v_acct IS NOT NULL AND p_bank IS NULL THEN RAISE EXCEPTION 'Pick the bank for % ''s account', btrim(p_name); END IF;

  IF v_phone IS NOT NULL THEN
    SELECT * INTO s FROM staff WHERE regexp_replace(COALESCE(phone_number, ''), '[^0-9+]', '', 'g') = v_phone
     ORDER BY (status = 'active') DESC LIMIT 1;
  END IF;
  IF s.id IS NULL AND v_acct IS NOT NULL THEN
    SELECT * INTO s FROM staff WHERE regexp_replace(COALESCE(bank_account, ''), '\D', '', 'g') = regexp_replace(v_acct, '\D', '', 'g')
     ORDER BY (status = 'active') DESC LIMIT 1;
  END IF;

  IF s.id IS NULL THEN
    INSERT INTO staff (employee_name, phone_number, employment_type, status, trade_tag, payment_frequency,
                       bank_id, bank_account, first_engaged_at, last_engaged_at, details_by, details_by_name, details_at)
    VALUES (btrim(p_name), v_phone, 'tier_2_casual', 'active', 'loader', 'Daily',
            p_bank, v_acct, CURRENT_DATE, CURRENT_DATE, auth.uid(), v_me, now())
    RETURNING * INTO s;
    RETURN jsonb_build_object('staff_id', s.id, 'name', s.employee_name, 'existing', false, 'account_differs', false);
  END IF;

  IF s.bank_account IS NULL AND v_acct IS NOT NULL THEN
    UPDATE staff SET bank_account = v_acct, bank_id = p_bank WHERE id = s.id;
  ELSIF v_acct IS NOT NULL AND regexp_replace(COALESCE(s.bank_account, ''), '\D', '', 'g') <> regexp_replace(v_acct, '\D', '', 'g') THEN
    v_differs := true;
    INSERT INTO staff_bank_accounts (staff_id, bank_id, account_number, label, is_primary, is_active, notes)
    SELECT s.id, p_bank, v_acct, 'Given on an IVECO loading sheet', false, true, 'Given by ' || COALESCE(v_me, 'someone') || ' on ' || CURRENT_DATE
     WHERE NOT EXISTS (SELECT 1 FROM staff_bank_accounts x WHERE x.staff_id = s.id
                         AND regexp_replace(x.account_number, '\D', '', 'g') = regexp_replace(v_acct, '\D', '', 'g'));
  END IF;
  UPDATE staff SET last_engaged_at = CURRENT_DATE, status = CASE WHEN employment_type = 'tier_2_casual' THEN 'active' ELSE status END
   WHERE id = s.id;
  RETURN jsonb_build_object('staff_id', s.id, 'name', s.employee_name, 'existing', true, 'account_differs', v_differs);
END $$;
REVOKE ALL ON FUNCTION loader_person(text, text, uuid, text) FROM public;
GRANT EXECUTE ON FUNCTION loader_person(text, text, uuid, text) TO authenticated;

-- Submit: one labour payment on the trip's project, a line per loader.
CREATE OR REPLACE FUNCTION submit_loader_sheet(p_sheet uuid)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  s trip_loader_sheets;
  v_total numeric; v_n int; v_cat uuid; v_exp uuid; v_trip text; v_vehicle text; v_one uuid;
BEGIN
  IF NOT can_record_loaders() THEN RAISE EXCEPTION 'You can''t record loaders'; END IF;
  SELECT * INTO s FROM trip_loader_sheets WHERE id = p_sheet FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Sheet not found'; END IF;
  IF s.status = 'submitted' THEN RAISE EXCEPTION 'Already submitted'; END IF;
  IF s.project_id IS NULL THEN RAISE EXCEPTION 'Which project was the trip for? The loading cost goes on it'; END IF;
  SELECT sum(amount), count(*), (array_agg(staff_id))[1] INTO v_total, v_n, v_one FROM trip_loader_lines WHERE sheet_id = p_sheet;
  IF COALESCE(v_n, 0) = 0 THEN RAISE EXCEPTION 'Add the loaders'; END IF;

  v_cat := COALESCE((SELECT c.id FROM categories c WHERE c.category_name = 'Labor' AND c.parent_type = 'Project' ORDER BY c.created_at LIMIT 1),
                    (SELECT c.id FROM categories c WHERE c.category_name = 'Labor' ORDER BY c.created_at LIMIT 1));
  SELECT request_name INTO v_trip FROM transportation_requests WHERE id = s.trip_id;
  SELECT name INTO v_vehicle FROM vehicles WHERE id = s.vehicle_id;

  INSERT INTO expenses (item_service_description, amount_etb, expense_type, category_id, project_id, date,
                        paid_to_staff_id, vehicle_id, approval_status, payment_state, purchaser_user_id, notes)
  VALUES (format('%s %s · %s · %s worker%s', COALESCE(v_vehicle, 'Truck'),
                 CASE s.kind WHEN 'loading' THEN 'loading' WHEN 'unloading' THEN 'unloading' ELSE 'loading & unloading' END,
                 COALESCE(v_trip, to_char(s.work_date, 'DD Mon YYYY')), v_n, CASE WHEN v_n > 1 THEN 's' ELSE '' END),
          v_total, 'labor_payment'::expense_category, v_cat, s.project_id, s.work_date,
          CASE WHEN v_n = 1 THEN v_one END, s.vehicle_id, 'pending'::expense_approval_status, 'unpaid', auth.uid(), s.note)
  RETURNING id INTO v_exp;

  INSERT INTO labor_expense_workers (expense_id, staff_id, days_worked, day_rate, subtotal, gang_size)
  SELECT v_exp, staff_id, 1, amount, amount, 1 FROM trip_loader_lines WHERE sheet_id = p_sheet;

  UPDATE trip_loader_sheets SET status = 'submitted', submitted_at = now(), expense_id = v_exp WHERE id = p_sheet;
  RETURN v_exp;
END $$;
REVOKE ALL ON FUNCTION submit_loader_sheet(uuid) FROM public;
GRANT EXECUTE ON FUNCTION submit_loader_sheet(uuid) TO authenticated;
