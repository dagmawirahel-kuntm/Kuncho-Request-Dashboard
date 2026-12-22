-- 618: expenses go in through the right form.
--
-- "New expense" took a description and an amount, so labour, transport and
-- personal money went in with nothing else. Now the first question is what is
-- being paid for, and:
-- * Work done by people (pay_for_work) says which job order, which part, how
--   much was done and at what price. A part's payments can't pass its quantity
--   unless the project manager raises it with a reason. No open job order:
--   project managers and operations make one in the same step; anyone else's
--   payment goes to the project manager to say the job, before finance approves.
-- * Travel (pay_for_travel) says who went, from where to where, and the ticket.
-- * Personal money (record_personal) is one of three: someone is paid back, an
--   owner takes money out, or a staff member's own expense taken back from pay.
-- * A plain expense that is really labour or transport is refused. Finance and
--   admin may keep one plain, and write why. The refusal starts when the new
--   form is first opened, so the old form keeps working until then.
-- * Finance moves old ones to where they belong (expense_reroute). The code,
--   amount, approval and payment stay, and who moved it is kept.
-- * Owners' withdrawals are read by finance and the owners only.

-- ── Tables ───────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.expense_routing (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  on_since timestamptz
);
INSERT INTO public.expense_routing (id) VALUES (true) ON CONFLICT DO NOTHING;
ALTER TABLE public.expense_routing ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.expense_routing FROM anon, authenticated;

ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS plain_reason text;
COMMENT ON COLUMN public.expenses.plain_reason IS 'Why this stayed a plain expense although it reads like labour or transport (618).';

CREATE TABLE IF NOT EXISTS public.expense_work (
  expense_id uuid PRIMARY KEY REFERENCES public.expenses(id) ON DELETE CASCADE,
  work_order_id uuid REFERENCES public.work_orders(id) ON DELETE SET NULL,
  work_order_item_id uuid REFERENCES public.work_order_items(id) ON DELETE SET NULL,
  basis text CHECK (basis IN ('per_day', 'per_volume', 'fixed_price')),
  work text,
  quantity numeric CHECK (quantity > 0),
  unit text,
  days numeric CHECK (days > 0),
  people int CHECK (people > 0),
  from_date date,
  to_date date,
  rate numeric CHECK (rate > 0),
  -- The person who did the work, when someone else is being paid back for it.
  worker_staff_id uuid REFERENCES public.staff(id),
  worker_name text,
  mark_done boolean NOT NULL DEFAULT false,
  finish_job boolean NOT NULL DEFAULT false,
  job_updated_at timestamptz,
  raised_from numeric,
  raised_reason text,
  job_made boolean NOT NULL DEFAULT false,
  moved boolean NOT NULL DEFAULT false,
  asked_pm_at timestamptz,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS expense_work_wo_idx ON public.expense_work(work_order_id);
CREATE INDEX IF NOT EXISTS expense_work_item_idx ON public.expense_work(work_order_item_id);

CREATE TABLE IF NOT EXISTS public.expense_travel (
  expense_id uuid PRIMARY KEY REFERENCES public.expenses(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'flight' CHECK (kind IN ('flight', 'bus', 'hotel', 'other')),
  travellers text NOT NULL,
  from_place text,
  to_place text,
  leaves_on date,
  returns_on date,
  ticket_no text,
  purpose text,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.expense_moves (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  expense_id uuid NOT NULL REFERENCES public.expenses(id) ON DELETE CASCADE,
  moved_to text NOT NULL,
  from_type text,
  from_category_id uuid,
  from_project_id uuid,
  note text,
  moved_by uuid DEFAULT auth.uid(),
  moved_by_name text,
  moved_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS expense_moves_expense_idx ON public.expense_moves(expense_id);

ALTER TABLE public.expense_work ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_travel ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.expense_moves ENABLE ROW LEVEL SECURITY;
-- Read with the expense: whoever can open it.
CREATE POLICY expense_work_read ON public.expense_work FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM expenses e WHERE e.id = expense_id));
CREATE POLICY expense_travel_read ON public.expense_travel FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM expenses e WHERE e.id = expense_id));
CREATE POLICY expense_moves_read ON public.expense_moves FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM expenses e WHERE e.id = expense_id));
REVOKE ALL ON public.expense_work, public.expense_travel, public.expense_moves FROM anon, authenticated;
GRANT SELECT ON public.expense_work, public.expense_travel, public.expense_moves TO authenticated;

INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order) VALUES
  ('expense.needs_job', 'Expenses', 'A payment needs its job order', 'Someone was paid for work on your project and the job order is missing.', 'high', 19),
  ('advance.requested', 'Expenses', 'An advance to approve', 'A staff member''s own expense, to be taken back from their pay.', 'normal', 19)
ON CONFLICT (kind) DO NOTHING;

-- ── Owners' withdrawals are private ──────────────────────────────────
CREATE OR REPLACE FUNCTION public.owner_drawings_bucket() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT id FROM projects WHERE is_internal AND btrim(project_name) = 'Owner drawings' ORDER BY created_at LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.expense_category_named(p_name text) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT id FROM categories WHERE btrim(category_name) = p_name ORDER BY created_at LIMIT 1
$$;
CREATE OR REPLACE FUNCTION public.sees_owner_drawings() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'finance'), false)
$$;
REVOKE ALL ON FUNCTION public.owner_drawings_bucket(), public.expense_category_named(text), public.sees_owner_drawings() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.owner_drawings_bucket(), public.expense_category_named(text), public.sees_owner_drawings() TO authenticated;

CREATE POLICY expenses_owner_drawings_private ON public.expenses AS RESTRICTIVE FOR SELECT TO authenticated
  USING ((SELECT sees_owner_drawings())
         OR purchaser_user_id = (SELECT auth.uid())
         OR (project_id IS DISTINCT FROM (SELECT owner_drawings_bucket())
             AND category_id IS DISTINCT FROM (SELECT expense_category_named('Personal withdraws'))));

