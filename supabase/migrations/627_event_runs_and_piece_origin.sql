-- 627: where an event piece comes from, and an event that runs again.
--
-- Kuncho's clients don't get a kit: each event is designed, and pieces are
-- made new, reused as they are, or remodeled from an earlier structure to
-- match the design the client accepted. Midroc's Carrefour event ran a second
-- time on the same project with the same stage, issued again; the plan showed
-- one piece and a correction order, and nothing of the first run.
--
--   workshop_package_pieces.origin       new | reused | remodeled
--   ...from_piece_id / from_fixture_type_id
--                                        the earlier piece (any plan) or the
--                                        stock structure it comes from
--   work_plan_runs / work_plan_run_pieces
--                                        each earlier run of the event on this
--                                        project: its dates, and for each piece
--                                        when it went out, how many came back
--                                        and what the store said
--   workshop_packages.run_no / run_started_at
--                                        which run is on now, and since when
--
-- Starting another run keeps the pieces and their work orders, files the run
-- that ended, puts in the new dates, and sends the pieces picked for it round
-- again: out, live, dismantle, back, store check. A remodel is a work order on
-- the piece, as any stage is.

ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS origin text NOT NULL DEFAULT 'new';
ALTER TABLE workshop_package_pieces DROP CONSTRAINT IF EXISTS workshop_package_pieces_origin_check;
ALTER TABLE workshop_package_pieces ADD CONSTRAINT workshop_package_pieces_origin_check CHECK (origin IN ('new', 'reused', 'remodeled'));
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS from_piece_id uuid REFERENCES workshop_package_pieces(id) ON DELETE SET NULL;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS from_fixture_type_id uuid REFERENCES fixture_types(id) ON DELETE SET NULL;
ALTER TABLE workshop_package_pieces DROP CONSTRAINT IF EXISTS workshop_package_pieces_from_not_self;
ALTER TABLE workshop_package_pieces ADD CONSTRAINT workshop_package_pieces_from_not_self CHECK (from_piece_id IS DISTINCT FROM id);

ALTER TABLE workshop_packages ADD COLUMN IF NOT EXISTS run_no integer NOT NULL DEFAULT 1;
ALTER TABLE workshop_packages ADD COLUMN IF NOT EXISTS run_started_at timestamptz;

CREATE TABLE IF NOT EXISTS work_plan_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id uuid NOT NULL REFERENCES workshop_packages(id) ON DELETE CASCADE,
  run_no integer NOT NULL,
  event_start date,
  event_end date,
  dismantle_date date,
  dismantle_work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  closed_by_name text,
  UNIQUE (package_id, run_no)
);
CREATE TABLE IF NOT EXISTS work_plan_run_pieces (
  run_id uuid NOT NULL REFERENCES work_plan_runs(id) ON DELETE CASCADE,
  piece_id uuid NOT NULL REFERENCES workshop_package_pieces(id) ON DELETE CASCADE,
  quantity numeric,
  delivered_at timestamptz,
  returned_at timestamptz,
  returned_qty numeric,
  left_qty numeric,
  left_reason text,
  store_outcome text,
  store_reuse_qty numeric,
  store_repair_qty numeric,
  store_dispose_qty numeric,
  store_note text,
  PRIMARY KEY (run_id, piece_id)
);
ALTER TABLE work_plan_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_plan_run_pieces ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS work_plan_runs_read ON work_plan_runs;
CREATE POLICY work_plan_runs_read ON work_plan_runs FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS work_plan_run_pieces_read ON work_plan_run_pieces;
CREATE POLICY work_plan_run_pieces_read ON work_plan_run_pieces FOR SELECT TO authenticated USING (true);
-- Writes go through the functions below.

