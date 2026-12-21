-- 617: Maintenance — looking after our own places and machines, by trade.
--
-- (Applied to the database under the name 616_maintenance; renumbered here because 616 was taken.)
--
-- What the data showed (Dec 2026): two electricians on staff, neither on
-- any work order, crew, job day or workshop day sheet; work orders are all
-- project work (site or workshop fabrication); the only maintenance in the
-- system is for vehicles; the asset register holds one vehicle and no
-- machines. So the upkeep of the workshops (wiring, the CNC, the compressor,
-- the generator) was nowhere: not who did it, not what it cost, not how long
-- a machine stood still.
--
-- Now a section of its own, for every trade (electrical first):
--   1. Machines: a light list per place (optionally linked to the asset register).
--   2. Jobs: anyone reports a fault from their phone (photo, place, machine,
--      "it stops work"). It goes to the trade's person, urgent first; a
--      machine that stops work is down until it runs again, and the downtime
--      is counted. The job keeps who worked on it and for how long, the
--      materials from the store or bought, and what was found and fixed.
--   3. Planned checks: a short list that repeats (weekly boards and earthing,
--      monthly generator...). Ticking it off moves it to its next date; a
--      line that fails becomes a repair job.
--   4. Costs: hours × the person's day cost (as 605) and materials, against
--      a cost bucket (Workshop Maintenance unless the job says otherwise),
--      seen only by those who see job costs.
--   5. A morning list to each trade person: checks due and their open jobs;
--      managers hear about urgent faults straight away.

-- ═══ Who ═════════════════════════════════════════════════════════════════
-- Runs maintenance: admin, executive, operations, and whoever fills the
-- workshop day sheet (the workshop's managers).
CREATE OR REPLACE FUNCTION public.maint_is_manager()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(get_user_role()::text IN ('admin', 'executive', 'operations_manager'), false)
      OR is_ops_manager() OR can_fill_workshop_sheet()
$$;
GRANT EXECUTE ON FUNCTION public.maint_is_manager() TO authenticated;

CREATE OR REPLACE FUNCTION public.maint_trades()
RETURNS text[] LANGUAGE sql IMMUTABLE AS $$
  SELECT ARRAY['electrical', 'mechanical', 'plumbing', 'carpentry', 'building', 'other']
$$;

-- The people for each trade (the electrician for electrical...). The first
-- one gets new faults of that trade.
CREATE TABLE IF NOT EXISTS public.maint_trade_people (
  trade text NOT NULL CHECK (trade = ANY (maint_trades())),
  staff_id uuid NOT NULL REFERENCES public.staff(id) ON DELETE CASCADE,
  sort_order int NOT NULL DEFAULT 0,
  PRIMARY KEY (trade, staff_id)
);

-- The places we look after: our properties (workshops, offices), by name only.
CREATE OR REPLACE VIEW public.v_maint_places WITH (security_invoker = off) AS
  SELECT id, property_name AS name, property_type, purpose FROM properties
   WHERE coalesce(status, 'active') NOT IN ('ended', 'terminated', 'inactive');
GRANT SELECT ON public.v_maint_places TO authenticated;

-- ═══ 1. Machines ═════════════════════════════════════════════════════════
CREATE SEQUENCE IF NOT EXISTS public.maint_machine_seq;
CREATE TABLE IF NOT EXISTS public.maint_machines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT ('MC-' || lpad(nextval('public.maint_machine_seq')::text, 3, '0')),
  name text NOT NULL CHECK (btrim(name) <> ''),
  trade text NOT NULL DEFAULT 'electrical' CHECK (trade = ANY (maint_trades())),
  property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL,
  location_note text,
  make text, model text, serial_number text,
  fixed_asset_id uuid REFERENCES public.fixed_assets(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'in_use' CHECK (status IN ('in_use', 'stored', 'retired')),
  notes text,
  photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- ═══ 2. Jobs ═════════════════════════════════════════════════════════════
CREATE SEQUENCE IF NOT EXISTS public.maint_job_seq;
CREATE TABLE IF NOT EXISTS public.maint_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE DEFAULT ('MN-' || lpad(nextval('public.maint_job_seq')::text, 4, '0')),
  kind text NOT NULL DEFAULT 'fault' CHECK (kind IN ('fault', 'check', 'improvement')),
  trade text NOT NULL CHECK (trade = ANY (maint_trades())),
  title text NOT NULL CHECK (btrim(title) <> ''),
  details text,
  property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL,
  machine_id uuid REFERENCES public.maint_machines(id) ON DELETE SET NULL,
  location_note text,
  stops_work boolean NOT NULL DEFAULT false,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('urgent', 'high', 'normal', 'low')),
  status text NOT NULL DEFAULT 'reported' CHECK (status IN ('reported', 'in_progress', 'on_hold', 'done', 'cancelled')),
  assigned_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  reported_by uuid DEFAULT auth.uid(),
  reported_by_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  reported_by_name text,
  reported_at timestamptz NOT NULL DEFAULT now(),
  due_date date,
  started_at timestamptz,
  done_at timestamptz,
  -- A job that stops work: down from when it was reported until it runs again.
  down_from timestamptz,
  back_up_at timestamptz,
  hold_reason text,
  fix_note text,
  cancel_reason text,
  photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  after_photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  check_run_id uuid,
  cost_project_id uuid REFERENCES public.projects(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS maint_jobs_open_idx ON public.maint_jobs(status) WHERE status NOT IN ('done', 'cancelled');
CREATE INDEX IF NOT EXISTS maint_jobs_assigned_idx ON public.maint_jobs(assigned_staff_id);
CREATE INDEX IF NOT EXISTS maint_jobs_machine_idx ON public.maint_jobs(machine_id) WHERE machine_id IS NOT NULL;

-- Who worked on it, which day, how many hours.
CREATE TABLE IF NOT EXISTS public.maint_job_time (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.maint_jobs(id) ON DELETE CASCADE,
  staff_id uuid NOT NULL REFERENCES public.staff(id),
  work_date date NOT NULL,
  hours numeric NOT NULL CHECK (hours > 0 AND hours <= 16),
  note text,
  recorded_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, staff_id, work_date)
);
CREATE INDEX IF NOT EXISTS maint_job_time_staff_idx ON public.maint_job_time(staff_id, work_date);

-- What went into it: from the store (a stock issue) or bought.
CREATE TABLE IF NOT EXISTS public.maint_job_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id uuid NOT NULL REFERENCES public.maint_jobs(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('store', 'bought')),
  stock_issue_id uuid UNIQUE REFERENCES public.stock_issues(id) ON DELETE CASCADE,
  description text NOT NULL,
  quantity numeric,
  unit text,
  amount numeric NOT NULL DEFAULT 0 CHECK (amount >= 0),
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (source = 'bought' OR stock_issue_id IS NOT NULL)
);