-- ── What a description reads like ────────────────────────────────────
CREATE OR REPLACE FUNCTION public.expense_reads_like(p_text text, p_category uuid DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH x AS (
    SELECT lower(COALESCE(p_text, '')) AS t,
           COALESCE((SELECT btrim(category_name) FROM categories WHERE id = p_category), '') AS c
  )
  SELECT CASE
    WHEN c = 'Labor' THEN 'labour'
    WHEN c IN ('Transportation', 'Office Transportation') THEN 'transport'
    WHEN c = 'Personal withdraws' THEN 'personal'
    WHEN t ~ '\m(personal (purpose|payment|withdraw|use|expense)|withdraw(al|als|s)?)' THEN 'personal'
    WHEN t ~ '\m(labou?r|labou?rs|laybor|labou?rers?|masonry|mason|welding|welder|chisel+ing|daily work(er|ers)?|day work(er|ers)?|helpers?)\M' THEN 'labour'
    WHEN t ~ '\m(electric|electrical|electrician|paint|painting|painter|carpentry|carpenter|plumbing|plumber|sanitary|gypsum|ceramic|tile|data|metal|steel|wood|plaster|finishing|scaffolding) (works?|labou?r)\M' THEN 'labour'
    WHEN btrim(t) ~ '^(electric|electrical|electrician|painter|painting|carpenter|plumber|mason|welder|plastering)$' THEN 'labour'
    WHEN t ~ '\m(transport|transportation|isuzu|taxi|ride|rides|flight|flights|air ?ticket|tickets?|trips?|lada|truck hire|pick ?up truck)\M'
         AND c NOT IN ('Fuel', 'Refund', 'Government Expense') THEN 'transport'
  END FROM x
$$;
REVOKE ALL ON FUNCTION public.expense_reads_like(text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expense_reads_like(text, uuid) TO authenticated;

-- The new form calls this when it opens; from then on the plain form is guarded.
CREATE OR REPLACE FUNCTION public.expense_form_opened() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF get_user_role() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  UPDATE expense_routing SET on_since = now() WHERE on_since IS NULL;
  RETURN jsonb_build_object(
    'can_keep_plain', COALESCE(get_user_role()::text IN ('admin', 'finance'), false),
    'can_make_job', can_make_job_orders(NULL),
    'sees_owner', sees_owner_drawings());
END $$;

CREATE OR REPLACE FUNCTION public.can_make_job_orders(p_project uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'operations_manager', 'project_manager'), false)
      OR is_ops_manager() OR manages_project(p_project)
$$;
REVOKE ALL ON FUNCTION public.expense_form_opened(), public.can_make_job_orders(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expense_form_opened(), public.can_make_job_orders(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.expense_routing_on() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT EXISTS (SELECT 1 FROM expense_routing WHERE on_since IS NOT NULL)
$$;
REVOKE ALL ON FUNCTION public.expense_routing_on() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expense_routing_on() TO authenticated;

-- Not SECURITY DEFINER on purpose: only a row typed straight in from the app is
-- checked. The database's own functions (pay weeks, trips, bank lines, POs)
-- insert as their owner and are left alone.
CREATE OR REPLACE FUNCTION public.trg_expense_right_form() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_kind text; v_type text := NEW.expense_type::text; v_said boolean := false; v_reason text := NULLIF(btrim(COALESCE(NEW.plain_reason, '')), '');
BEGIN
  IF current_user <> 'authenticated' OR NEW.split_parent_id IS NOT NULL THEN RETURN NEW; END IF;
  IF v_type NOT IN ('general', 'labor_payment', 'transportation') OR NOT expense_routing_on() THEN RETURN NEW; END IF;
  IF v_type = 'labor_payment' THEN v_kind := 'labour'; v_said := true;
  ELSIF v_type = 'transportation' THEN v_kind := 'transport'; v_said := true;
  ELSE
    v_kind := expense_reads_like(NEW.item_service_description, NEW.category_id);
    v_said := NEW.category_id IS NOT NULL AND expense_reads_like('', NEW.category_id) IS NOT NULL;
  END IF;
  IF v_kind = 'personal' AND NOT sees_owner_drawings() AND v_said THEN
    RAISE EXCEPTION 'Personal money has its own form: New expense, then Personal';
  END IF;
  IF v_kind IS NULL OR v_kind = 'personal' THEN RETURN NEW; END IF;
  -- Recording what the bank already paid out.
  IF v_reason IS NULL AND COALESCE(NEW.notes, '') LIKE 'Recorded from the bank%' AND COALESCE(get_user_role()::text IN ('admin', 'finance'), false) THEN
    NEW.plain_reason := 'Recorded from the bank statement';
    RETURN NEW;
  END IF;
  IF COALESCE(get_user_role()::text IN ('admin', 'finance'), false) THEN
    IF v_reason IS NULL OR length(v_reason) < 5 THEN
      RAISE EXCEPTION 'This is %. Use its own form, or write why it stays a plain expense', CASE v_kind WHEN 'labour' THEN 'someone''s work' ELSE 'transport' END;
    END IF;
    RETURN NEW;
  END IF;
  -- The words can be wrong; the type and the ledger are what the person chose.
  IF v_said OR v_reason IS NULL OR length(v_reason) < 5 THEN
    RAISE EXCEPTION '%', CASE v_kind
      WHEN 'labour' THEN 'This is someone''s work, so it needs its job order. Reload the page, press New expense and choose Someone''s work'
      ELSE 'This is transport, so it needs its trip. Reload the page, press New expense and choose Moving things or people' END;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_0_expense_right_form ON public.expenses;
CREATE TRIGGER trg_0_expense_right_form BEFORE INSERT ON public.expenses
  FOR EACH ROW EXECUTE FUNCTION trg_expense_right_form();

-- ── Paying for work ──────────────────────────────────────────────────
-- What has been paid for on a part (rejected and archived payments don't count).
CREATE OR REPLACE FUNCTION public.item_paid_quantity(p_item uuid, p_except uuid DEFAULT NULL, p_approved_only boolean DEFAULT false) RETURNS numeric
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(sum(w.quantity), 0) FROM expense_work w JOIN expenses e ON e.id = w.expense_id
   WHERE w.work_order_item_id = p_item AND w.expense_id IS DISTINCT FROM p_except
     AND NOT COALESCE(e.is_archived, false)
     AND CASE WHEN p_approved_only THEN e.approval_status::text = 'finance_approved' ELSE e.approval_status::text <> 'rejected' END
$$;
REVOKE ALL ON FUNCTION public.item_paid_quantity(uuid, uuid, boolean) FROM PUBLIC, anon, authenticated;

-- The open job orders of a project with their parts, for the pick panel.
CREATE OR REPLACE FUNCTION public.work_pay_jobs(p_project uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_money boolean := can_see_job_costs();
BEGIN
  IF get_user_role() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  RETURN jsonb_build_object(
    'internal', (SELECT is_internal FROM projects WHERE id = p_project),
    'can_make', can_make_job_orders(p_project),
    'manager', (SELECT s.employee_name FROM projects p JOIN staff s ON s.id = p.project_manager_id WHERE p.id = p_project),
    'manager_id', (SELECT project_manager_id FROM projects WHERE id = p_project),
    'jobs', COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'id', w.id, 'code', w.code, 'title', COALESCE(NULLIF(btrim(w.title), ''), left(w.scope_of_work, 80)), 'status', w.status,
        'crew', (SELECT string_agg(x.n, ', ') FROM (
                   SELECT DISTINCT s.employee_name AS n FROM work_order_crew c JOIN staff s ON s.id = c.staff_id WHERE c.work_order_id = w.id AND c.removed_at IS NULL
                   UNION SELECT DISTINCT s.employee_name FROM labor_requisitions r JOIN labor_allocations a ON a.labor_requisition_id = r.id JOIN staff s ON s.id = a.staff_id
                    WHERE r.work_order_id = w.id AND r.closed_at IS NULL) x),
        -- Money already confirmed for people on this job: weekly labour and these payments.
        'confirmed_etb', CASE WHEN v_money THEN
            COALESCE((SELECT sum(ps.total) FROM labour_pay_sheets ps JOIN labor_requisitions r ON r.id = ps.labor_requisition_id WHERE r.work_order_id = w.id), 0)
          + COALESCE((SELECT sum(e.amount_etb) FROM expense_work ew JOIN expenses e ON e.id = ew.expense_id
                       WHERE ew.work_order_id = w.id AND NOT COALESCE(e.is_archived, false) AND e.approval_status::text <> 'rejected'), 0) END,
        'items', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', i.id, 'description', i.description, 'unit', i.unit, 'quantity', i.quantity,
                     'done', i.done_quantity, 'paid', item_paid_quantity(i.id)) ORDER BY i.sort_order, i.created_at)
                    FROM work_order_items i WHERE i.work_order_id = w.id), '[]'::jsonb))
      ORDER BY (w.status = 'in_progress') DESC, w.created_at DESC)
      FROM work_orders w WHERE w.project_id = p_project AND w.status IN ('requested', 'in_progress')), '[]'::jsonb));