-- Where a piece comes from. Reused as it is: nothing to make or finish.
CREATE OR REPLACE FUNCTION public.set_workshop_piece_origin(p_piece uuid, p_origin text, p_from_piece uuid DEFAULT NULL, p_from_type uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  IF COALESCE(p_origin, '') NOT IN ('new', 'reused', 'remodeled') THEN RAISE EXCEPTION 'New, reused or remodeled?'; END IF;
  IF p_from_piece = p_piece THEN RAISE EXCEPTION 'A piece can''t come from itself'; END IF;
  IF p_from_piece IS NOT NULL AND NOT EXISTS (SELECT 1 FROM workshop_package_pieces WHERE id = p_from_piece) THEN RAISE EXCEPTION 'That earlier piece no longer exists — refresh'; END IF;
  IF p_from_type IS NOT NULL AND NOT EXISTS (SELECT 1 FROM fixture_types WHERE id = p_from_type) THEN RAISE EXCEPTION 'That structure is no longer in stock — refresh'; END IF;
  UPDATE workshop_package_pieces
     SET origin = p_origin,
         from_piece_id = CASE WHEN p_origin = 'new' THEN NULL ELSE p_from_piece END,
         from_fixture_type_id = CASE WHEN p_origin = 'new' OR p_from_piece IS NOT NULL THEN NULL ELSE p_from_type END,
         made_before = CASE WHEN p_origin IN ('reused', 'remodeled') THEN true ELSE made_before END,
         no_finishing = CASE WHEN p_origin = 'reused' THEN true ELSE no_finishing END
   WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found — refresh'; END IF;
END $f$;
REVOKE ALL ON FUNCTION public.set_workshop_piece_origin(uuid, text, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_workshop_piece_origin(uuid, text, uuid, uuid) TO authenticated;

-- The event runs again on this project: file the run that ended, put in the
-- new dates, and send the pieces picked round again. Pieces not picked keep
-- what happened to them in the last run.
CREATE OR REPLACE FUNCTION public.start_work_plan_run(p_package uuid, p_start date, p_end date, p_dismantle date DEFAULT NULL, p_pieces uuid[] DEFAULT NULL)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE pk workshop_packages%ROWTYPE; v_run uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  SELECT * INTO pk FROM workshop_packages WHERE id = p_package FOR UPDATE;
  IF pk.id IS NULL THEN RAISE EXCEPTION 'Work plan not found — refresh'; END IF;
  IF NOT pk.is_event THEN RAISE EXCEPTION 'Only an event runs again'; END IF;
  IF p_start IS NULL OR p_end IS NULL OR p_end < p_start THEN RAISE EXCEPTION 'When does it start and end?'; END IF;
  IF pk.event_start IS NOT NULL AND p_start <= pk.event_start THEN RAISE EXCEPTION 'The new run starts after %', to_char(pk.event_start, 'DD Mon'); END IF;
  IF p_dismantle IS NOT NULL AND p_dismantle < p_start THEN RAISE EXCEPTION 'It comes down after it starts'; END IF;
  IF COALESCE(array_length(p_pieces, 1), 0) = 0 THEN RAISE EXCEPTION 'Pick the pieces that go again'; END IF;
  IF EXISTS (SELECT 1 FROM unnest(p_pieces) x WHERE NOT EXISTS (SELECT 1 FROM workshop_package_pieces p WHERE p.id = x AND p.package_id = p_package)) THEN
    RAISE EXCEPTION 'A piece picked is not on this plan — refresh';
  END IF;

  INSERT INTO work_plan_runs (package_id, run_no, event_start, event_end, dismantle_date, dismantle_work_order_id, closed_by_name)
  VALUES (p_package, pk.run_no, pk.event_start, pk.event_end, pk.dismantle_date, pk.dismantle_work_order_id, workshop_writer_name())
  RETURNING id INTO v_run;
  INSERT INTO work_plan_run_pieces (run_id, piece_id, quantity, delivered_at, returned_at, returned_qty, left_qty, left_reason,
                                    store_outcome, store_reuse_qty, store_repair_qty, store_dispose_qty, store_note)
  SELECT v_run, p.id, p.quantity, p.delivered_at, p.returned_at, p.returned_qty, p.left_qty, p.left_reason,
         p.store_outcome, p.store_reuse_qty, p.store_repair_qty, p.store_dispose_qty, p.store_note
    FROM workshop_package_pieces p WHERE p.package_id = p_package;

  UPDATE workshop_packages
     SET run_no = pk.run_no + 1, run_started_at = now(), event_start = p_start, event_end = p_end, dismantle_date = p_dismantle,
         dismantle_work_order_id = NULL, updated_at = now()
   WHERE id = p_package;

  -- Round again: out, QC, live, dismantle, back, store check. What made it stays.
  PERFORM set_config('kuncho.plan_sync', 'on', true);
  UPDATE workshop_package_pieces
     SET delivered_at = NULL, delivered_by_name = NULL, delivery_trip_id = NULL,
         qc_signed_at = NULL, qc_signed_by = NULL, qc_signed_by_name = NULL, qc_note = NULL,
         no_dismantle = false, returned_at = NULL, returned_by_name = NULL, return_trip_id = NULL,
         returned_qty = NULL, left_qty = NULL, left_reason = NULL, left_note = NULL,
         store_outcome = NULL, store_note = NULL, store_reuse_qty = NULL, store_repair_qty = NULL, store_dispose_qty = NULL,
         store_checked_at = NULL, store_checked_by_name = NULL,
         origin = CASE WHEN origin = 'new' THEN 'reused' ELSE origin END
   WHERE package_id = p_package AND id = ANY(p_pieces);
  PERFORM set_config('kuncho.plan_sync', '', true);
  RETURN pk.run_no + 1;
END $f$;
REVOKE ALL ON FUNCTION public.start_work_plan_run(uuid, date, date, date, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_work_plan_run(uuid, date, date, date, uuid[]) TO authenticated;

-- Kit pieces (626) follow the store sheet only from the current run on, so an
-- earlier run's checks don't count again.
CREATE OR REPLACE FUNCTION public.plan_sync_fixture_piece_inner(p_fixture uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE f project_fixtures%ROWTYPE; v_pkg uuid; v_since timestamptz; v_piece uuid; d record; r record;
BEGIN
  SELECT * INTO f FROM project_fixtures WHERE id = p_fixture;
  IF f.id IS NULL THEN RETURN; END IF;
  SELECT id, COALESCE(run_started_at, '-infinity'::timestamptz) INTO v_pkg, v_since FROM workshop_packages WHERE project_id = f.project_id;
  IF v_pkg IS NULL THEN RETURN; END IF;

  SELECT id INTO v_piece FROM workshop_package_pieces WHERE project_fixture_id = f.id;
  IF v_piece IS NULL THEN
    INSERT INTO workshop_package_pieces (package_id, name, quantity, made_before, no_finishing, sort_order, project_fixture_id)
    VALUES (v_pkg, f.name, f.quantity, true, true,
            COALESCE((SELECT max(sort_order) + 1 FROM workshop_package_pieces WHERE package_id = v_pkg), 0), f.id)
    RETURNING id INTO v_piece;
  ELSE
    UPDATE workshop_package_pieces SET name = f.name, quantity = f.quantity
     WHERE id = v_piece AND (name IS DISTINCT FROM f.name OR quantity IS DISTINCT FROM f.quantity);
  END IF;

  SELECT min(c.checked_at) AS at, (array_agg(c.checked_by_name ORDER BY c.checked_at))[1] AS who
    INTO d
    FROM fixture_checks c JOIN fixture_check_lines l ON l.check_id = c.id
   WHERE l.fixture_id = f.id AND c.kind = 'dispatch' AND l.quantity > 0 AND c.checked_at >= v_since;
  UPDATE workshop_package_pieces
     SET delivered_at = d.at, delivered_by_name = CASE WHEN d.at IS NULL THEN NULL ELSE d.who END
   WHERE id = v_piece AND delivered_at IS DISTINCT FROM d.at;

  SELECT min(c.checked_at) AS at, (array_agg(c.checked_by_name ORDER BY c.checked_at))[1] AS who,
         COALESCE(sum(l.quantity), 0) AS back, bool_and(c.status = 'inspected') AS inspected,
         max(c.inspected_at) AS insp_at, (array_agg(c.inspected_by_name ORDER BY c.inspected_at DESC NULLS LAST))[1] AS insp_who,
         COALESCE(sum(l.ok_qty), 0) AS ok, COALESCE(sum(l.damaged_qty), 0) AS dmg,
         string_agg(NULLIF(btrim(l.note), ''), '; ') AS note
    INTO r
    FROM fixture_checks c JOIN fixture_check_lines l ON l.check_id = c.id
   WHERE l.fixture_id = f.id AND c.kind = 'return' AND c.checked_at >= v_since;
  IF r.at IS NULL THEN
    UPDATE workshop_package_pieces
       SET returned_at = NULL, returned_by_name = NULL, returned_qty = NULL, left_qty = NULL, left_reason = NULL, left_note = NULL,
           store_outcome = NULL, store_note = NULL, store_reuse_qty = NULL, store_repair_qty = NULL, store_dispose_qty = NULL,
           store_checked_at = NULL, store_checked_by_name = NULL
     WHERE id = v_piece AND returned_at IS NOT NULL;
    RETURN;
  END IF;
  UPDATE workshop_package_pieces
     SET returned_at = r.at, returned_by_name = r.who, returned_qty = r.back,
         left_qty = NULLIF(GREATEST(f.quantity - r.back, 0), 0), left_reason = NULL,
         left_note = CASE WHEN f.quantity > r.back THEN 'not back on the store sheet' END,
         store_outcome = CASE WHEN NOT r.inspected OR r.back = 0 THEN NULL
                              WHEN r.dmg = 0 THEN 'reuse' WHEN r.ok = 0 THEN 'repair' ELSE 'mixed' END,
         store_reuse_qty = CASE WHEN r.inspected AND r.back > 0 THEN r.ok END,
         store_repair_qty = CASE WHEN r.inspected AND r.back > 0 THEN r.dmg END,
         store_dispose_qty = CASE WHEN r.inspected AND r.back > 0 THEN 0 END,
         store_note = CASE WHEN r.inspected THEN r.note END,
         store_checked_at = CASE WHEN r.inspected AND r.back > 0 THEN r.insp_at END,
         store_checked_by_name = CASE WHEN r.inspected AND r.back > 0 THEN r.insp_who END
   WHERE id = v_piece;
END $f$;
REVOKE ALL ON FUNCTION public.plan_sync_fixture_piece_inner(uuid) FROM PUBLIC, anon, authenticated;
