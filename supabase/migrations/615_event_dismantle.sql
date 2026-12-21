-- 615: event work plans are dismantled after the event.
--
-- An exhibition stand, an awards stage or a booth is built, lives for the
-- days of the event, and comes down again. A work plan (606/607) marked as an
-- event goes on after QC: Live → Dismantle → Bring back → Back in store.
--
--   workshop_packages.is_event, event_start, event_end, dismantle_date
--                            the event's days; dismantling is on the last
--                            day unless a dismantle day is given
--   workshop_packages.dismantle_work_order_id
--                            the site job order that takes the whole event
--                            down, with its lead and crew (its attendance and
--                            OT go the way of any site job order, 609)
--   work_orders.package_stage 'dismantle'
--                            that order, or one piece's own dismantle order;
--                            'repair' a workshop order repairing a piece that
--                            came back damaged
--   workshop_package_pieces.no_dismantle
--                            it stays: the client keeps it, or it is given away
--   ...returned_at / return_trip_id
--                            back at the workshop, with the trip that brought it
--   ...store_outcome         the store check: reuse, repair or dispose, with a
--                            note (where it is kept, what is broken)
--   nudges                   the PM, the day before the event ends, when no
--                            dismantle crew is set; the stock manager and the
--                            PM, when pieces came back and are not checked
--                            after two days

ALTER TABLE workshop_packages ADD COLUMN IF NOT EXISTS is_event boolean NOT NULL DEFAULT false;
ALTER TABLE workshop_packages ADD COLUMN IF NOT EXISTS event_start date;
ALTER TABLE workshop_packages ADD COLUMN IF NOT EXISTS event_end date;
ALTER TABLE workshop_packages ADD COLUMN IF NOT EXISTS dismantle_date date;
ALTER TABLE workshop_packages ADD COLUMN IF NOT EXISTS dismantle_work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL;
ALTER TABLE workshop_packages DROP CONSTRAINT IF EXISTS workshop_packages_event_days;
ALTER TABLE workshop_packages ADD CONSTRAINT workshop_packages_event_days CHECK (
  (event_start IS NULL OR event_end IS NULL OR event_end >= event_start)
  AND (dismantle_date IS NULL OR event_start IS NULL OR dismantle_date >= event_start));

ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS no_dismantle boolean NOT NULL DEFAULT false;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS returned_at timestamptz;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS returned_by_name text;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS return_trip_id uuid REFERENCES transportation_requests(id) ON DELETE SET NULL;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS store_outcome text CHECK (store_outcome IN ('reuse', 'repair', 'dispose'));
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS store_note text;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS store_checked_at timestamptz;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS store_checked_by_name text;

ALTER TABLE work_orders DROP CONSTRAINT IF EXISTS work_orders_package_stage_check;
ALTER TABLE work_orders ADD CONSTRAINT work_orders_package_stage_check
  CHECK (package_stage IN ('fabrication', 'finishing', 'install', 'dismantle', 'repair'));

-- Bringing pieces back, and checking them in the store: PMs and operations,
-- logistics and the stock manager.
CREATE OR REPLACE FUNCTION can_return_workshop_piece()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT can_arrange_workshop_package() OR COALESCE(get_user_role()::text IN ('logistics_officer', 'stock_manager'), false)
$$;
CREATE OR REPLACE FUNCTION can_check_workshop_piece_in_store()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT can_arrange_workshop_package() OR COALESCE(get_user_role()::text IN ('stock_manager', 'logistics_officer'), false)
$$;