-- ═══ 3. Planned checks ═══════════════════════════════════════════════════
CREATE TABLE IF NOT EXISTS public.maint_checks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (btrim(title) <> ''),
  trade text NOT NULL CHECK (trade = ANY (maint_trades())),
  property_id uuid REFERENCES public.properties(id) ON DELETE SET NULL,
  machine_id uuid REFERENCES public.maint_machines(id) ON DELETE SET NULL,
  items text[] NOT NULL CHECK (cardinality(items) > 0),
  every_n int NOT NULL DEFAULT 1 CHECK (every_n BETWEEN 1 AND 365),
  every_unit text NOT NULL DEFAULT 'week' CHECK (every_unit IN ('day', 'week', 'month')),
  assigned_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  next_due date NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.maint_check_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  check_id uuid NOT NULL REFERENCES public.maint_checks(id) ON DELETE CASCADE,
  run_date date NOT NULL,
  done_by_staff_id uuid REFERENCES public.staff(id) ON DELETE SET NULL,
  -- [{item, ok, note}]
  results jsonb NOT NULL,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS maint_check_runs_check_idx ON public.maint_check_runs(check_id, run_date DESC);
DO $$ BEGIN
  ALTER TABLE public.maint_jobs ADD CONSTRAINT maint_jobs_check_run_fk FOREIGN KEY (check_run_id) REFERENCES public.maint_check_runs(id) ON DELETE SET NULL;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ═══ Read rights: everyone signed in reads (no money here); writes go through the functions below.
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['maint_trade_people', 'maint_machines', 'maint_jobs', 'maint_job_time', 'maint_job_materials', 'maint_checks', 'maint_check_runs'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', t || '_read', t);
    EXECUTE format('CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING ((SELECT auth.uid()) IS NOT NULL)', t || '_read', t);
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE ON public.%I FROM anon, authenticated', t);
  END LOOP;
END $$;
-- Amounts paid for bought materials stay with those who see job costs.
REVOKE SELECT ON public.maint_job_materials FROM authenticated;
GRANT SELECT (id, job_id, source, stock_issue_id, description, quantity, unit, created_by, created_at) ON public.maint_job_materials TO authenticated;

DROP TRIGGER IF EXISTS trg_maint_machines_updated ON public.maint_machines;
CREATE TRIGGER trg_maint_machines_updated BEFORE UPDATE ON public.maint_machines FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_maint_jobs_updated ON public.maint_jobs;
CREATE TRIGGER trg_maint_jobs_updated BEFORE UPDATE ON public.maint_jobs FOR EACH ROW EXECUTE FUNCTION set_updated_at();
DROP TRIGGER IF EXISTS trg_maint_checks_updated ON public.maint_checks;
CREATE TRIGGER trg_maint_checks_updated BEFORE UPDATE ON public.maint_checks FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The cost bucket maintenance goes to unless a job says otherwise.
CREATE OR REPLACE FUNCTION public.maint_default_bucket()
RETURNS uuid LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT id FROM projects WHERE is_internal AND btrim(project_name) = 'Workshop Maintenance' ORDER BY created_at LIMIT 1
$$;

-- Can work on this job: a manager, the person on it, or a person of its trade.
CREATE OR REPLACE FUNCTION public.maint_can_work(p_job uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT maint_is_manager() OR EXISTS (
    SELECT 1 FROM maint_jobs j WHERE j.id = p_job AND current_staff_id() IS NOT NULL
       AND (j.assigned_staff_id = current_staff_id()
            OR EXISTS (SELECT 1 FROM maint_trade_people t WHERE t.trade = j.trade AND t.staff_id = current_staff_id())))
$$;
GRANT EXECUTE ON FUNCTION public.maint_can_work(uuid) TO authenticated;

-- ═══ Notifications ═══════════════════════════════════════════════════════
INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order) VALUES
  ('maintenance.reported', 'Maintenance', 'A fault was reported', 'A new maintenance job for you, or an urgent one (it stops work)', 'high', 10),
  ('maintenance.assigned', 'Maintenance', 'A job was given to you', 'A maintenance job was put on you', 'normal', 11),
  ('maintenance.done', 'Maintenance', 'Your report was fixed', 'The fault you reported was marked fixed', 'normal', 12),
  ('maintenance.daily', 'Maintenance', 'Today''s maintenance', 'Morning: checks due and your open maintenance jobs', 'normal', 13)
ON CONFLICT (kind) DO NOTHING;

CREATE OR REPLACE FUNCTION public.maint_managers_users()
RETURNS uuid[] LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT coalesce(array_agg(DISTINCT u.id), '{}') FROM user_profiles u
   WHERE u.account_status = 'active'
     AND (u.role::text IN ('admin', 'operations_manager') OR u.is_operations_manager
          OR EXISTS (SELECT 1 FROM staff s, labour_day_settings ls WHERE s.user_id = u.id AND s.id = ANY (ls.workshop_sheet_staff_ids)))
$$;
REVOKE ALL ON FUNCTION public.maint_managers_users() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.maint_user_of(p_staff uuid)
RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT user_id FROM staff WHERE id = p_staff
$$;
REVOKE ALL ON FUNCTION public.maint_user_of(uuid) FROM public, anon, authenticated;

-- ═══ Reporting a fault ═══════════════════════════════════════════════════
CREATE OR REPLACE FUNCTION public.maint_report(p_title text, p_trade text, p_property uuid DEFAULT NULL, p_machine uuid DEFAULT NULL,
  p_location text DEFAULT NULL, p_details text DEFAULT NULL, p_stops_work boolean DEFAULT false, p_photos jsonb DEFAULT '[]'::jsonb,
  p_kind text DEFAULT 'fault')
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid; v_code text; v_to uuid; v_prop uuid := p_property; v_users uuid[];
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Sign in first'; END IF;
  IF coalesce(btrim(p_title), '') = '' THEN RAISE EXCEPTION 'Say what is wrong'; END IF;
  IF NOT (p_trade = ANY (maint_trades())) THEN RAISE EXCEPTION 'Pick the trade'; END IF;
  IF p_kind NOT IN ('fault', 'improvement') THEN RAISE EXCEPTION 'Unknown kind of job'; END IF;
  IF p_kind = 'improvement' AND NOT maint_is_manager() THEN RAISE EXCEPTION 'Only the workshop''s managers add planned work'; END IF;
  IF p_machine IS NOT NULL AND v_prop IS NULL THEN SELECT property_id INTO v_prop FROM maint_machines WHERE id = p_machine; END IF;
  SELECT staff_id INTO v_to FROM maint_trade_people WHERE trade = p_trade ORDER BY sort_order, staff_id LIMIT 1;

  INSERT INTO maint_jobs (kind, trade, title, details, property_id, machine_id, location_note, stops_work, priority,
                          assigned_staff_id, reported_by_staff_id, reported_by_name, down_from, photos, cost_project_id)
  VALUES (p_kind, p_trade, btrim(p_title), NULLIF(btrim(p_details), ''), v_prop, p_machine, NULLIF(btrim(p_location), ''),
          coalesce(p_stops_work, false), CASE WHEN p_stops_work THEN 'urgent' ELSE 'normal' END,
          v_to, current_staff_id(), coalesce((SELECT employee_name FROM staff WHERE id = current_staff_id()), (SELECT full_name FROM user_profiles WHERE id = auth.uid())),
          CASE WHEN p_stops_work THEN now() END, coalesce(p_photos, '[]'::jsonb), maint_default_bucket())
  RETURNING id, code INTO v_id, v_code;

  -- To the trade's person; urgent ones to the managers as well.
  v_users := array_remove(ARRAY[maint_user_of(v_to)], NULL);
  IF p_stops_work THEN v_users := v_users || maint_managers_users(); END IF;
  IF cardinality(v_users) > 0 THEN
    PERFORM notify(v_users, 'maintenance.reported',
      CASE WHEN p_stops_work THEN 'Stopped: ' ELSE '' END || btrim(p_title),
      concat_ws(' · ', v_code, initcap(p_trade),
        (SELECT name FROM maint_machines WHERE id = p_machine), (SELECT property_name FROM properties WHERE id = v_prop), NULLIF(btrim(p_location), '')),
      '/maintenance/' || v_id, 'maint_job', v_id, CASE WHEN p_stops_work THEN 'high' ELSE 'normal' END, 'maint.reported:' || v_id, '{}'::jsonb, false);
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.maint_report(text, text, uuid, uuid, text, text, boolean, jsonb, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_report(text, text, uuid, uuid, text, text, boolean, jsonb, text) TO authenticated;

-- ═══ Moving a job along ══════════════════════════════════════════════════
-- p_action: assign {staff} · start · hold {reason} · resume · running {} (a
-- stopped machine runs again) · done {fix_note, after_photos} · reopen
-- {reason} · cancel {reason} · edit {title, details, trade, property, machine,
-- location, priority, stops_work, due_date, cost_project}.
CREATE OR REPLACE FUNCTION public.maint_update(p_job uuid, p_action text, p_data jsonb DEFAULT '{}'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE j maint_jobs%ROWTYPE; v_mgr boolean := maint_is_manager(); v_txt text; v_staff uuid;
BEGIN
  SELECT * INTO j FROM maint_jobs WHERE id = p_job FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Maintenance job not found'; END IF;
  v_txt := NULLIF(btrim(p_data->>'reason'), '');

  IF p_action = 'reopen' THEN
    -- The person who reported it can say it is not fixed.
    IF NOT (v_mgr OR maint_can_work(p_job) OR j.reported_by = auth.uid()) THEN RAISE EXCEPTION 'Only the workshop''s managers, the person on it or who reported it can reopen it'; END IF;
    IF j.status <> 'done' THEN RAISE EXCEPTION 'Only a job marked fixed can be reopened'; END IF;
    IF v_txt IS NULL THEN RAISE EXCEPTION 'Say what is still wrong'; END IF;
    UPDATE maint_jobs SET status = 'in_progress', done_at = NULL,
           back_up_at = CASE WHEN stops_work THEN NULL ELSE back_up_at END,
           details = concat_ws(E'\n', details, 'Reopened ' || to_char(addis_today(), 'DD Mon') || ': ' || v_txt)
     WHERE id = p_job;
    IF j.assigned_staff_id IS NOT NULL THEN
      PERFORM notify(array_remove(ARRAY[maint_user_of(j.assigned_staff_id)], NULL), 'maintenance.assigned', 'Not fixed yet: ' || j.title,
        j.code || ' · ' || v_txt, '/maintenance/' || p_job, 'maint_job', p_job, 'high', 'maint.reopen:' || p_job || ':' || now()::text, '{}'::jsonb, false);
    END IF;
    RETURN;
  END IF;

  IF NOT maint_can_work(p_job) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people can change this job'; END IF;
  IF j.status IN ('done', 'cancelled') AND p_action NOT IN ('edit') THEN RAISE EXCEPTION 'This job is closed'; END IF;

  CASE p_action
  WHEN 'assign' THEN
    v_staff := NULLIF(p_data->>'staff', '')::uuid;
    IF NOT v_mgr AND v_staff IS DISTINCT FROM current_staff_id() THEN RAISE EXCEPTION 'Only the workshop''s managers give jobs to others'; END IF;
    UPDATE maint_jobs SET assigned_staff_id = v_staff WHERE id = p_job;
    IF v_staff IS NOT NULL AND v_staff IS DISTINCT FROM current_staff_id() THEN
      PERFORM notify(array_remove(ARRAY[maint_user_of(v_staff)], NULL), 'maintenance.assigned', j.title,
        concat_ws(' · ', j.code, CASE WHEN j.stops_work THEN 'it stops work' END), '/maintenance/' || p_job, 'maint_job', p_job,
        CASE WHEN j.stops_work THEN 'high' ELSE 'normal' END, 'maint.assigned:' || p_job || ':' || v_staff, '{}'::jsonb, false);
    END IF;
  WHEN 'start' THEN
    UPDATE maint_jobs SET status = 'in_progress', started_at = coalesce(started_at, now()), hold_reason = NULL,
           assigned_staff_id = coalesce(assigned_staff_id, current_staff_id())
     WHERE id = p_job;
  WHEN 'hold' THEN
    IF v_txt IS NULL THEN RAISE EXCEPTION 'Say what it is waiting for'; END IF;
    UPDATE maint_jobs SET status = 'on_hold', hold_reason = v_txt WHERE id = p_job;
  WHEN 'resume' THEN
    UPDATE maint_jobs SET status = 'in_progress', hold_reason = NULL, started_at = coalesce(started_at, now()) WHERE id = p_job;
  WHEN 'running' THEN
    IF NOT j.stops_work THEN RAISE EXCEPTION 'This job didn''t stop work'; END IF;
    UPDATE maint_jobs SET back_up_at = coalesce(back_up_at, now()) WHERE id = p_job;
  WHEN 'done' THEN
    IF NULLIF(btrim(p_data->>'fix_note'), '') IS NULL THEN RAISE EXCEPTION 'Say what you found and what you did'; END IF;
    UPDATE maint_jobs SET status = 'done', done_at = now(), started_at = coalesce(started_at, now()), hold_reason = NULL,
           fix_note = btrim(p_data->>'fix_note'),
           after_photos = coalesce(p_data->'after_photos', after_photos),
           back_up_at = CASE WHEN stops_work THEN coalesce(back_up_at, now()) ELSE back_up_at END,
           assigned_staff_id = coalesce(assigned_staff_id, current_staff_id())
     WHERE id = p_job;
    IF j.reported_by IS NOT NULL AND j.reported_by IS DISTINCT FROM auth.uid() THEN
      PERFORM notify(ARRAY[j.reported_by], 'maintenance.done', 'Fixed: ' || j.title,
        j.code || ' · ' || left(btrim(p_data->>'fix_note'), 140) || ' — not right? Open it and say so.',
        '/maintenance/' || p_job, 'maint_job', p_job, 'normal', 'maint.done:' || p_job || ':' || now()::text, '{}'::jsonb, false);
    END IF;
  WHEN 'cancel' THEN
    IF NOT v_mgr AND j.reported_by IS DISTINCT FROM auth.uid() THEN RAISE EXCEPTION 'Only the workshop''s managers cancel a job'; END IF;
    IF v_txt IS NULL THEN RAISE EXCEPTION 'Say why it is cancelled'; END IF;
    IF EXISTS (SELECT 1 FROM maint_job_time WHERE job_id = p_job) OR EXISTS (SELECT 1 FROM maint_job_materials WHERE job_id = p_job) THEN
      RAISE EXCEPTION 'Hours or materials are on this job: close it as done with a note instead';
    END IF;
    UPDATE maint_jobs SET status = 'cancelled', cancel_reason = v_txt, done_at = now(),
           back_up_at = CASE WHEN stops_work THEN coalesce(back_up_at, now()) ELSE back_up_at END
     WHERE id = p_job;
  WHEN 'edit' THEN
    IF NOT v_mgr AND (p_data ? 'priority' OR p_data ? 'cost_project') THEN RAISE EXCEPTION 'Only the workshop''s managers change the priority or the cost bucket'; END IF;
    IF p_data ? 'trade' AND NOT ((p_data->>'trade') = ANY (maint_trades())) THEN RAISE EXCEPTION 'Unknown trade'; END IF;
    IF p_data ? 'cost_project' AND NULLIF(p_data->>'cost_project', '') IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM projects WHERE id = (p_data->>'cost_project')::uuid AND is_internal) THEN
      RAISE EXCEPTION 'Maintenance goes to a cost bucket, not a client job';
    END IF;
    UPDATE maint_jobs SET
      title = CASE WHEN p_data ? 'title' AND btrim(p_data->>'title') <> '' THEN btrim(p_data->>'title') ELSE title END,
      details = CASE WHEN p_data ? 'details' THEN NULLIF(btrim(p_data->>'details'), '') ELSE details END,
      trade = CASE WHEN p_data ? 'trade' THEN p_data->>'trade' ELSE trade END,
      property_id = CASE WHEN p_data ? 'property' THEN NULLIF(p_data->>'property', '')::uuid ELSE property_id END,
      machine_id = CASE WHEN p_data ? 'machine' THEN NULLIF(p_data->>'machine', '')::uuid ELSE machine_id END,
      location_note = CASE WHEN p_data ? 'location' THEN NULLIF(btrim(p_data->>'location'), '') ELSE location_note END,
      priority = CASE WHEN p_data ? 'priority' THEN p_data->>'priority' ELSE priority END,
      due_date = CASE WHEN p_data ? 'due_date' THEN NULLIF(p_data->>'due_date', '')::date ELSE due_date END,
      cost_project_id = CASE WHEN p_data ? 'cost_project' THEN coalesce(NULLIF(p_data->>'cost_project', '')::uuid, maint_default_bucket()) ELSE cost_project_id END,
      stops_work = CASE WHEN p_data ? 'stops_work' THEN (p_data->>'stops_work')::boolean ELSE stops_work END,
      down_from = CASE WHEN p_data ? 'stops_work' AND (p_data->>'stops_work')::boolean THEN coalesce(down_from, reported_at)
                       WHEN p_data ? 'stops_work' THEN NULL ELSE down_from END,
      back_up_at = CASE WHEN p_data ? 'stops_work' AND NOT (p_data->>'stops_work')::boolean THEN NULL ELSE back_up_at END
    WHERE id = p_job;
  ELSE
    RAISE EXCEPTION 'Unknown action %', p_action;
  END CASE;
END $$;
REVOKE ALL ON FUNCTION public.maint_update(uuid, text, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_update(uuid, text, jsonb) TO authenticated;

-- Hours on a job: one line per person per day (0 removes it).
CREATE OR REPLACE FUNCTION public.maint_log_time(p_job uuid, p_staff uuid, p_date date, p_hours numeric, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE j maint_jobs%ROWTYPE;
BEGIN
  SELECT * INTO j FROM maint_jobs WHERE id = p_job;
  IF NOT FOUND THEN RAISE EXCEPTION 'Maintenance job not found'; END IF;
  IF NOT maint_can_work(p_job) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people record hours'; END IF;
  IF NOT maint_is_manager() AND p_staff IS DISTINCT FROM current_staff_id() THEN RAISE EXCEPTION 'Record your own hours; a manager records others'''; END IF;
  IF p_date > addis_today() THEN RAISE EXCEPTION 'That day hasn''t come yet'; END IF;
  IF p_date < j.reported_at::date - 1 THEN RAISE EXCEPTION 'That day is before the job was reported'; END IF;
  IF coalesce(p_hours, 0) <= 0 THEN
    DELETE FROM maint_job_time WHERE job_id = p_job AND staff_id = p_staff AND work_date = p_date;
  ELSE
    INSERT INTO maint_job_time (job_id, staff_id, work_date, hours, note) VALUES (p_job, p_staff, p_date, p_hours, NULLIF(btrim(p_note), ''))
    ON CONFLICT (job_id, staff_id, work_date) DO UPDATE SET hours = EXCLUDED.hours, note = EXCLUDED.note, recorded_by = auth.uid();
  END IF;
END $$;
REVOKE ALL ON FUNCTION public.maint_log_time(uuid, uuid, date, numeric, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_log_time(uuid, uuid, date, numeric, text) TO authenticated;

-- Something bought for the job (cable, a breaker from the shop).
CREATE OR REPLACE FUNCTION public.maint_add_bought(p_job uuid, p_description text, p_quantity numeric, p_unit text, p_amount numeric)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT maint_can_work(p_job) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people add materials'; END IF;
  IF coalesce(btrim(p_description), '') = '' THEN RAISE EXCEPTION 'Say what was bought'; END IF;
  IF coalesce(p_amount, 0) < 0 THEN RAISE EXCEPTION 'The amount can''t be negative'; END IF;
  INSERT INTO maint_job_materials (job_id, source, description, quantity, unit, amount)
  VALUES (p_job, 'bought', btrim(p_description), p_quantity, NULLIF(btrim(p_unit), ''), coalesce(p_amount, 0))
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.maint_add_bought(uuid, text, numeric, text, numeric) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_add_bought(uuid, text, numeric, text, numeric) TO authenticated;

CREATE OR REPLACE FUNCTION public.maint_remove_material(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m maint_job_materials%ROWTYPE;
BEGIN
  SELECT * INTO m FROM maint_job_materials WHERE id = p_id;
  IF NOT FOUND THEN RETURN; END IF;
  IF m.source = 'store' THEN RAISE EXCEPTION 'Stock from the store is returned through the store, not removed here'; END IF;
  IF NOT maint_can_work(m.job_id) THEN RAISE EXCEPTION 'Only the workshop''s managers or the trade''s people change materials'; END IF;
  DELETE FROM maint_job_materials WHERE id = p_id;
END $$;
REVOKE ALL ON FUNCTION public.maint_remove_material(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_remove_material(uuid) TO authenticated;

-- The store gives stock out for a job: an issue to the job's cost bucket, linked to the job.
CREATE OR REPLACE FUNCTION public.maint_issue_stock(p_job uuid, p_lines jsonb, p_issued_to_staff_id uuid DEFAULT NULL, p_notes text DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE j maint_jobs%ROWTYPE; v_n int; v_bucket uuid;
BEGIN
  SELECT * INTO j FROM maint_jobs WHERE id = p_job;
  IF NOT FOUND THEN RAISE EXCEPTION 'Maintenance job not found'; END IF;
  IF j.status = 'cancelled' THEN RAISE EXCEPTION 'This job is cancelled'; END IF;
  v_bucket := coalesce(j.cost_project_id, maint_default_bucket());
  IF v_bucket IS NULL THEN RAISE EXCEPTION 'No cost bucket for maintenance: add one called Workshop Maintenance'; END IF;
  v_n := issue_stock_to_project(v_bucket, p_lines, addis_today(), coalesce(p_issued_to_staff_id, j.assigned_staff_id),
                                concat_ws(' — ', 'For maintenance ' || j.code, NULLIF(btrim(p_notes), '')), false);
  INSERT INTO maint_job_materials (job_id, source, stock_issue_id, description, quantity, unit, amount)
  SELECT p_job, 'store', s.id, i.item_name, s.quantity, i.unit, round(coalesce(s.quantity * s.unit_cost_snapshot, 0), 2)
    FROM stock_issues s JOIN stock_items i ON i.id = s.stock_item_id
   WHERE s.created_at = now() AND s.project_id = v_bucket
     AND s.issued_by_staff_id IS NOT DISTINCT FROM current_staff_id()
     AND NOT EXISTS (SELECT 1 FROM maint_job_materials m WHERE m.stock_issue_id = s.id);
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.maint_issue_stock(uuid, jsonb, uuid, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_issue_stock(uuid, jsonb, uuid, text) TO authenticated;

-- ═══ Machines, checks and trade people (managers) ════════════════════════
CREATE OR REPLACE FUNCTION public.maint_save_machine(p jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid := NULLIF(p->>'id', '')::uuid;
BEGIN
  IF NOT maint_is_manager() THEN RAISE EXCEPTION 'Only the workshop''s managers keep the machine list'; END IF;
  IF coalesce(btrim(p->>'name'), '') = '' THEN RAISE EXCEPTION 'Name the machine'; END IF;
  IF v_id IS NULL THEN
    INSERT INTO maint_machines (name, trade, property_id, location_note, make, model, serial_number, fixed_asset_id, status, notes, photos)
    VALUES (btrim(p->>'name'), coalesce(NULLIF(p->>'trade', ''), 'electrical'), NULLIF(p->>'property', '')::uuid, NULLIF(btrim(p->>'location'), ''),
            NULLIF(btrim(p->>'make'), ''), NULLIF(btrim(p->>'model'), ''), NULLIF(btrim(p->>'serial_number'), ''),
            NULLIF(p->>'fixed_asset', '')::uuid, coalesce(NULLIF(p->>'status', ''), 'in_use'), NULLIF(btrim(p->>'notes'), ''),
            coalesce(p->'photos', '[]'::jsonb))
    RETURNING id INTO v_id;
  ELSE
    UPDATE maint_machines SET name = btrim(p->>'name'), trade = coalesce(NULLIF(p->>'trade', ''), trade),
           property_id = NULLIF(p->>'property', '')::uuid, location_note = NULLIF(btrim(p->>'location'), ''),
           make = NULLIF(btrim(p->>'make'), ''), model = NULLIF(btrim(p->>'model'), ''), serial_number = NULLIF(btrim(p->>'serial_number'), ''),
           fixed_asset_id = NULLIF(p->>'fixed_asset', '')::uuid, status = coalesce(NULLIF(p->>'status', ''), status),
           notes = NULLIF(btrim(p->>'notes'), ''), photos = coalesce(p->'photos', photos)
     WHERE id = v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Machine not found'; END IF;
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.maint_save_machine(jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_save_machine(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.maint_save_check(p jsonb)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid := NULLIF(p->>'id', '')::uuid; v_items text[];
BEGIN
  IF NOT maint_is_manager() THEN RAISE EXCEPTION 'Only the workshop''s managers set planned checks'; END IF;
  IF coalesce(btrim(p->>'title'), '') = '' THEN RAISE EXCEPTION 'Name the check'; END IF;
  SELECT array_agg(btrim(x)) INTO v_items FROM jsonb_array_elements_text(coalesce(p->'items', '[]'::jsonb)) x WHERE btrim(x) <> '';
  IF coalesce(cardinality(v_items), 0) = 0 THEN RAISE EXCEPTION 'Add at least one thing to check'; END IF;
  IF v_id IS NULL THEN
    INSERT INTO maint_checks (title, trade, property_id, machine_id, items, every_n, every_unit, assigned_staff_id, next_due, active)
    VALUES (btrim(p->>'title'), p->>'trade', NULLIF(p->>'property', '')::uuid, NULLIF(p->>'machine', '')::uuid, v_items,
            coalesce(NULLIF(p->>'every_n', '')::int, 1), coalesce(NULLIF(p->>'every_unit', ''), 'week'),
            NULLIF(p->>'staff', '')::uuid, coalesce(NULLIF(p->>'next_due', '')::date, addis_today()), coalesce((p->>'active')::boolean, true))
    RETURNING id INTO v_id;
  ELSE
    UPDATE maint_checks SET title = btrim(p->>'title'), trade = coalesce(p->>'trade', trade),
           property_id = NULLIF(p->>'property', '')::uuid, machine_id = NULLIF(p->>'machine', '')::uuid, items = v_items,
           every_n = coalesce(NULLIF(p->>'every_n', '')::int, every_n), every_unit = coalesce(NULLIF(p->>'every_unit', ''), every_unit),
           assigned_staff_id = NULLIF(p->>'staff', '')::uuid, next_due = coalesce(NULLIF(p->>'next_due', '')::date, next_due),
           active = coalesce((p->>'active')::boolean, active)
     WHERE id = v_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Check not found'; END IF;
  END IF;
  RETURN v_id;
END $$;
REVOKE ALL ON FUNCTION public.maint_save_check(jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_save_check(jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION public.maint_set_trade_people(p_trade text, p_staff uuid[])
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT maint_is_manager() THEN RAISE EXCEPTION 'Only the workshop''s managers say who does each trade'; END IF;
  IF NOT (p_trade = ANY (maint_trades())) THEN RAISE EXCEPTION 'Unknown trade'; END IF;
  DELETE FROM maint_trade_people WHERE trade = p_trade;
  INSERT INTO maint_trade_people (trade, staff_id, sort_order)
  SELECT p_trade, s, o::int FROM unnest(coalesce(p_staff, '{}')) WITH ORDINALITY AS t(s, o) ON CONFLICT DO NOTHING;
END $$;
REVOKE ALL ON FUNCTION public.maint_set_trade_people(text, uuid[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_set_trade_people(text, uuid[]) TO authenticated;

-- Ticking off a planned check: p_results [{item, ok, note}]. Each line not
-- ok becomes a repair job on the person who did the check. The check moves
-- to its next date, counted from the day it was done.
CREATE OR REPLACE FUNCTION public.maint_record_check(p_check uuid, p_results jsonb, p_note text DEFAULT NULL, p_date date DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c maint_checks%ROWTYPE; v_run uuid; v_date date := coalesce(p_date, addis_today()); r record; v_jobs int := 0; v_me uuid := current_staff_id();
BEGIN
  SELECT * INTO c FROM maint_checks WHERE id = p_check;
  IF NOT FOUND THEN RAISE EXCEPTION 'Check not found'; END IF;
  IF NOT (maint_is_manager() OR c.assigned_staff_id = v_me
          OR EXISTS (SELECT 1 FROM maint_trade_people t WHERE t.trade = c.trade AND t.staff_id = v_me)) THEN
    RAISE EXCEPTION 'Only the person on this check, the trade''s people or the workshop''s managers tick it off';
  END IF;
  IF v_date > addis_today() THEN RAISE EXCEPTION 'That day hasn''t come yet'; END IF;
  IF jsonb_typeof(p_results) <> 'array' OR jsonb_array_length(p_results) = 0 THEN RAISE EXCEPTION 'Tick each line'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_results) e WHERE NOT (e ? 'ok')) THEN RAISE EXCEPTION 'Say ok or not for each line'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(p_results) e WHERE NOT (e->>'ok')::boolean AND coalesce(btrim(e->>'note'), '') = '') THEN
    RAISE EXCEPTION 'Say what is wrong for each line that is not ok';
  END IF;

  INSERT INTO maint_check_runs (check_id, run_date, done_by_staff_id, results, note)
  VALUES (p_check, v_date, v_me, p_results, NULLIF(btrim(p_note), '')) RETURNING id INTO v_run;

  FOR r IN SELECT e->>'item' AS item, btrim(e->>'note') AS note, coalesce((e->>'stops')::boolean, false) AS stops
             FROM jsonb_array_elements(p_results) e WHERE NOT (e->>'ok')::boolean LOOP
    INSERT INTO maint_jobs (kind, trade, title, details, property_id, machine_id, stops_work, priority, status, assigned_staff_id,
                            reported_by_staff_id, reported_by_name, down_from, check_run_id, cost_project_id)
    VALUES ('check', c.trade, left(r.item || ': ' || r.note, 200), 'Found on the check "' || c.title || '" of ' || to_char(v_date, 'DD Mon YYYY'),
            c.property_id, c.machine_id, r.stops, CASE WHEN r.stops THEN 'urgent' ELSE 'normal' END, 'reported',
            coalesce(v_me, c.assigned_staff_id), v_me, (SELECT employee_name FROM staff WHERE id = v_me), CASE WHEN r.stops THEN now() END, v_run, maint_default_bucket());
    v_jobs := v_jobs + 1;
  END LOOP;

  UPDATE maint_checks SET next_due = (v_date + (every_n || ' ' || every_unit)::interval)::date WHERE id = p_check;
  RETURN jsonb_build_object('run', v_run, 'jobs', v_jobs, 'next_due', (SELECT next_due FROM maint_checks WHERE id = p_check));
END $$;
REVOKE ALL ON FUNCTION public.maint_record_check(uuid, jsonb, text, date) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_record_check(uuid, jsonb, text, date) TO authenticated;

-- ═══ Views ═══════════════════════════════════════════════════════════════
-- Cost buckets by name (internal projects only).
CREATE OR REPLACE VIEW public.v_maint_buckets WITH (security_invoker = off) AS
  SELECT id, project_name FROM projects WHERE is_internal;
GRANT SELECT ON public.v_maint_buckets TO authenticated;

CREATE OR REPLACE VIEW public.v_maint_jobs WITH (security_invoker = on) AS
SELECT j.id, j.code, j.kind, j.trade, j.title, j.details, j.property_id, pl.name AS place_name, j.location_note,
       j.machine_id, m.code AS machine_code, m.name AS machine_name,
       j.stops_work, j.priority, j.status, j.assigned_staff_id, a.employee_name AS assigned_name,
       j.reported_by, j.reported_by_staff_id, coalesce(j.reported_by_name, r.employee_name) AS reported_by_name, j.reported_at,
       j.due_date, j.started_at, j.done_at, j.down_from, j.back_up_at, j.hold_reason, j.fix_note, j.cancel_reason,
       j.photos, j.after_photos, j.check_run_id, j.cost_project_id, b.project_name AS cost_bucket,
       (j.stops_work AND j.back_up_at IS NULL AND j.status NOT IN ('done', 'cancelled')) AS is_down,
       CASE WHEN j.stops_work AND j.down_from IS NOT NULL
            THEN round((extract(epoch FROM coalesce(j.back_up_at, CASE WHEN j.status IN ('done', 'cancelled') THEN j.done_at END, now()) - j.down_from) / 3600)::numeric, 1) END AS down_hours,
       (SELECT coalesce(sum(t.hours), 0) FROM maint_job_time t WHERE t.job_id = j.id) AS hours,
       (SELECT count(*) FROM maint_job_materials x WHERE x.job_id = j.id) AS material_lines,
       CASE j.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END AS priority_rank,
       (j.status NOT IN ('done', 'cancelled') AND j.due_date < addis_today()) AS overdue,
       j.created_at, j.updated_at
  FROM maint_jobs j
  LEFT JOIN v_maint_places pl ON pl.id = j.property_id
  LEFT JOIN maint_machines m ON m.id = j.machine_id
  LEFT JOIN v_staff_directory a ON a.id = j.assigned_staff_id
  LEFT JOIN v_staff_directory r ON r.id = j.reported_by_staff_id
  LEFT JOIN v_maint_buckets b ON b.id = j.cost_project_id;

GRANT SELECT ON public.v_maint_jobs TO authenticated;

CREATE OR REPLACE VIEW public.v_maint_checks WITH (security_invoker = on) AS
SELECT c.id, c.title, c.trade, c.property_id, pl.name AS place_name, c.machine_id, m.code AS machine_code, m.name AS machine_name,
       c.items, c.every_n, c.every_unit, c.assigned_staff_id, a.employee_name AS assigned_name, c.next_due, c.active,
       (c.next_due - addis_today()) AS days_to_due,
       lr.run_date AS last_run_date, lr.done_by_name AS last_done_by, lr.failed AS last_failed,
       c.created_at, c.updated_at
  FROM maint_checks c
  LEFT JOIN v_maint_places pl ON pl.id = c.property_id
  LEFT JOIN maint_machines m ON m.id = c.machine_id
  LEFT JOIN v_staff_directory a ON a.id = c.assigned_staff_id
  LEFT JOIN LATERAL (
    SELECT r.run_date, d.employee_name AS done_by_name,
           (SELECT count(*) FROM jsonb_array_elements(r.results) e WHERE NOT (e->>'ok')::boolean) AS failed
      FROM maint_check_runs r LEFT JOIN v_staff_directory d ON d.id = r.done_by_staff_id
     WHERE r.check_id = c.id ORDER BY r.run_date DESC, r.created_at DESC LIMIT 1) lr ON true;
GRANT SELECT ON public.v_maint_checks TO authenticated;

CREATE OR REPLACE VIEW public.v_maint_machines WITH (security_invoker = on) AS
SELECT m.id, m.code, m.name, m.trade, m.property_id, pl.name AS place_name, m.location_note, m.make, m.model, m.serial_number,
       m.fixed_asset_id, m.status, m.notes, m.photos,
       EXISTS (SELECT 1 FROM maint_jobs j WHERE j.machine_id = m.id AND j.stops_work AND j.back_up_at IS NULL AND j.status NOT IN ('done', 'cancelled')) AS is_down,
       (SELECT count(*) FROM maint_jobs j WHERE j.machine_id = m.id AND j.status NOT IN ('done', 'cancelled')) AS open_jobs,
       (SELECT count(*) FROM maint_jobs j WHERE j.machine_id = m.id AND j.kind = 'fault' AND j.status <> 'cancelled' AND j.reported_at > now() - interval '12 months') AS faults_12m,
       (SELECT round(coalesce(sum(extract(epoch FROM coalesce(j.back_up_at, now()) - j.down_from)), 0)::numeric / 3600, 1)
          FROM maint_jobs j WHERE j.machine_id = m.id AND j.stops_work AND j.down_from > now() - interval '12 months' AND j.status <> 'cancelled') AS down_hours_12m,
       (SELECT max(j.reported_at) FROM maint_jobs j WHERE j.machine_id = m.id AND j.kind = 'fault') AS last_fault_at,
       (SELECT min(c.next_due) FROM maint_checks c WHERE c.machine_id = m.id AND c.active) AS next_check,
       m.created_at, m.updated_at
  FROM maint_machines m LEFT JOIN v_maint_places pl ON pl.id = m.property_id;
GRANT SELECT ON public.v_maint_machines TO authenticated;

-- ═══ 4. Costs ════════════════════════════════════════════════════════════
-- Per job: hours × the person's day cost / 8, and materials. Only for those
-- who see job costs (others get nothing back).
CREATE OR REPLACE FUNCTION public.maint_job_costs(p_job uuid DEFAULT NULL)
RETURNS TABLE (job_id uuid, labour numeric, materials numeric, total numeric, hours numeric, unpriced_hours numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  WITH t AS (
    SELECT t.job_id, sum(t.hours) AS hours,
           sum(t.hours * staff_day_cost(t.staff_id) / 8) AS labour,
           sum(t.hours) FILTER (WHERE staff_day_cost(t.staff_id) IS NULL) AS unpriced
      FROM maint_job_time t WHERE p_job IS NULL OR t.job_id = p_job GROUP BY t.job_id
  ), m AS (
    SELECT x.job_id, sum(x.amount) AS materials FROM maint_job_materials x WHERE p_job IS NULL OR x.job_id = p_job GROUP BY x.job_id
  )
  SELECT j.id, round(coalesce(t.labour, 0), 2), round(coalesce(m.materials, 0), 2),
         round(coalesce(t.labour, 0) + coalesce(m.materials, 0), 2), coalesce(t.hours, 0), coalesce(t.unpriced, 0)
    FROM maint_jobs j LEFT JOIN t ON t.job_id = j.id LEFT JOIN m ON m.job_id = j.id
   WHERE can_see_job_costs() AND (p_job IS NULL OR j.id = p_job)
$$;
REVOKE ALL ON FUNCTION public.maint_job_costs(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_job_costs(uuid) TO authenticated;

-- Bought materials with their amounts, for those who see costs.
CREATE OR REPLACE FUNCTION public.maint_job_material_lines(p_job uuid)
RETURNS TABLE (id uuid, source text, description text, quantity numeric, unit text, amount numeric, created_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT m.id, m.source, m.description, m.quantity, m.unit, CASE WHEN can_see_job_costs() THEN m.amount END, m.created_at
    FROM maint_job_materials m WHERE m.job_id = p_job ORDER BY m.created_at
$$;
REVOKE ALL ON FUNCTION public.maint_job_material_lines(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_job_material_lines(uuid) TO authenticated;

-- By month, place and trade: what upkeep cost and how long machines stood still.
CREATE OR REPLACE FUNCTION public.maint_cost_by_month(p_months int DEFAULT 6)
RETURNS TABLE (month date, place_name text, trade text, jobs bigint, faults bigint, labour numeric, materials numeric, total numeric, down_hours numeric)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT date_trunc('month', j.reported_at)::date, coalesce(pl.name, 'No place given'), j.trade,
         count(*), count(*) FILTER (WHERE j.kind = 'fault'),
         sum(c.labour), sum(c.materials), sum(c.total),
         round(coalesce(sum(extract(epoch FROM coalesce(j.back_up_at, now()) - j.down_from)) FILTER (WHERE j.stops_work AND j.down_from IS NOT NULL), 0)::numeric / 3600, 1)
    FROM maint_jobs j
    LEFT JOIN v_maint_places pl ON pl.id = j.property_id
    LEFT JOIN maint_job_costs() c ON c.job_id = j.id
   WHERE can_see_job_costs() AND j.status <> 'cancelled'
     AND j.reported_at >= date_trunc('month', now()) - ((greatest(p_months, 1) - 1) || ' months')::interval
   GROUP BY 1, 2, 3 ORDER BY 1 DESC, 2, 3
$$;
REVOKE ALL ON FUNCTION public.maint_cost_by_month(int) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.maint_cost_by_month(int) TO authenticated;

-- ═══ 5. The morning list ═════════════════════════════════════════════════
-- To each trade person and each person on a check or job: checks due today
-- or late, and their open jobs. To managers: faults that stop work and have
-- been open more than a day.
CREATE OR REPLACE FUNCTION public.maint_daily_nudge()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n int := 0; v_day text := to_char(addis_today(), 'YYYY-MM-DD'); v_stuck int;
BEGIN
  IF extract(isodow FROM addis_today()) = 7 THEN RETURN 0; END IF;  -- not on Sundays
  FOR r IN
    WITH people AS (
      SELECT staff_id FROM maint_trade_people
      UNION SELECT assigned_staff_id FROM maint_checks WHERE active AND assigned_staff_id IS NOT NULL
      UNION SELECT assigned_staff_id FROM maint_jobs WHERE status NOT IN ('done', 'cancelled') AND assigned_staff_id IS NOT NULL
    )
    SELECT p.staff_id, s.user_id,
           (SELECT count(*) FROM maint_checks c WHERE c.active AND c.next_due <= addis_today()
               AND (c.assigned_staff_id = p.staff_id OR (c.assigned_staff_id IS NULL AND EXISTS (SELECT 1 FROM maint_trade_people t WHERE t.trade = c.trade AND t.staff_id = p.staff_id)))) AS checks,
           (SELECT count(*) FROM maint_jobs j WHERE j.status NOT IN ('done', 'cancelled') AND j.assigned_staff_id = p.staff_id) AS jobs,
           (SELECT count(*) FROM maint_jobs j WHERE j.status NOT IN ('done', 'cancelled') AND j.assigned_staff_id = p.staff_id AND j.priority = 'urgent') AS urgent
      FROM people p JOIN staff s ON s.id = p.staff_id
     WHERE s.user_id IS NOT NULL
  LOOP
    CONTINUE WHEN r.checks = 0 AND r.jobs = 0;
    v_n := v_n + notify(ARRAY[r.user_id], 'maintenance.daily',
      'Maintenance today: ' || concat_ws(', ',
        CASE WHEN r.checks > 0 THEN r.checks || ' check' || CASE WHEN r.checks = 1 THEN '' ELSE 's' END || ' due' END,
        CASE WHEN r.jobs > 0 THEN r.jobs || ' open job' || CASE WHEN r.jobs = 1 THEN '' ELSE 's' END END),
      CASE WHEN r.urgent > 0 THEN r.urgent || ' stop work: do those first' ELSE 'Open the list to see them' END,
      '/maintenance?tab=mine', NULL, NULL, CASE WHEN r.urgent > 0 THEN 'high' ELSE 'normal' END,
      'maint.daily:' || r.user_id || ':' || v_day, '{}'::jsonb, true);
  END LOOP;

  SELECT count(*) INTO v_stuck FROM maint_jobs WHERE stops_work AND back_up_at IS NULL AND status NOT IN ('done', 'cancelled') AND down_from < now() - interval '24 hours';
  IF v_stuck > 0 THEN
    v_n := v_n + notify(maint_managers_users(), 'maintenance.daily',
      v_stuck || ' machine' || CASE WHEN v_stuck = 1 THEN '' ELSE 's' END || ' or place stopped for over a day',
      'Faults that stop work and are still open', '/maintenance', NULL, NULL, 'high', 'maint.stuck:' || v_day, '{}'::jsonb, true);
  END IF;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION public.maint_daily_nudge() FROM public, anon, authenticated;

DO $$ BEGIN
  PERFORM cron.unschedule('kuncho-maintenance-daily');
EXCEPTION WHEN others THEN NULL; END $$;
-- 07:13 Addis (UTC+3).
SELECT cron.schedule('kuncho-maintenance-daily', '13 4 * * *', 'SELECT public.maint_daily_nudge()');

-- Start the electrical trade with the electricians on staff.
INSERT INTO maint_trade_people (trade, staff_id, sort_order)
SELECT 'electrical', s.id, CASE WHEN s.staff_type = 'Work Shop' THEN 0 ELSE 1 END
  FROM staff s WHERE s.role ILIKE '%electric%' AND coalesce(s.status, 'active') ILIKE 'active%'
ON CONFLICT DO NOTHING;
