-- 626: one name, one plan, one count (the tidy-up of Dec 24).
--
-- What the data showed (Dec 24 2026): 135 work orders (all coded WO-), only
-- 16 on a work plan; the same record was called a work order, a job order or
-- a job card; a job's fixtures were counted out and back on the kit's store
-- sheet (625) and again on the event plan (615/616); repairs opened from a
-- return (491) never reached the plan; BOQ lines were typed again as pieces.
--
--   1. One name: the messages of the functions that said "job order" say
--      "work order".
--   2. The kit fills the plan: each fixture on a job's list (491/625) is a
--      piece on the job's work plan, made before (nothing to fabricate or
--      finish), with the job's count. It follows the list as it changes.
--   3. One count: the store sheet's checks are the plan's. A dispatch marks
--      the piece delivered; a return marks it back (with how many), and the
--      inspection is its store check (fine = reuse, damaged = repair). On the
--      plan these pieces are not brought back or checked by hand.
--   4. A repair opened from a return sits on the piece as its repair stage.
--   5. Pieces from the BOQ: picked BOQ lines become pieces, once each.
--   6. Which leads can sign in, so the plan can offer to record for the rest.

-- ═══ 1. One name ═══════════════════════════════════════════════════════════
DO $do$
DECLARE r record; v_def text;
BEGIN
  FOR r IN SELECT p.oid FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
            WHERE n.nspname = 'public' AND p.prokind = 'f' AND lower(p.prosrc) LIKE '%job order%' LOOP
    v_def := pg_get_functiondef(r.oid);
    v_def := replace(replace(replace(replace(v_def, 'job orders', 'work orders'), 'Job orders', 'Work orders'), 'job order', 'work order'), 'Job order', 'Work order');
    EXECUTE v_def;
  END LOOP;
END $do$;