-- Mark the plan an event, with its days. Turning it off keeps what was
-- recorded on the pieces, and frees the dismantle order.
CREATE OR REPLACE FUNCTION save_work_plan_event(p_package uuid, p_is_event boolean, p_event_start date DEFAULT NULL,
  p_event_end date DEFAULT NULL, p_dismantle_date date DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_wo uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  IF p_event_start IS NOT NULL AND p_event_end IS NOT NULL AND p_event_end < p_event_start THEN
    RAISE EXCEPTION 'The event ends before it starts';
  END IF;
  IF p_dismantle_date IS NOT NULL AND p_event_start IS NOT NULL AND p_dismantle_date < p_event_start THEN
    RAISE EXCEPTION 'Dismantling is before the event starts';
  END IF;
  SELECT dismantle_work_order_id INTO v_wo FROM workshop_packages WHERE id = p_package;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work plan not found'; END IF;
  IF NOT COALESCE(p_is_event, false) AND v_wo IS NOT NULL THEN
    UPDATE work_orders SET package_stage = NULL WHERE id = v_wo AND package_piece_id IS NULL;
  END IF;
  UPDATE workshop_packages
     SET is_event = COALESCE(p_is_event, false),
         event_start = CASE WHEN p_is_event THEN p_event_start END,
         event_end = CASE WHEN p_is_event THEN p_event_end END,
         dismantle_date = CASE WHEN p_is_event THEN p_dismantle_date END,
         dismantle_work_order_id = CASE WHEN p_is_event THEN dismantle_work_order_id END,
         updated_at = now()
   WHERE id = p_package;
END $$;

-- The job order that takes the whole event down. p_wo NULL clears it.
CREATE OR REPLACE FUNCTION set_work_plan_dismantle_order(p_package uuid, p_wo uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_project uuid; v_event boolean; v_old uuid; v_wo_project uuid; v_wo_piece uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  SELECT project_id, is_event, dismantle_work_order_id INTO v_project, v_event, v_old FROM workshop_packages WHERE id = p_package;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work plan not found'; END IF;
  IF p_wo IS NOT NULL THEN
    IF NOT v_event THEN RAISE EXCEPTION 'Mark the work plan an event first'; END IF;
    SELECT project_id, package_piece_id INTO v_wo_project, v_wo_piece FROM work_orders WHERE id = p_wo AND status <> 'cancelled';
    IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
    IF v_wo_project IS DISTINCT FROM v_project THEN RAISE EXCEPTION 'That work order is on another project'; END IF;
    IF v_wo_piece IS NOT NULL THEN RAISE EXCEPTION 'That work order is already a stage of a piece: take it off the piece first'; END IF;
  END IF;
  IF v_old IS NOT NULL AND v_old IS DISTINCT FROM p_wo THEN
    UPDATE work_orders SET package_stage = NULL WHERE id = v_old AND package_piece_id IS NULL;
  END IF;
  UPDATE workshop_packages SET dismantle_work_order_id = p_wo, updated_at = now() WHERE id = p_package;
  IF p_wo IS NOT NULL THEN
    UPDATE work_orders SET package_stage = 'dismantle', after_work_order_id = NULL WHERE id = p_wo;
  END IF;
END $$;

-- A piece that stays where it is: no dismantling, nothing to bring back.
CREATE OR REPLACE FUNCTION set_workshop_piece_no_dismantle(p_piece uuid, p_on boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  UPDATE workshop_package_pieces SET no_dismantle = COALESCE(p_on, false) WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found'; END IF;
END $$;

-- Back at the workshop, optionally with the trip that brought them. Takes
-- several pieces, as a whole stand comes back on one truck.
CREATE OR REPLACE FUNCTION mark_workshop_pieces_returned(p_pieces uuid[], p_trip uuid DEFAULT NULL, p_undo boolean DEFAULT false)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_n int;
BEGIN
  IF NOT can_return_workshop_piece() THEN RAISE EXCEPTION 'Only PMs, operations and logistics can mark pieces brought back'; END IF;
  IF p_undo AND EXISTS (SELECT 1 FROM workshop_package_pieces WHERE id = ANY(p_pieces) AND store_outcome IS NOT NULL) THEN
    RAISE EXCEPTION 'The store has checked it already: take the store check back first';
  END IF;
  UPDATE workshop_package_pieces
     SET returned_at = CASE WHEN p_undo THEN NULL ELSE COALESCE(returned_at, now()) END,
         returned_by_name = CASE WHEN p_undo THEN NULL ELSE COALESCE(returned_by_name, workshop_writer_name()) END,
         return_trip_id = CASE WHEN p_undo THEN NULL ELSE COALESCE(p_trip, return_trip_id) END
   WHERE id = ANY(p_pieces) AND NOT no_dismantle;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'No piece to mark'; END IF;
  RETURN v_n;
END $$;

-- The store check of pieces that came back: reuse (kept in the store for the
-- next event), repair, or dispose. p_undo clears it.
CREATE OR REPLACE FUNCTION check_workshop_pieces_in_store(p_pieces uuid[], p_outcome text, p_note text DEFAULT NULL, p_undo boolean DEFAULT false)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_n int;
BEGIN
  IF NOT can_check_workshop_piece_in_store() THEN RAISE EXCEPTION 'Only the store, PMs and operations can check pieces in'; END IF;
  IF NOT p_undo AND (p_outcome IS NULL OR p_outcome NOT IN ('reuse', 'repair', 'dispose')) THEN
    RAISE EXCEPTION 'Say whether it is reused, repaired or disposed';
  END IF;
  IF NOT p_undo AND p_outcome = 'dispose' AND NULLIF(btrim(p_note), '') IS NULL THEN
    RAISE EXCEPTION 'Say why it is disposed';
  END IF;
  IF NOT p_undo AND EXISTS (SELECT 1 FROM workshop_package_pieces WHERE id = ANY(p_pieces) AND returned_at IS NULL) THEN
    RAISE EXCEPTION 'Mark it brought back first';
  END IF;
  UPDATE workshop_package_pieces
     SET store_outcome = CASE WHEN p_undo THEN NULL ELSE p_outcome END,
         store_note = CASE WHEN p_undo THEN NULL ELSE NULLIF(btrim(p_note), '') END,
         store_checked_at = CASE WHEN p_undo THEN NULL ELSE now() END,
         store_checked_by_name = CASE WHEN p_undo THEN NULL ELSE workshop_writer_name() END
   WHERE id = ANY(p_pieces);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'Piece not found'; END IF;
  RETURN v_n;
END $$;

-- Placing takes the event stages: a piece's own dismantle order, and the
-- repair of a piece that came back damaged. Both only on an event plan.
CREATE OR REPLACE FUNCTION place_work_order(p_wo uuid, p_piece uuid, p_stage text, p_after uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_project uuid; v_pkg_project uuid; v_event boolean;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  SELECT project_id INTO v_project FROM work_orders WHERE id = p_wo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
  IF p_piece IS NULL THEN
    UPDATE work_orders SET package_piece_id = NULL, package_stage = NULL, after_work_order_id = NULL WHERE id = p_wo;
    UPDATE workshop_packages SET dismantle_work_order_id = NULL WHERE dismantle_work_order_id = p_wo;
    RETURN;
  END IF;
  IF p_stage IS NULL OR p_stage NOT IN ('fabrication', 'finishing', 'install', 'dismantle', 'repair') THEN
    RAISE EXCEPTION 'A work order is fabrication, finishing, install, dismantle or repair';
  END IF;
  SELECT k.project_id, k.is_event INTO v_pkg_project, v_event FROM workshop_package_pieces c JOIN workshop_packages k ON k.id = c.package_id WHERE c.id = p_piece;
  IF v_pkg_project IS NULL THEN RAISE EXCEPTION 'Piece not found'; END IF;
  IF v_pkg_project IS DISTINCT FROM v_project THEN RAISE EXCEPTION 'That work order is on another project'; END IF;
  IF p_stage IN ('dismantle', 'repair') AND NOT v_event THEN RAISE EXCEPTION 'Dismantle and repair are for an event work plan'; END IF;
  IF p_after = p_wo THEN RAISE EXCEPTION 'A work order cannot wait for itself'; END IF;
  IF p_after IS NOT NULL AND NOT EXISTS (SELECT 1 FROM work_orders WHERE id = p_after AND project_id = v_project) THEN
    RAISE EXCEPTION 'It can only wait for a work order on the same project';
  END IF;
  IF p_after IS NOT NULL AND EXISTS (
    WITH RECURSIVE back(id) AS (
      SELECT after_work_order_id FROM work_orders WHERE id = p_after
      UNION SELECT w.after_work_order_id FROM work_orders w JOIN back b ON w.id = b.id WHERE w.after_work_order_id IS NOT NULL
    ) SELECT 1 FROM back WHERE id = p_wo) THEN
    RAISE EXCEPTION 'That would make the two wait for each other';
  END IF;
  -- The whole event's dismantle order put on one piece is that piece's now.
  UPDATE workshop_packages SET dismantle_work_order_id = NULL WHERE dismantle_work_order_id = p_wo;
  UPDATE work_orders SET package_piece_id = p_piece, package_stage = p_stage, after_work_order_id = p_after WHERE id = p_wo;
END $$;

REVOKE ALL ON FUNCTION can_return_workshop_piece() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION can_check_workshop_piece_in_store() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION save_work_plan_event(uuid, boolean, date, date, date) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION set_work_plan_dismantle_order(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION set_workshop_piece_no_dismantle(uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION mark_workshop_pieces_returned(uuid[], uuid, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION check_workshop_pieces_in_store(uuid[], text, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION can_return_workshop_piece() TO authenticated;
GRANT EXECUTE ON FUNCTION can_check_workshop_piece_in_store() TO authenticated;
GRANT EXECUTE ON FUNCTION save_work_plan_event(uuid, boolean, date, date, date) TO authenticated;
GRANT EXECUTE ON FUNCTION set_work_plan_dismantle_order(uuid, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION set_workshop_piece_no_dismantle(uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION mark_workshop_pieces_returned(uuid[], uuid, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION check_workshop_pieces_in_store(uuid[], text, text, boolean) TO authenticated;

-- ── Nudges ──────────────────────────────────────────────────────────
INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order)
VALUES ('work_plan.dismantle_crew', 'Projects', 'Event ends: who dismantles?',
        'The day before an event ends (or its dismantle day), when its work plan has no dismantle job order, or the job order has no crew', 'high', 46),
       ('work_plan.store_check', 'Projects', 'Event pieces to check in the store',
        'Pieces brought back from an event two days ago or more, not yet checked: reuse, repair or dispose', 'normal', 47)
ON CONFLICT (kind) DO NOTHING;

CREATE OR REPLACE FUNCTION work_plan_event_nudge()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n int := 0; v_today date := addis_today();
        v_week date := addis_today() - (extract(isodow FROM addis_today())::int - 1);
BEGIN
  -- The PM, the day before dismantling, when nobody is set to do it.
  FOR r IN
    SELECT k.id, s.user_id, btrim(p.project_name) AS project, COALESCE(k.dismantle_date, k.event_end) AS d,
           w.id AS wo, w.code
      FROM workshop_packages k
      JOIN projects p ON p.id = k.project_id
      JOIN staff s ON s.id = p.project_manager_id
      LEFT JOIN work_orders w ON w.id = k.dismantle_work_order_id AND w.status <> 'cancelled'
     WHERE k.is_event AND s.user_id IS NOT NULL
       AND COALESCE(k.dismantle_date, k.event_end) BETWEEN v_today AND v_today + 1
       AND EXISTS (SELECT 1 FROM workshop_package_pieces c WHERE c.package_id = k.id AND NOT c.no_dismantle AND c.returned_at IS NULL
                     AND NOT EXISTS (SELECT 1 FROM work_orders o WHERE o.package_piece_id = c.id AND o.package_stage = 'dismantle' AND o.status <> 'cancelled'))
       AND (w.id IS NULL OR NOT EXISTS (SELECT 1 FROM work_order_crew cr WHERE cr.work_order_id = w.id AND cr.removed_at IS NULL))
  LOOP
    v_n := v_n + notify(ARRAY[r.user_id], 'work_plan.dismantle_crew',
      r.project || ': who dismantles on ' || to_char(r.d, 'FMDD Mon') || '?',
      CASE WHEN r.wo IS NULL THEN 'The work plan has no dismantle job order yet. Raise it with its lead and crew, so their days and overtime count.'
           ELSE r.code || ' has no crew yet. Add who is dismantling, so their days and overtime count.' END,
      '/work-plans/' || r.id, NULL, NULL, 'high', 'work_plan.dismantle_crew:' || r.id || ':' || r.d, '{}'::jsonb, true);
  END LOOP;

  -- The store (and the PM), once a week, for pieces back two days or more
  -- and not checked.
  FOR r IN
    SELECT k.id, btrim(p.project_name) AS project, count(*) AS n, max(s.user_id::text)::uuid AS pm
      FROM workshop_packages k
      JOIN projects p ON p.id = k.project_id
      LEFT JOIN staff s ON s.id = p.project_manager_id
      JOIN workshop_package_pieces c ON c.package_id = k.id
     WHERE k.is_event AND c.returned_at IS NOT NULL AND c.store_outcome IS NULL AND c.returned_at < now() - interval '2 days'
     GROUP BY k.id, p.project_name
  LOOP
    v_n := v_n + notify(ARRAY(SELECT id FROM user_profiles WHERE role::text = 'stock_manager' AND account_status = 'active'
                              UNION SELECT r.pm WHERE r.pm IS NOT NULL),
      'work_plan.store_check',
      r.n || ' piece' || CASE WHEN r.n = 1 THEN '' ELSE 's' END || ' from ' || r.project || ' to check',
      'Back from the event and not checked yet. Say for each: reuse, repair or dispose.',
      '/work-plans/' || r.id, NULL, NULL, 'normal', 'work_plan.store_check:' || r.id || ':' || v_week, '{}'::jsonb, true);
  END LOOP;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION work_plan_event_nudge() FROM PUBLIC, anon, authenticated;

DO $$ BEGIN PERFORM cron.unschedule('kuncho-work-plan-events'); EXCEPTION WHEN others THEN NULL; END $$;
-- 08:41 Addis, every day (UTC+3).
SELECT cron.schedule('kuncho-work-plan-events', '41 5 * * *', $$SELECT public.work_plan_event_nudge()$$);