END $$;
REVOKE ALL ON FUNCTION public.work_pay_jobs(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.work_pay_jobs(uuid) TO authenticated;

-- Things worth a look before sending: the same person already asked for, and days
-- already on the day sheet.
CREATE OR REPLACE FUNCTION public.work_pay_hints(p_project uuid, p_staff uuid DEFAULT NULL, p_vendor uuid DEFAULT NULL, p_name text DEFAULT NULL,
  p_from date DEFAULT NULL, p_to date DEFAULT NULL, p_except uuid DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_name text;
BEGIN
  IF get_user_role() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  v_name := lower(btrim(COALESCE((SELECT employee_name FROM staff WHERE id = p_staff), (SELECT vendor_name FROM vendors WHERE id = p_vendor), p_name, '')));
  IF v_name = '' THEN RETURN jsonb_build_object('others', '[]'::jsonb, 'days_on_sheet', 0); END IF;
  RETURN jsonb_build_object(
    'others', COALESCE((SELECT jsonb_agg(z) FROM (
       SELECT e.id, e.expense_code AS code, e.date, e.amount_etb AS amount, left(e.item_service_description, 90) AS what, p.project_name AS project, e.payment_state
         FROM expenses e LEFT JOIN staff s ON s.id = e.paid_to_staff_id LEFT JOIN vendors v ON v.id = e.vendor_id LEFT JOIN projects p ON p.id = e.project_id
        WHERE lower(btrim(COALESCE(s.employee_name, v.vendor_name, e.vendors_name, ''))) = v_name
          AND NOT COALESCE(e.is_archived, false) AND e.approval_status::text <> 'rejected' AND e.id IS DISTINCT FROM p_except
          AND COALESCE(e.payment_state, 'unpaid') NOT IN ('paid', 'void')
          AND (e.expense_type = 'labor_payment' OR expense_reads_like(e.item_service_description, e.category_id) = 'labour')
          AND e.date >= addis_today() - 60
        ORDER BY e.date DESC LIMIT 5) z), '[]'::jsonb),
    'days_on_sheet', CASE WHEN p_staff IS NOT NULL AND p_from IS NOT NULL THEN
       (SELECT count(DISTINCT le.work_date) FROM labour_work_entries le
         WHERE le.staff_id = p_staff AND le.project_id = p_project AND le.work_date BETWEEN p_from AND COALESCE(p_to, p_from)) ELSE 0 END);
END $$;
REVOKE ALL ON FUNCTION public.work_pay_hints(uuid, uuid, uuid, text, date, date, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.work_pay_hints(uuid, uuid, uuid, text, date, date, uuid) TO authenticated;

-- Internal: finds or makes the job order and part for a payment, and holds the
-- part to its quantity. p: work_order_id, item_id, item_total, raise_to,
-- raise_reason, new_job {title, scope, lead_staff_id, work_type, parts:[{description, quantity, unit, paying}]}.
CREATE OR REPLACE FUNCTION public.expense_work_job(p_project uuid, p jsonb, p_quantity numeric, p_staff uuid, p_expense uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_wo uuid := NULLIF(p->>'work_order_id', '')::uuid; v_item uuid := NULLIF(p->>'item_id', '')::uuid;
  v_can boolean := can_make_job_orders(p_project); v_new jsonb := p->'new_job'; x jsonb; i work_order_items%ROWTYPE;
  v_id uuid; v_n int := 0; v_paid numeric; v_raise numeric := NULLIF(p->>'raise_to', '')::numeric; v_from numeric; v_reason text; v_made boolean := false;
  w work_orders%ROWTYPE;
BEGIN
  IF v_wo IS NULL AND v_new IS NOT NULL AND jsonb_typeof(v_new) = 'object' THEN
    IF NOT v_can THEN RAISE EXCEPTION 'The project manager or operations makes the job order. Send the payment and they will be asked'; END IF;
    IF NULLIF(btrim(v_new->>'title'), '') IS NULL THEN RAISE EXCEPTION 'Name the job'; END IF;
    INSERT INTO work_orders (project_id, work_type, title, scope_of_work, requested_by, assigned_lead_staff_id, status)
    VALUES (p_project, COALESCE(NULLIF(v_new->>'work_type', ''), 'site'), btrim(v_new->>'title'),
            COALESCE(NULLIF(btrim(v_new->>'scope'), ''), btrim(v_new->>'title')), auth.uid(), NULLIF(v_new->>'lead_staff_id', '')::uuid, 'in_progress')
    RETURNING id INTO v_wo;
    v_made := true;
    FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(v_new->'parts', '[]'::jsonb)) LOOP
      CONTINUE WHEN NULLIF(btrim(x->>'description'), '') IS NULL;
      INSERT INTO work_order_items (work_order_id, description, quantity, unit, sort_order)
      VALUES (v_wo, btrim(x->>'description'), NULLIF(x->>'quantity', '')::numeric, NULLIF(btrim(x->>'unit'), ''), v_n)
      RETURNING id INTO v_id;
      IF COALESCE((x->>'paying')::boolean, false) AND v_item IS NULL THEN v_item := v_id; END IF;
      v_n := v_n + 1;
    END LOOP;
    -- The person paid joins the crew. A casual worker with no labour request on
    -- this project can't, and that is no reason to stop the payment.
    IF p_staff IS NOT NULL THEN
      BEGIN
        INSERT INTO work_order_crew (work_order_id, staff_id, assigned_by_staff_id) VALUES (v_wo, p_staff, current_staff_id());
      EXCEPTION WHEN OTHERS THEN NULL;
      END;
    END IF;
  END IF;

  IF v_wo IS NULL THEN RETURN jsonb_build_object('work_order_id', NULL); END IF;
  SELECT * INTO w FROM work_orders WHERE id = v_wo;
  IF w.id IS NULL OR w.project_id IS DISTINCT FROM p_project THEN RAISE EXCEPTION 'That job order is not on this project'; END IF;
  IF w.status NOT IN ('requested', 'in_progress') THEN RAISE EXCEPTION '% is %, so nothing more is paid on it. Pick another job or reopen it', w.code, CASE w.status WHEN 'completed' THEN 'done' ELSE w.status END; END IF;

  IF v_item IS NOT NULL THEN
    SELECT * INTO i FROM work_order_items WHERE id = v_item AND work_order_id = v_wo FOR UPDATE;
    IF i.id IS NULL THEN RAISE EXCEPTION 'That part is not in this job order'; END IF;
    IF COALESCE(p_quantity, 0) > 0 THEN
      v_paid := item_paid_quantity(v_item, p_expense);
      IF i.quantity IS NULL THEN
        -- The first payment on a part asks for its whole quantity.
        IF v_can THEN
          IF COALESCE(NULLIF(p->>'item_total', '')::numeric, 0) <= 0 THEN RAISE EXCEPTION 'How much of “%” is there in all? The payments are held to it', i.description; END IF;
          i.quantity := (p->>'item_total')::numeric;
          UPDATE work_order_items SET quantity = i.quantity, unit = COALESCE(unit, NULLIF(btrim(p->>'unit'), '')), updated_at = now() WHERE id = v_item;
        END IF;
      END IF;
      IF i.quantity IS NOT NULL AND v_paid + p_quantity > i.quantity THEN
        v_reason := NULLIF(btrim(p->>'raise_reason'), '');
        IF NOT v_can THEN
          RAISE EXCEPTION '“%” is % % in all and % is already paid for, so only % is left. Ask the project manager to raise it if there is more work',
            i.description, trim_scale(i.quantity), COALESCE(i.unit, ''), trim_scale(v_paid), trim_scale(GREATEST(i.quantity - v_paid, 0));
        END IF;
        IF v_raise IS NULL OR v_raise < v_paid + p_quantity OR v_reason IS NULL THEN
          RAISE EXCEPTION '“%” is % % in all and % is already paid for. To pay for %, raise its quantity to at least % and say why',
            i.description, trim_scale(i.quantity), COALESCE(i.unit, ''), trim_scale(v_paid), trim_scale(p_quantity), trim_scale(v_paid + p_quantity);
        END IF;
        v_from := i.quantity;
        UPDATE work_order_items SET quantity = v_raise, updated_at = now() WHERE id = v_item;
        INSERT INTO wo_progress_updates (work_order_id, progress_pct, note, updated_by_staff_id)
        VALUES (v_wo, COALESCE((SELECT current_progress_pct FROM work_orders WHERE id = v_wo), 0),
                format('“%s” raised from %s to %s %s: %s', i.description, trim_scale(v_from), trim_scale(v_raise), COALESCE(i.unit, ''), v_reason), current_staff_id());
      END IF;
    END IF;
  END IF;
  RETURN jsonb_build_object('work_order_id', v_wo, 'item_id', v_item, 'made', v_made, 'raised_from', v_from, 'raised_reason', CASE WHEN v_from IS NOT NULL THEN v_reason END);
END $$;
REVOKE ALL ON FUNCTION public.expense_work_job(uuid, jsonb, numeric, uuid, uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.ask_for_job(p_expense uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e expenses%ROWTYPE; v_users uuid[]; v_proj text;
BEGIN
  SELECT * INTO e FROM expenses WHERE id = p_expense;
  SELECT btrim(p.project_name), ARRAY(SELECT s.user_id FROM staff s WHERE s.id = p.project_manager_id AND s.user_id IS NOT NULL)
    INTO v_proj, v_users FROM projects p WHERE p.id = e.project_id;
  IF COALESCE(cardinality(v_users), 0) = 0 THEN v_users := notify_role_users(ARRAY['operations_manager', 'admin']); END IF;
  PERFORM notify(v_users, 'expense.needs_job', 'Which job was this work for?',
    concat_ws(' · ', e.expense_code, notify_short(e.item_service_description, 80), notify_etb(e.amount_etb), v_proj),
    '/expenses/' || e.id, 'expense', e.id, NULL, 'needs_job:' || e.id);
  UPDATE expense_work SET asked_pm_at = now() WHERE expense_id = p_expense;
END $$;
REVOKE ALL ON FUNCTION public.ask_for_job(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.pay_for_work(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_project uuid := NULLIF(p->>'project_id', '')::uuid; v_internal boolean; v_closed text;
  v_basis text := p->>'basis'; v_qty numeric := NULLIF(p->>'quantity', '')::numeric; v_days numeric := NULLIF(p->>'days', '')::numeric;
  v_people int := COALESCE(NULLIF(p->>'people', '')::int, 1); v_rate numeric := NULLIF(p->>'rate', '')::numeric; v_amount numeric := NULLIF(p->>'amount', '')::numeric;
  v_staff uuid := NULLIF(p->>'staff_id', '')::uuid; v_vendor uuid := NULLIF(p->>'vendor_id', '')::uuid; v_name text := NULLIF(btrim(p->>'payee_name'), '');
  v_back uuid; v_back_name text; v_work text := NULLIF(btrim(p->>'work'), ''); v_unit text := NULLIF(btrim(p->>'unit'), '');
  v_date date := COALESCE(NULLIF(p->>'date', '')::date, addis_today()); v_job jsonb; v_id uuid; v_what text; v_code text; v_who text;
  v_mine boolean := COALESCE((p->>'paid_by_me')::boolean, false); r record;
BEGIN
  IF get_user_role() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  SELECT is_internal INTO v_internal FROM projects WHERE id = v_project;
  IF v_internal IS NULL THEN RAISE EXCEPTION 'Pick the project the work was on'; END IF;
  v_closed := project_costing_closed_name(v_project);
  IF v_closed IS NOT NULL THEN RAISE EXCEPTION '%', costing_closed_refusal(v_closed, 'a new labour payment'); END IF;
  IF v_work IS NULL OR length(v_work) < 4 THEN RAISE EXCEPTION 'Say what work was done'; END IF;
  IF (v_staff IS NOT NULL)::int + (v_vendor IS NOT NULL)::int + (v_name IS NOT NULL)::int <> 1 THEN RAISE EXCEPTION 'Say who did the work'; END IF;

  IF v_basis = 'per_volume' THEN
    IF COALESCE(v_qty, 0) <= 0 OR v_unit IS NULL THEN RAISE EXCEPTION 'How much was done, and in what unit?'; END IF;
    IF COALESCE(v_rate, 0) <= 0 THEN RAISE EXCEPTION 'What is the price for each %?', v_unit; END IF;
    v_amount := round(v_qty * v_rate, 2); v_days := NULL; v_people := NULL;
    v_what := format('%s: %s %s at %s', v_work, trim_scale(v_qty), v_unit, rtrim(to_char(v_rate, 'FM999,999,990.##'), '.'));
  ELSIF v_basis = 'per_day' THEN
    IF COALESCE(v_days, 0) <= 0 OR v_people < 1 THEN RAISE EXCEPTION 'How many days, and how many people?'; END IF;
    IF COALESCE(v_rate, 0) <= 0 THEN RAISE EXCEPTION 'What is the price for a day?'; END IF;
    v_amount := round(v_days * v_people * v_rate, 2); v_qty := NULL; v_unit := NULL;
    v_what := format('%s: %s%s days at %s', v_work, CASE WHEN v_people > 1 THEN v_people || ' people, ' ELSE '' END, trim_scale(v_days), rtrim(to_char(v_rate, 'FM999,999,990.##'), '.'));
  ELSIF v_basis = 'fixed_price' THEN
    IF COALESCE(v_amount, 0) <= 0 THEN RAISE EXCEPTION 'What is the price for the job?'; END IF;
    v_days := NULL; v_people := NULL; v_rate := NULL;
    v_what := v_work || ' (one price)';
  ELSE RAISE EXCEPTION 'Say how the price was agreed'; END IF;

  v_job := expense_work_job(v_project, p, CASE WHEN v_basis <> 'per_day' THEN v_qty END, v_staff, NULL);
  IF v_job->>'work_order_id' IS NULL AND NOT v_internal AND can_make_job_orders(v_project) THEN
    RAISE EXCEPTION 'Pick the job order this work was for, or make one';
  END IF;

  v_who := COALESCE((SELECT employee_name FROM staff WHERE id = v_staff), (SELECT vendor_name FROM vendors WHERE id = v_vendor), v_name);
  IF v_mine THEN
    -- Whoever is entering it paid the worker out of their own pocket.
    v_back := current_staff_id();
    IF v_back IS NULL THEN SELECT full_name INTO v_back_name FROM user_profiles WHERE id = auth.uid(); END IF;
    IF v_back IS NOT NULL AND v_back = v_staff THEN RAISE EXCEPTION 'You can''t both do the work and pay for it: untick “I already paid them”'; END IF;
    v_what := v_what || ' · paid to ' || v_who;
  END IF;
  SELECT code INTO v_code FROM work_orders WHERE id = (v_job->>'work_order_id')::uuid;

  INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, category_id, vendor_id, vendors_name, paid_to_staff_id,
                        vendors_bank_account, notes, receipt_url, receipt_name, purchaser_user_id, approval_status, payment_state, quantity)
  VALUES ('labor_payment', concat_ws(' · ', v_what, v_code), v_amount, v_date, v_project, expense_category_named('Labor'),
          CASE WHEN NOT v_mine THEN v_vendor END,
          CASE WHEN v_mine THEN v_back_name WHEN v_vendor IS NOT NULL THEN v_who ELSE v_name END,
          CASE WHEN v_mine THEN v_back ELSE v_staff END,
          CASE WHEN NOT v_mine THEN NULLIF(btrim(p->>'account'), '') END, NULLIF(btrim(p->>'notes'), ''), NULLIF(p->>'receipt_url', ''), NULLIF(p->>'receipt_name', ''),
          auth.uid(), 'pending', 'unpaid', v_qty)
  RETURNING id, expense_code INTO r;
  v_id := r.id;

  INSERT INTO expense_work (expense_id, work_order_id, work_order_item_id, basis, work, quantity, unit, days, people, from_date, to_date, rate,
                            worker_staff_id, worker_name, mark_done, finish_job, raised_from, raised_reason, job_made)
  VALUES (v_id, (v_job->>'work_order_id')::uuid, (v_job->>'item_id')::uuid, v_basis, v_work, v_qty, v_unit, v_days, v_people,
          NULLIF(p->>'from_date', '')::date, NULLIF(p->>'to_date', '')::date, v_rate, v_staff, v_who,
          COALESCE((p->>'mark_done')::boolean, false) AND v_job->>'item_id' IS NOT NULL AND v_qty IS NOT NULL,
          COALESCE((p->>'finish_job')::boolean, false) AND v_job->>'work_order_id' IS NOT NULL AND can_make_job_orders(v_project),
          (v_job->>'raised_from')::numeric, v_job->>'raised_reason', COALESCE((v_job->>'made')::boolean, false));

  -- Who the money goes to: not the worker when someone is being paid back.
  IF v_staff IS NOT NULL AND NOT v_mine THEN
    INSERT INTO labor_expense_workers (expense_id, staff_id, days_worked, day_rate, subtotal, gang_size)
    VALUES (v_id, v_staff, COALESCE(v_days, v_qty, 1), COALESCE(v_rate, v_amount), v_amount, COALESCE(v_people, 1));
  END IF;

  IF v_job->>'work_order_id' IS NULL AND NOT v_internal THEN PERFORM ask_for_job(v_id); END IF;
  RETURN jsonb_build_object('id', v_id, 'code', r.expense_code, 'amount', v_amount, 'job', v_code,
    'waits_for_job', v_job->>'work_order_id' IS NULL AND NOT v_internal,
    'manager', (SELECT s.employee_name FROM projects x JOIN staff s ON s.id = x.project_manager_id WHERE x.id = v_project));
END $$;
REVOKE ALL ON FUNCTION public.pay_for_work(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_for_work(jsonb) TO authenticated;

-- The project manager answers which job a payment was for.
CREATE OR REPLACE FUNCTION public.set_expense_job(p_expense uuid, p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e expenses%ROWTYPE; w expense_work%ROWTYPE; v_job jsonb; v_qty numeric; v_unit text; v_code text;
BEGIN
  SELECT * INTO e FROM expenses WHERE id = p_expense;
  SELECT * INTO w FROM expense_work WHERE expense_id = p_expense FOR UPDATE;
  IF e.id IS NULL OR w.expense_id IS NULL THEN RAISE EXCEPTION 'This is not a payment for work'; END IF;
  IF NOT can_make_job_orders(e.project_id) THEN RAISE EXCEPTION 'The project manager or operations says which job this was for'; END IF;
  IF w.job_updated_at IS NOT NULL THEN RAISE EXCEPTION 'The job order was already updated from this payment'; END IF;
  v_qty := COALESCE(w.quantity, NULLIF(p->>'quantity', '')::numeric);
  v_unit := COALESCE(w.unit, NULLIF(btrim(p->>'unit'), ''));
  v_job := expense_work_job(e.project_id, p || jsonb_build_object('unit', v_unit), v_qty, w.worker_staff_id, p_expense);
  IF v_job->>'work_order_id' IS NULL THEN RAISE EXCEPTION 'Pick the job order, or make one'; END IF;
  UPDATE expense_work SET work_order_id = (v_job->>'work_order_id')::uuid, work_order_item_id = (v_job->>'item_id')::uuid,
         quantity = v_qty, unit = v_unit, basis = COALESCE(basis, CASE WHEN v_qty IS NOT NULL THEN 'per_volume' ELSE 'fixed_price' END),
         rate = COALESCE(rate, CASE WHEN v_qty > 0 THEN round(e.amount_etb / v_qty, 2) END),
         mark_done = COALESCE((p->>'mark_done')::boolean, mark_done) AND v_job->>'item_id' IS NOT NULL AND v_qty IS NOT NULL,
         raised_from = COALESCE((v_job->>'raised_from')::numeric, raised_from), raised_reason = COALESCE(v_job->>'raised_reason', raised_reason),
         job_made = COALESCE((v_job->>'made')::boolean, false)
   WHERE expense_id = p_expense;
  SELECT code INTO v_code FROM work_orders WHERE id = (v_job->>'work_order_id')::uuid;
  IF e.approval_status::text = 'finance_approved' THEN PERFORM apply_expense_work(p_expense); END IF;
  RETURN jsonb_build_object('job', v_code);
END $$;
REVOKE ALL ON FUNCTION public.set_expense_job(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_expense_job(uuid, jsonb) TO authenticated;

-- Approved: the job's progress moves up to what has been paid for, and the job
-- closes if that was asked. Progress already recorded beyond it is kept.
CREATE OR REPLACE FUNCTION public.apply_expense_work(p_expense uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE w expense_work%ROWTYPE; v_paid numeric;
BEGIN
  SELECT * INTO w FROM expense_work WHERE expense_id = p_expense;
  IF w.expense_id IS NULL OR w.work_order_id IS NULL OR w.job_updated_at IS NOT NULL THEN RETURN; END IF;
  IF w.mark_done AND w.work_order_item_id IS NOT NULL THEN
    BEGIN
      v_paid := GREATEST(item_paid_quantity(w.work_order_item_id, p_expense, true) + w.quantity, 0);
      UPDATE work_order_items SET done_quantity = GREATEST(done_quantity, v_paid), updated_at = now()
       WHERE id = w.work_order_item_id AND done_quantity < v_paid;
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'job progress from payment %: %', p_expense, SQLERRM;
    END;
  END IF;
  IF w.finish_job THEN
    BEGIN
      UPDATE work_orders SET status = 'completed', current_progress_pct = 100 WHERE id = w.work_order_id AND status IN ('requested', 'in_progress');
    EXCEPTION WHEN OTHERS THEN RAISE WARNING 'closing job from payment %: %', p_expense, SQLERRM;
    END;
  END IF;
  UPDATE expense_work SET job_updated_at = now() WHERE expense_id = p_expense AND (mark_done OR finish_job);
END $$;
REVOKE ALL ON FUNCTION public.apply_expense_work(uuid) FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.trg_expense_work_approval() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.approval_status::text <> 'finance_approved' OR OLD.approval_status::text = 'finance_approved' THEN RETURN NEW; END IF;
  IF TG_WHEN = 'BEFORE' THEN
    IF EXISTS (SELECT 1 FROM expense_work w JOIN projects p ON p.id = NEW.project_id
                WHERE w.expense_id = NEW.id AND w.work_order_id IS NULL AND NOT w.moved AND NOT p.is_internal) THEN
      RAISE EXCEPTION '% has no job order yet. The project manager was asked which job it was for; approve it once they answer', COALESCE(NEW.expense_code, 'This payment');
    END IF;
    RETURN NEW;
  END IF;
  PERFORM apply_expense_work(NEW.id);
  RETURN NULL;
END $$;
DROP TRIGGER IF EXISTS trg_expense_work_needs_job ON public.expenses;
CREATE TRIGGER trg_expense_work_needs_job BEFORE UPDATE OF approval_status ON public.expenses FOR EACH ROW EXECUTE FUNCTION trg_expense_work_approval();
DROP TRIGGER IF EXISTS trg_zz_expense_work_apply ON public.expenses;
CREATE TRIGGER trg_zz_expense_work_apply AFTER UPDATE OF approval_status ON public.expenses FOR EACH ROW EXECUTE FUNCTION trg_expense_work_approval();

-- What was paid straight on a job order (the job page shows it with its labour).
CREATE OR REPLACE FUNCTION public.work_order_payments(p_wo uuid)
RETURNS TABLE (expense_id uuid, code text, paid_on date, who text, work text, part text, basis text, quantity numeric, unit text, days numeric, people int,
               rate numeric, amount numeric, approval_status text, payment_state text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT e.id, e.expense_code, e.date, w.worker_name, w.work, i.description, w.basis, w.quantity, w.unit, w.days, w.people,
         CASE WHEN can_see_job_costs() THEN w.rate END, CASE WHEN can_see_job_costs() THEN e.amount_etb END, e.approval_status::text, e.payment_state
    FROM expense_work w JOIN expenses e ON e.id = w.expense_id LEFT JOIN work_order_items i ON i.id = w.work_order_item_id
   WHERE w.work_order_id = p_wo AND NOT COALESCE(e.is_archived, false) AND (can_run_work_order(p_wo) OR can_see_job_costs())
   ORDER BY e.date DESC, e.created_at DESC
$$;
REVOKE ALL ON FUNCTION public.work_order_payments(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.work_order_payments(uuid) TO authenticated;

-- ── Travel ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.pay_for_travel(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_kind text := COALESCE(NULLIF(p->>'kind', ''), 'flight'); v_who text := NULLIF(btrim(p->>'travellers'), ''); v_from text := NULLIF(btrim(p->>'from_place'), '');
  v_to text := NULLIF(btrim(p->>'to_place'), ''); v_leaves date := NULLIF(p->>'leaves_on', '')::date; v_back date := NULLIF(p->>'returns_on', '')::date;
  v_project uuid := NULLIF(p->>'project_id', '')::uuid; v_amount numeric := NULLIF(p->>'amount', '')::numeric; r record;
  v_staff uuid := NULLIF(p->>'staff_id', '')::uuid; v_vendor uuid := NULLIF(p->>'vendor_id', '')::uuid; v_name text := NULLIF(btrim(p->>'payee_name'), '');
  v_mine boolean := COALESCE((p->>'paid_by_me')::boolean, false);
BEGIN
  IF get_user_role() IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF v_who IS NULL THEN RAISE EXCEPTION 'Who is travelling?'; END IF;
  IF v_to IS NULL THEN RAISE EXCEPTION 'Where to?'; END IF;
  IF v_leaves IS NULL THEN RAISE EXCEPTION 'When does it leave?'; END IF;
  IF v_back < v_leaves THEN RAISE EXCEPTION 'The return is before the trip out'; END IF;
  IF COALESCE(v_amount, 0) <= 0 THEN RAISE EXCEPTION 'Enter the amount'; END IF;
  IF v_project IS NULL THEN RAISE EXCEPTION 'Pick the project the trip is for'; END IF;
  IF v_mine THEN
    v_vendor := NULL; v_staff := current_staff_id(); v_name := CASE WHEN v_staff IS NULL THEN (SELECT full_name FROM user_profiles WHERE id = auth.uid()) END;
  ELSIF v_staff IS NULL AND v_vendor IS NULL AND v_name IS NULL THEN RAISE EXCEPTION 'Who sold the ticket?'; END IF;
  INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, category_id, vendor_id, vendors_name, paid_to_staff_id,
                        notes, receipt_url, receipt_name, vat_included, purchaser_user_id, approval_status, payment_state)
  VALUES ('transportation',
          concat_ws(' · ', CASE v_kind WHEN 'flight' THEN 'Flight' WHEN 'bus' THEN 'Bus' WHEN 'hotel' THEN 'Hotel' ELSE 'Travel' END
                    || CASE WHEN v_from IS NOT NULL THEN ' ' || v_from || ' to ' || v_to ELSE ' ' || v_to END, v_who, to_char(v_leaves, 'DD Mon YYYY')),
          v_amount, COALESCE(NULLIF(p->>'date', '')::date, addis_today()), v_project, expense_category_named('Transportation'),
          v_vendor, COALESCE((SELECT vendor_name FROM vendors WHERE id = v_vendor), v_name), v_staff, NULLIF(btrim(p->>'notes'), ''),
          NULLIF(p->>'receipt_url', ''), NULLIF(p->>'receipt_name', ''), (p->>'vat_included')::boolean, auth.uid(), 'pending', 'unpaid')
  RETURNING id, expense_code INTO r;
  INSERT INTO expense_travel (expense_id, kind, travellers, from_place, to_place, leaves_on, returns_on, ticket_no, purpose)
  VALUES (r.id, v_kind, v_who, v_from, v_to, v_leaves, v_back, NULLIF(btrim(p->>'ticket_no'), ''), NULLIF(btrim(p->>'purpose'), ''));
  RETURN jsonb_build_object('id', r.id, 'code', r.expense_code);
END $$;
REVOKE ALL ON FUNCTION public.pay_for_travel(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.pay_for_travel(jsonb) TO authenticated;

-- ── Personal money ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.record_personal(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_case text := p->>'case'; v_what text := NULLIF(btrim(p->>'what'), ''); v_amount numeric := NULLIF(p->>'amount', '')::numeric;
  v_date date := COALESCE(NULLIF(p->>'date', '')::date, addis_today()); v_role text := get_user_role()::text; v_me uuid := current_staff_id();
  v_staff uuid := NULLIF(p->>'staff_id', '')::uuid; v_owner uuid := NULLIF(p->>'owner_id', '')::uuid; v_owner_name text;
  v_project uuid := NULLIF(p->>'project_id', '')::uuid; v_overhead boolean := COALESCE((p->>'is_overhead')::boolean, false); r record; v_id uuid;
BEGIN
  IF v_role IS NULL THEN RAISE EXCEPTION 'Not signed in'; END IF;
  IF v_what IS NULL OR length(v_what) < 4 THEN RAISE EXCEPTION 'Say what it was for'; END IF;
  IF COALESCE(v_amount, 0) <= 0 THEN RAISE EXCEPTION 'Enter the amount'; END IF;

  IF v_case = 'pay_back' THEN
    IF v_project IS NULL AND NOT v_overhead THEN RAISE EXCEPTION 'Pick the project it was for, or company overhead'; END IF;
    IF NULLIF(p->>'receipt_url', '') IS NULL AND NULLIF(btrim(p->>'no_receipt_why'), '') IS NULL THEN RAISE EXCEPTION 'Add a photo of the receipt, or say why there is none'; END IF;
    -- Finance can enter it for someone else; everyone else is paid back themselves.
    IF v_staff IS NOT NULL AND v_staff IS DISTINCT FROM v_me AND v_role NOT IN ('admin', 'finance') THEN RAISE EXCEPTION 'You can only ask for your own money back'; END IF;
    v_staff := COALESCE(v_staff, v_me);
    INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, is_overhead, category_id, paid_to_staff_id, vendors_name,
                          receipt_url, receipt_name, receipt_available, vat_included, receipt_is_vat, purchaser_user_id, plain_reason, notes, approval_status, payment_state)
    VALUES ('general', v_what, v_amount, v_date, v_project, v_overhead, NULLIF(p->>'category_id', '')::uuid, v_staff,
            CASE WHEN v_staff IS NULL THEN (SELECT full_name FROM user_profiles WHERE id = auth.uid()) END,
            NULLIF(p->>'receipt_url', ''), NULLIF(p->>'receipt_name', ''), CASE WHEN NULLIF(p->>'receipt_url', '') IS NULL THEN 'No' ELSE 'Yes' END,
            (p->>'vat_included')::boolean, CASE WHEN NULLIF(p->>'receipt_url', '') IS NOT NULL THEN (p->>'vat_included')::boolean END,
            auth.uid(), 'Paying someone back',
            concat_ws(E'\n', 'They paid for this themselves and are paid back.', 'No receipt: ' || NULLIF(btrim(p->>'no_receipt_why'), '')), 'pending', 'unpaid')
    RETURNING id, expense_code INTO r;
    RETURN jsonb_build_object('id', r.id, 'code', r.expense_code);

  ELSIF v_case = 'owner' THEN
    IF NOT sees_owner_drawings() THEN RAISE EXCEPTION 'Only the owners and finance record an owner''s withdrawal'; END IF;
    SELECT full_name INTO v_owner_name FROM user_profiles WHERE id = v_owner AND role::text IN ('admin', 'executive');
    IF v_owner_name IS NULL THEN RAISE EXCEPTION 'Which owner is it for?'; END IF;
    IF owner_drawings_bucket() IS NULL THEN RAISE EXCEPTION 'There is no Owner drawings bucket to put it in'; END IF;
    INSERT INTO expenses (expense_type, item_service_description, amount_etb, date, project_id, category_id, vendor_id, vendors_name,
                          receipt_url, receipt_name, purchaser_user_id, approval_status, payment_state)
    VALUES ('general', v_owner_name || ': ' || v_what, v_amount, v_date, owner_drawings_bucket(), expense_category_named('Personal withdraws'),
            NULLIF(p->>'vendor_id', '')::uuid,
            COALESCE((SELECT vendor_name FROM vendors WHERE id = NULLIF(p->>'vendor_id', '')::uuid), NULLIF(btrim(p->>'payee_name'), ''), v_owner_name),
            NULLIF(p->>'receipt_url', ''), NULLIF(p->>'receipt_name', ''), auth.uid(), 'pending', 'unpaid')
    RETURNING id, expense_code INTO r;
    RETURN jsonb_build_object('id', r.id, 'code', r.expense_code);

  ELSIF v_case = 'staff' THEN
    v_staff := COALESCE(v_staff, v_me);
    IF v_staff IS NULL THEN RAISE EXCEPTION 'Whose expense is it?'; END IF;
    IF v_staff IS DISTINCT FROM v_me AND v_role NOT IN ('admin', 'finance', 'hr_officer') THEN RAISE EXCEPTION 'You can only ask for yourself. Finance and HR can enter it for someone else'; END IF;
    IF (SELECT employment_type FROM staff WHERE id = v_staff) = 'tier_2_casual' THEN RAISE EXCEPTION 'Casual workers have no salary to take it from. Finance takes it from their labour pay instead'; END IF;
    INSERT INTO cash_advances (amount_advanced, date_given, notes, staff_id, approval_status) VALUES (v_amount, v_date, 'Own expense: ' || v_what, v_staff, 'pending')
    RETURNING id INTO v_id;
    PERFORM notify(notify_role_users(ARRAY['admin', 'executive']), 'advance.requested', 'An advance to approve',
      concat_ws(' · ', (SELECT employee_name FROM staff WHERE id = v_staff), notify_etb(v_amount), notify_short(v_what, 80)) || '. It is taken back from their salary.',
      '/cash-advances', 'cash_advance', v_id, NULL, 'advance.requested:' || v_id);
    RETURN jsonb_build_object('advance_id', v_id);
  END IF;
  RAISE EXCEPTION 'Say whose money it is';
END $$;
REVOKE ALL ON FUNCTION public.record_personal(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_personal(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.company_owners() RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT u.id, u.full_name FROM user_profiles u WHERE u.role::text IN ('admin', 'executive') AND u.account_status = 'active' AND sees_owner_drawings() ORDER BY u.full_name
$$;
REVOKE ALL ON FUNCTION public.company_owners() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.company_owners() TO authenticated;

-- ── Finance: old ones in the wrong place ─────────────────────────────
CREATE OR REPLACE FUNCTION public.expenses_in_wrong_place(p_days int DEFAULT 180) RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'finance', 'executive'), false) THEN RAISE EXCEPTION 'Finance sorts these'; END IF;
  RETURN COALESCE((
    WITH g AS (
      SELECT e.*, expense_reads_like(e.item_service_description, e.category_id) AS kind,
             btrim(COALESCE(s.employee_name, v.vendor_name, e.vendors_name)) AS payee, btrim(p.project_name) AS proj, p.is_internal
        FROM expenses e LEFT JOIN staff s ON s.id = e.paid_to_staff_id LEFT JOIN vendors v ON v.id = e.vendor_id LEFT JOIN projects p ON p.id = e.project_id
       WHERE e.expense_type = 'general' AND NOT COALESCE(e.is_archived, false) AND e.split_parent_id IS NULL
         AND e.approval_status::text <> 'rejected' AND e.date >= addis_today() - p_days
         AND e.plain_reason IS NULL
    )
    SELECT jsonb_agg(jsonb_build_object('id', g.id, 'code', g.expense_code, 'date', g.date, 'what', g.item_service_description, 'kind', g.kind,
        'payee', g.payee, 'project_id', g.project_id, 'project', g.proj, 'internal', COALESCE(g.is_internal, false), 'amount', g.amount_etb,
        'approval', g.approval_status, 'payment', g.payment_state, 'has_receipt', g.receipt_url IS NOT NULL,
        'can_ask', g.purchaser_user_id IS NOT NULL AND g.approval_status::text IN ('pending', 'manager_approved'),
        'worker', (SELECT x.employment_type FROM staff x WHERE lower(btrim(x.employee_name)) = lower(g.payee) ORDER BY x.status = 'active' DESC LIMIT 1),
        -- The same person and amount on another expense, whatever the dates.
        'twin', (SELECT o.expense_code FROM g o WHERE o.id <> g.id AND o.amount_etb = g.amount_etb AND lower(o.payee) = lower(g.payee)
                   AND lower(btrim(o.item_service_description)) = lower(btrim(g.item_service_description)) LIMIT 1),
        -- One short word tells nobody what was done.
        'unclear', length(regexp_replace(COALESCE(g.item_service_description, ''), '\s', '', 'g')) <= 5 OR btrim(g.item_service_description) !~ '[aeiouAEIOU]')
      ORDER BY (g.payment_state = 'paid'), g.amount_etb DESC)
      FROM g WHERE g.kind IN ('labour', 'transport') OR (g.kind = 'personal' AND g.project_id IS DISTINCT FROM owner_drawings_bucket())), '[]'::jsonb);
END $$;
REVOKE ALL ON FUNCTION public.expenses_in_wrong_place(int) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expenses_in_wrong_place(int) TO authenticated;

CREATE OR REPLACE FUNCTION public.expense_reroute(p_expense uuid, p_to text, p_note text DEFAULT NULL) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE e expenses%ROWTYPE; v_note text := NULLIF(btrim(p_note), ''); v_asked boolean := false; v_worker uuid; v_who text; v_unpaid boolean; v_internal boolean;
BEGIN
  IF NOT COALESCE(get_user_role()::text IN ('admin', 'finance'), false) THEN RAISE EXCEPTION 'Finance sorts these'; END IF;
  SELECT * INTO e FROM expenses WHERE id = p_expense FOR UPDATE;
  IF e.id IS NULL THEN RAISE EXCEPTION 'Expense not found'; END IF;
  IF e.expense_type::text <> 'general' THEN RAISE EXCEPTION '% is already filed as something else', e.expense_code; END IF;
  v_unpaid := COALESCE(e.payment_state, 'unpaid') IN ('unpaid', 'approved_to_pay');
  SELECT is_internal INTO v_internal FROM projects WHERE id = e.project_id;
  -- Labour is owed on its own account; parts already paid cleared the other one.
  IF p_to = 'labour' AND COALESCE(e.in_parts, false) AND e.paid_to_date_etb > 0 THEN RAISE EXCEPTION '% was paid in parts, so it can''t move to labour. Keep it plain and write why', e.expense_code; END IF;

  -- Written first: the ledger reads it while the expense moves (see sync_expense_accrual).
  INSERT INTO expense_moves (expense_id, moved_to, from_type, from_category_id, from_project_id, note, moved_by_name)
  VALUES (p_expense, p_to, e.expense_type::text, e.category_id, e.project_id, v_note, (SELECT full_name FROM user_profiles WHERE id = auth.uid()));

  IF p_to = 'labour' THEN
    v_who := COALESCE((SELECT employee_name FROM staff WHERE id = e.paid_to_staff_id), (SELECT vendor_name FROM vendors WHERE id = e.vendor_id), e.vendors_name);
    SELECT id INTO v_worker FROM staff WHERE lower(btrim(employee_name)) = lower(btrim(v_who)) ORDER BY id = e.paid_to_staff_id DESC, status = 'active' DESC LIMIT 1;
    UPDATE expenses SET expense_type = 'labor_payment', category_id = expense_category_named('Labor') WHERE id = p_expense;
    INSERT INTO expense_work (expense_id, work, worker_staff_id, worker_name, moved)
    VALUES (p_expense, e.item_service_description, v_worker, v_who, true) ON CONFLICT (expense_id) DO NOTHING;
    -- Only money that hasn't gone out: the project manager says which job.
    IF v_unpaid AND e.project_id IS NOT NULL AND NOT COALESCE(v_internal, false) THEN PERFORM ask_for_job(p_expense); v_asked := true; END IF;
  ELSIF p_to = 'transport' THEN
    UPDATE expenses SET expense_type = 'transportation', category_id = expense_category_named('Transportation') WHERE id = p_expense;
  ELSIF p_to = 'owner' THEN
    UPDATE expenses SET project_id = owner_drawings_bucket(), is_overhead = false, category_id = expense_category_named('Personal withdraws') WHERE id = p_expense;
  ELSIF p_to = 'plain' THEN
    IF v_note IS NULL OR length(v_note) < 5 THEN RAISE EXCEPTION 'Write why it stays a plain expense'; END IF;
    UPDATE expenses SET plain_reason = v_note WHERE id = p_expense;
  ELSE RAISE EXCEPTION 'Say where it belongs'; END IF;

  RETURN jsonb_build_object('asked_manager', v_asked);
END $$;
REVOKE ALL ON FUNCTION public.expense_reroute(uuid, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.expense_reroute(uuid, text, text) TO authenticated;

-- A paid bill moved to labour: its cost moves to Labor, but it stays owed on the
-- account its payment already cleared (accounts payable), or the books would show
-- wages owed that were paid. Same function as before otherwise.
CREATE OR REPLACE FUNCTION public.sync_expense_accrual(p_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE
  e        expenses%ROWTYPE;
  v_lines  jsonb := '[]'::jsonb;
  v_cost   uuid;
  v_pay    uuid;
  v_accrued boolean;
  v_receipt boolean;
BEGIN
  SELECT * INTO e FROM expenses WHERE id = p_id;
  v_accrued := EXISTS (SELECT 1 FROM journal_entries WHERE source_table = 'expense_accrual' AND source_id = p_id);
  IF NOT v_accrued AND EXISTS (SELECT 1 FROM journal_entries WHERE source_table = 'expenses' AND source_id = p_id) THEN
    RETURN;
  END IF;
  v_receipt := e.id IS NOT NULL AND e.expense_type = 'purchase_order' AND e.sourcing_bundle_id IS NOT NULL;
  IF e.id IS NOT NULL
     AND e.approval_status::text = 'finance_approved'
     AND NOT COALESCE(e.is_archived, false)
     AND COALESCE(e.payment_state, '') <> 'void'
     AND e.expense_type IS DISTINCT FROM 'vrf' AND e.vendor_receipt_facilitation_id IS NULL
     AND COALESCE(e.amount_etb, 0) > 0
     AND in_current_fy(e.date)
     AND (v_accrued OR v_receipt OR COALESCE(e.payment_state, '') <> 'advance')
  THEN
    v_cost := CASE WHEN v_receipt THEN coa_id('purchases_in_transit') ELSE expense_cost_account(p_id) END;
    -- Moved after it was paid (618): it stays owed on the account its payment cleared.
    v_pay  := CASE WHEN EXISTS (SELECT 1 FROM expense_moves m WHERE m.expense_id = p_id) THEN
                (SELECT l.account_id FROM journal_entries j JOIN journal_lines l ON l.journal_entry_id = j.id
                  WHERE j.source_table = 'expenses' AND j.source_id = p_id AND l.account_id IN (coa_id('ap'), coa_id('wages_payable'))
                  GROUP BY l.account_id HAVING sum(l.debit - l.credit) > 0 ORDER BY sum(l.debit - l.credit) DESC LIMIT 1) END;
    v_pay  := COALESCE(v_pay, expense_payable_account(e.expense_type));
    IF v_cost IS NULL THEN
      PERFORM log_posting_failure('expenses', p_id, format('Cannot record the bill: its General Ledger (category %s) has no account in the chart', e.category_id));
      RETURN;
    END IF;
    v_lines := expense_cost_lines(e, v_cost, e.amount_etb,
                 CASE WHEN v_receipt THEN 'Billed, awaiting delivery: ' ELSE '' END || COALESCE(e.item_service_description, ''))
      || jsonb_build_array(ledger_line(v_pay, -e.amount_etb,
                  'Owed' || COALESCE(' to ' || COALESCE(ledger_party_name('vendor', e.vendor_id), ledger_party_name('staff', e.paid_to_staff_id), e.vendors_name), ''),
                  e.project_id, e.vendor_id, NULL, e.paid_to_staff_id));
  END IF;
  PERFORM ledger_sync('expense_accrual', p_id, COALESCE(e.date, CURRENT_DATE),
                      'Bill approved: ' || COALESCE(e.expense_code, p_id::text), v_lines);
  IF v_receipt THEN PERFORM sync_bundle_receipt_cost(e.sourcing_bundle_id); END IF;
EXCEPTION WHEN OTHERS THEN
  PERFORM log_posting_failure('expenses', p_id, 'Recording the bill: ' || SQLERRM);
END $function$;