-- ═══ 2–4. The kit on the plan ═══════════════════════════════════════════════
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS project_fixture_id uuid REFERENCES project_fixtures(id) ON DELETE SET NULL;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS boq_item_id uuid REFERENCES boq_items(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS workshop_package_pieces_fixture_once ON workshop_package_pieces (project_fixture_id) WHERE project_fixture_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS workshop_package_pieces_boq_once ON workshop_package_pieces (package_id, boq_item_id) WHERE boq_item_id IS NOT NULL;

-- One fixture's piece on its job's plan, worked out again from the list and
-- the store sheet's checks. Safe to run any number of times.
CREATE OR REPLACE FUNCTION public.plan_sync_fixture_piece_inner(p_fixture uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE f project_fixtures%ROWTYPE; v_pkg uuid; v_piece uuid; d record; r record;
BEGIN
  SELECT * INTO f FROM project_fixtures WHERE id = p_fixture;
  IF f.id IS NULL THEN RETURN; END IF;
  SELECT id INTO v_pkg FROM workshop_packages WHERE project_id = f.project_id;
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

  -- Out: the first dispatch that sent any of it.
  SELECT min(c.checked_at) AS at, (array_agg(c.checked_by_name ORDER BY c.checked_at))[1] AS who
    INTO d
    FROM fixture_checks c JOIN fixture_check_lines l ON l.check_id = c.id
   WHERE l.fixture_id = f.id AND c.kind = 'dispatch' AND l.quantity > 0;
  UPDATE workshop_package_pieces
     SET delivered_at = d.at, delivered_by_name = CASE WHEN d.at IS NULL THEN NULL ELSE d.who END
   WHERE id = v_piece AND delivered_at IS DISTINCT FROM d.at;

  -- Back: every return of it, and the inspection once all are inspected.
  SELECT min(c.checked_at) AS at, (array_agg(c.checked_by_name ORDER BY c.checked_at))[1] AS who,
         COALESCE(sum(l.quantity), 0) AS back, bool_and(c.status = 'inspected') AS inspected,
         max(c.inspected_at) AS insp_at, (array_agg(c.inspected_by_name ORDER BY c.inspected_at DESC NULLS LAST))[1] AS insp_who,
         COALESCE(sum(l.ok_qty), 0) AS ok, COALESCE(sum(l.damaged_qty), 0) AS dmg,
         string_agg(NULLIF(btrim(l.note), ''), '; ') AS note
    INTO r
    FROM fixture_checks c JOIN fixture_check_lines l ON l.check_id = c.id
   WHERE l.fixture_id = f.id AND c.kind = 'return';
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

-- The sync marks its own writes, so the guard below lets them through.
CREATE OR REPLACE FUNCTION public.plan_sync_fixture_piece(p_fixture uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
BEGIN
  PERFORM set_config('kuncho.plan_sync', 'on', true);
  PERFORM plan_sync_fixture_piece_inner(p_fixture);
  PERFORM set_config('kuncho.plan_sync', '', true);
END $f$;
REVOKE ALL ON FUNCTION public.plan_sync_fixture_piece(uuid) FROM PUBLIC, anon, authenticated;

-- The list changes: the plan follows. A fixture taken off the list (only
-- possible before it went out) takes its piece with it, unless work orders
-- are on that piece; then the piece stays, no longer tied to the list.
CREATE OR REPLACE FUNCTION public.trg_plan_follows_fixtures()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM workshop_package_pieces p
     WHERE p.project_fixture_id = OLD.id
       AND NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.package_piece_id = p.id);
    RETURN OLD;
  END IF;
  PERFORM plan_sync_fixture_piece(NEW.id);
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS plan_follows_fixtures ON project_fixtures;
CREATE TRIGGER plan_follows_fixtures AFTER INSERT OR UPDATE OF name, quantity ON project_fixtures
  FOR EACH ROW EXECUTE FUNCTION trg_plan_follows_fixtures();
-- Before the delete, while the piece still points at it.
DROP TRIGGER IF EXISTS plan_drops_fixtures ON project_fixtures;
CREATE TRIGGER plan_drops_fixtures BEFORE DELETE ON project_fixtures
  FOR EACH ROW EXECUTE FUNCTION trg_plan_follows_fixtures();

-- A check out or back on the store sheet: its pieces follow.
CREATE OR REPLACE FUNCTION public.trg_plan_follows_check_lines()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
BEGIN
  PERFORM plan_sync_fixture_piece(CASE WHEN TG_OP = 'DELETE' THEN OLD.fixture_id ELSE NEW.fixture_id END);
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS plan_follows_check_lines ON fixture_check_lines;
CREATE TRIGGER plan_follows_check_lines AFTER INSERT OR UPDATE OR DELETE ON fixture_check_lines
  FOR EACH ROW EXECUTE FUNCTION trg_plan_follows_check_lines();

CREATE OR REPLACE FUNCTION public.trg_plan_follows_checks()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_fixture uuid;
BEGIN
  FOR v_fixture IN SELECT fixture_id FROM fixture_check_lines WHERE check_id = NEW.id LOOP
    PERFORM plan_sync_fixture_piece(v_fixture);
  END LOOP;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS plan_follows_checks ON fixture_checks;
CREATE TRIGGER plan_follows_checks AFTER UPDATE OF status, checked_at, inspected_at ON fixture_checks
  FOR EACH ROW EXECUTE FUNCTION trg_plan_follows_checks();

-- A plan started on a job that already has fixtures gets them as pieces.
CREATE OR REPLACE FUNCTION public.trg_plan_takes_fixtures()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_fixture uuid;
BEGIN
  FOR v_fixture IN SELECT id FROM project_fixtures WHERE project_id = NEW.project_id ORDER BY sort_order LOOP
    PERFORM plan_sync_fixture_piece(v_fixture);
  END LOOP;
  RETURN NULL;
END $f$;
DROP TRIGGER IF EXISTS plan_takes_fixtures ON workshop_packages;
CREATE TRIGGER plan_takes_fixtures AFTER INSERT ON workshop_packages
  FOR EACH ROW EXECUTE FUNCTION trg_plan_takes_fixtures();

-- A repair opened from a return (491) is the piece's repair stage.
CREATE OR REPLACE FUNCTION public.trg_repair_on_plan()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_piece uuid;
BEGIN
  IF NEW.repair_fixture_id IS NULL OR NEW.package_piece_id IS NOT NULL THEN RETURN NEW; END IF;
  SELECT id INTO v_piece FROM workshop_package_pieces WHERE project_fixture_id = NEW.repair_fixture_id;
  IF v_piece IS NOT NULL THEN
    NEW.package_piece_id := v_piece;
    NEW.package_stage := 'repair';
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS repair_on_plan ON work_orders;
CREATE TRIGGER repair_on_plan BEFORE INSERT OR UPDATE OF repair_fixture_id ON work_orders
  FOR EACH ROW EXECUTE FUNCTION trg_repair_on_plan();

-- Plans that exist today take the fixtures already on their jobs.
DO $do$
DECLARE v_fixture uuid;
BEGIN
  FOR v_fixture IN SELECT f.id FROM project_fixtures f JOIN workshop_packages p ON p.project_id = f.project_id LOOP
    PERFORM plan_sync_fixture_piece(v_fixture);
  END LOOP;
END $do$;

-- On the plan, a kit piece is brought back and checked on the store sheet only.
CREATE OR REPLACE FUNCTION public.kit_pieces_by_hand_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path TO 'public' AS $f$
BEGIN
  -- Only the sync above changes these on a kit piece.
  IF NEW.project_fixture_id IS NOT NULL AND COALESCE(current_setting('kuncho.plan_sync', true), '') <> 'on'
     AND (NEW.returned_at IS DISTINCT FROM OLD.returned_at OR NEW.returned_qty IS DISTINCT FROM OLD.returned_qty
          OR NEW.store_outcome IS DISTINCT FROM OLD.store_outcome OR NEW.delivered_at IS DISTINCT FROM OLD.delivered_at) THEN
    RAISE EXCEPTION '% comes from the job''s kit: it is sent out and counted back on the store sheet', NEW.name;
  END IF;
  RETURN NEW;
END $f$;
DROP TRIGGER IF EXISTS kit_pieces_by_hand ON workshop_package_pieces;
CREATE TRIGGER kit_pieces_by_hand BEFORE UPDATE ON workshop_package_pieces
  FOR EACH ROW EXECUTE FUNCTION kit_pieces_by_hand_guard();

-- ═══ 5. Pieces from the BOQ ═════════════════════════════════════════════════
-- Each picked line once: a counted line (pcs, sets…) keeps its count; a line
-- in m², m or the like keeps its amount in the name.
CREATE OR REPLACE FUNCTION public.add_plan_pieces_from_boq(p_package uuid, p_items uuid[])
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_project uuid; v_n int;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  SELECT project_id INTO v_project FROM workshop_packages WHERE id = p_package;
  IF v_project IS NULL THEN RAISE EXCEPTION 'Work plan not found — refresh'; END IF;
  INSERT INTO workshop_package_pieces (package_id, name, quantity, sort_order, boq_item_id)
  SELECT p_package,
         left(CASE WHEN i.quantity IS NOT NULL AND i.quantity > 0 AND lower(btrim(COALESCE(i.unit, ''))) NOT IN ('', 'pcs', 'pc', 'nos', 'no', 'no.', 'unit', 'units', 'set', 'sets', 'ea', 'each')
                   THEN format('%s (%s %s)', btrim(i.name), trim_scale(i.quantity), btrim(i.unit)) ELSE btrim(i.name) END, 200),
         CASE WHEN i.quantity IS NOT NULL AND i.quantity > 0 AND lower(btrim(COALESCE(i.unit, ''))) IN ('', 'pcs', 'pc', 'nos', 'no', 'no.', 'unit', 'units', 'set', 'sets', 'ea', 'each') THEN i.quantity END,
         COALESCE((SELECT max(sort_order) FROM workshop_package_pieces WHERE package_id = p_package), 0) + row_number() OVER (ORDER BY i.display_order),
         i.id
    FROM boq_items i JOIN boqs b ON b.id = i.boq_id
   WHERE i.id = ANY(p_items) AND b.project_id = v_project AND i.node_type = 'line_item' AND btrim(COALESCE(i.name, '')) <> ''
     AND NOT EXISTS (SELECT 1 FROM workshop_package_pieces x WHERE x.package_id = p_package AND x.boq_item_id = i.id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $f$;
REVOKE ALL ON FUNCTION public.add_plan_pieces_from_boq(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_plan_pieces_from_boq(uuid, uuid[]) TO authenticated;

-- ═══ 6. Leads who can sign in ═══════════════════════════════════════════════
-- Of these staff, the ones with a login (linked, or the same email), so the
-- plan can offer to record progress for the others.
CREATE OR REPLACE FUNCTION public.staff_who_sign_in(p_staff uuid[])
RETURNS SETOF uuid LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT s.id FROM staff s
   WHERE s.id = ANY(p_staff)
     AND (s.user_id IS NOT NULL OR EXISTS (SELECT 1 FROM user_profiles u WHERE lower(u.email) = lower(s.email) AND COALESCE(btrim(s.email), '') <> ''))
     AND auth.uid() IS NOT NULL
$f$;
REVOKE ALL ON FUNCTION public.staff_who_sign_in(uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.staff_who_sign_in(uuid[]) TO authenticated;
