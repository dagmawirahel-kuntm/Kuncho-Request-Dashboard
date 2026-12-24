-- 625: fixture kits, a job's counts against its kit, and the store's paper sheet.
--
-- Fixtures are Kuncho's own stock and all of them come back after an event.
-- Each client's proposal mixes the pieces differently, so a job starts from a
-- kit and changes the counts by piece type ("Stage set A, +2 decks, no steps")
-- instead of listing every piece by hand.
--
--   fixture_types            the kinds of piece the store holds (deck, step,
--                            backdrop frame…) and how many Kuncho has; a
--                            structure made in the workshop for one event
--                            (a stand, a stage, an arch) is registered here as
--                            its own stock item, with its size, material and
--                            photos and the job it was first made for
--   project_fixtures.assembly_note / assembly_photos
--                            how a reused piece or structure is put together
--                            on this job; the next job sees how it was
--                            assembled before
--   fixture_kits / _lines    a named starting set: so many of each type
--   projects.fixture_kit_id  the kit a job started from
--   project_fixtures.fixture_type_id
--                            the job's count of that type (491's list, now tied
--                            to the stock type; a line with no type still works)
--   projects.fixture_sheet_code
--                            the code printed on the job's store sheet, so the
--                            paper the store fills in by hand is tied to the job
--   fixture_checks.sheet_code / entered_from
--                            a check out or back typed in from that paper sheet
--                            (with its photo), or ticked on a phone
--
-- Who sends what: job owners (the PM) keep the kit and the counts; the store
-- manager (or logistics) records what went out and came back, on the phone or
-- from the paper sheet. From paper, only the lines that differ are typed:
-- everything else went out, or came back fine, as printed.
-- The stock view rolls it up: how many of each type are out and where, what
-- waits for repair, and what was lost.

CREATE TABLE IF NOT EXISTS public.fixture_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  unit text NOT NULL DEFAULT 'pcs',
  -- All Kuncho has of it; lost pieces are taken off in the stock view.
  owned_qty numeric NOT NULL DEFAULT 0 CHECK (owned_qty >= 0),
  note text,
  active boolean NOT NULL DEFAULT true,
  -- A loose piece (deck, step) or a structure made as one thing (a stand).
  kind text NOT NULL DEFAULT 'piece' CHECK (kind IN ('piece', 'structure')),
  -- Size, material, finish: what tells it apart.
  details text,
  photos jsonb NOT NULL DEFAULT '[]'::jsonb,
  made_for_project_id uuid REFERENCES projects(id) ON DELETE SET NULL,
  made_from_piece_id uuid REFERENCES workshop_package_pieces(id) ON DELETE SET NULL,
  created_by uuid REFERENCES user_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fixture_types_piece_once ON fixture_types (made_from_piece_id) WHERE made_from_piece_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS fixture_types_name_key ON fixture_types (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.fixture_kits (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  note text,
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES user_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS fixture_kits_name_key ON fixture_kits (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.fixture_kit_lines (
  kit_id uuid NOT NULL REFERENCES fixture_kits(id) ON DELETE CASCADE,
  fixture_type_id uuid NOT NULL REFERENCES fixture_types(id) ON DELETE RESTRICT,
  quantity numeric NOT NULL CHECK (quantity > 0),
  sort_order integer NOT NULL DEFAULT 0,
  PRIMARY KEY (kit_id, fixture_type_id)
);

ALTER TABLE project_fixtures ADD COLUMN IF NOT EXISTS fixture_type_id uuid REFERENCES fixture_types(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX IF NOT EXISTS project_fixtures_type_once ON project_fixtures (project_id, fixture_type_id) WHERE fixture_type_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS project_fixtures_type_idx ON project_fixtures (fixture_type_id) WHERE fixture_type_id IS NOT NULL;
ALTER TABLE project_fixtures ADD COLUMN IF NOT EXISTS assembly_note text;
ALTER TABLE project_fixtures ADD COLUMN IF NOT EXISTS assembly_photos jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE project_fixtures ADD COLUMN IF NOT EXISTS assembly_by_name text;
ALTER TABLE project_fixtures ADD COLUMN IF NOT EXISTS assembly_at timestamptz;

ALTER TABLE projects ADD COLUMN IF NOT EXISTS fixture_kit_id uuid REFERENCES fixture_kits(id) ON DELETE SET NULL;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS fixture_sheet_code text;
CREATE UNIQUE INDEX IF NOT EXISTS projects_fixture_sheet_code_key ON projects (fixture_sheet_code) WHERE fixture_sheet_code IS NOT NULL;
CREATE SEQUENCE IF NOT EXISTS fixture_sheet_seq;

ALTER TABLE fixture_checks ADD COLUMN IF NOT EXISTS sheet_code text;
ALTER TABLE fixture_checks ADD COLUMN IF NOT EXISTS entered_from text NOT NULL DEFAULT 'phone';
ALTER TABLE fixture_checks DROP CONSTRAINT IF EXISTS fixture_checks_entered_from_check;
ALTER TABLE fixture_checks ADD CONSTRAINT fixture_checks_entered_from_check CHECK (entered_from IN ('phone', 'paper'));

ALTER TABLE fixture_types ENABLE ROW LEVEL SECURITY;
ALTER TABLE fixture_kits ENABLE ROW LEVEL SECURITY;
ALTER TABLE fixture_kit_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fixture_types_read ON fixture_types;
DROP POLICY IF EXISTS fixture_kits_read ON fixture_kits;
DROP POLICY IF EXISTS fixture_kit_lines_read ON fixture_kit_lines;
CREATE POLICY fixture_types_read ON fixture_types FOR SELECT TO authenticated USING (true);
CREATE POLICY fixture_kits_read ON fixture_kits FOR SELECT TO authenticated USING (true);
CREATE POLICY fixture_kit_lines_read ON fixture_kit_lines FOR SELECT TO authenticated USING (true);

-- Who keeps the kits and piece types: the store, logistics, operations and PMs.
CREATE OR REPLACE FUNCTION public.fixture_catalog_editor()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT COALESCE(get_user_role()::text IN ('stock_manager', 'logistics_officer', 'admin', 'operations_manager', 'project_manager'), false)
      OR COALESCE(is_ops_manager(), false);
$f$;
-- Who sees the stock view.
CREATE OR REPLACE FUNCTION public.fixture_stock_viewer()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT fixture_catalog_editor() OR COALESCE(get_user_role()::text IN ('finance', 'executive', 'sales'), false);
$f$;

-- Add or change a piece type.
CREATE OR REPLACE FUNCTION public.fixture_type_save(p_id uuid, p_name text, p_unit text DEFAULT 'pcs', p_owned numeric DEFAULT 0,
  p_note text DEFAULT NULL, p_active boolean DEFAULT true, p_kind text DEFAULT 'piece', p_details text DEFAULT NULL,
  p_photos jsonb DEFAULT '[]'::jsonb, p_made_for uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_id uuid;
BEGIN
  IF NOT fixture_catalog_editor() THEN RAISE EXCEPTION 'The store, logistics, operations or a PM keep the piece types'; END IF;
  IF NULLIF(btrim(p_name), '') IS NULL THEN RAISE EXCEPTION 'Name the piece'; END IF;
  IF COALESCE(p_owned, 0) < 0 THEN RAISE EXCEPTION 'How many does Kuncho have?'; END IF;
  IF COALESCE(p_kind, 'piece') NOT IN ('piece', 'structure') THEN RAISE EXCEPTION 'A piece or a structure?'; END IF;
  IF EXISTS (SELECT 1 FROM fixture_types WHERE lower(btrim(name)) = lower(btrim(p_name)) AND id IS DISTINCT FROM p_id) THEN
    RAISE EXCEPTION '% is already a piece type', btrim(p_name);
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO fixture_types (name, unit, owned_qty, note, active, kind, details, photos, made_for_project_id, created_by)
    VALUES (btrim(p_name), COALESCE(NULLIF(btrim(p_unit), ''), 'pcs'), COALESCE(p_owned, 0), NULLIF(btrim(p_note), ''), COALESCE(p_active, true),
            COALESCE(p_kind, 'piece'), NULLIF(btrim(p_details), ''), COALESCE(p_photos, '[]'::jsonb), p_made_for, auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE fixture_types SET name = btrim(p_name), unit = COALESCE(NULLIF(btrim(p_unit), ''), 'pcs'), owned_qty = COALESCE(p_owned, 0),
           note = NULLIF(btrim(p_note), ''), active = COALESCE(p_active, true), kind = COALESCE(p_kind, 'piece'),
           details = NULLIF(btrim(p_details), ''), photos = COALESCE(p_photos, '[]'::jsonb), made_for_project_id = p_made_for
     WHERE id = p_id RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Piece type not found — refresh'; END IF;
    -- Jobs keep their own lines; a renamed type renames the lines that aren't out yet.
    UPDATE project_fixtures f SET name = btrim(p_name), unit = COALESCE(NULLIF(btrim(p_unit), ''), 'pcs')
     WHERE f.fixture_type_id = v_id AND NOT EXISTS (SELECT 1 FROM fixture_check_lines l WHERE l.fixture_id = f.id);
  END IF;
  RETURN v_id;
END $f$;

-- Add or change a kit. p_lines: [{fixture_type_id, quantity}] replaces its lines.
CREATE OR REPLACE FUNCTION public.fixture_kit_save(p_id uuid, p_name text, p_lines jsonb, p_note text DEFAULT NULL, p_active boolean DEFAULT true)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_id uuid; x jsonb; v_order int := 0; v_qty numeric; v_type uuid;
BEGIN
  IF NOT fixture_catalog_editor() THEN RAISE EXCEPTION 'The store, logistics, operations or a PM keep the kits'; END IF;
  IF NULLIF(btrim(p_name), '') IS NULL THEN RAISE EXCEPTION 'Name the kit'; END IF;
  IF EXISTS (SELECT 1 FROM fixture_kits WHERE lower(btrim(name)) = lower(btrim(p_name)) AND id IS DISTINCT FROM p_id) THEN
    RAISE EXCEPTION 'There is already a kit called %', btrim(p_name);
  END IF;
  IF p_id IS NULL THEN
    INSERT INTO fixture_kits (name, note, active, created_by) VALUES (btrim(p_name), NULLIF(btrim(p_note), ''), COALESCE(p_active, true), auth.uid())
    RETURNING id INTO v_id;
  ELSE
    UPDATE fixture_kits SET name = btrim(p_name), note = NULLIF(btrim(p_note), ''), active = COALESCE(p_active, true), updated_at = now()
     WHERE id = p_id RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Kit not found — refresh'; END IF;
    DELETE FROM fixture_kit_lines WHERE kit_id = v_id;
  END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) LOOP
    v_type := NULLIF(x->>'fixture_type_id', '')::uuid;
    v_qty := COALESCE(NULLIF(x->>'quantity', '')::numeric, 0);
    IF v_type IS NULL OR v_qty <= 0 THEN CONTINUE; END IF;
    IF NOT EXISTS (SELECT 1 FROM fixture_types WHERE id = v_type) THEN RAISE EXCEPTION 'A piece on this kit no longer exists — refresh'; END IF;
    v_order := v_order + 1;
    INSERT INTO fixture_kit_lines (kit_id, fixture_type_id, quantity, sort_order) VALUES (v_id, v_type, v_qty, v_order)
    ON CONFLICT (kit_id, fixture_type_id) DO UPDATE SET quantity = fixture_kit_lines.quantity + EXCLUDED.quantity;
  END LOOP;
  IF v_order = 0 THEN RAISE EXCEPTION 'Add at least one piece to the kit'; END IF;
  RETURN v_id;
END $f$;

-- 491's fixture list save, now with a piece type on each line: a typed line
-- takes the type's name and unit, and a type is on a job once.
CREATE OR REPLACE FUNCTION public.project_fixtures_save(p_project uuid, p_items jsonb)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE x jsonb; v_id uuid; v_n int := 0; v_out numeric; v_order int := 0; v_type fixture_types%ROWTYPE; v_name text; v_unit text;
BEGIN
  IF NOT fixture_inspector(p_project) THEN RAISE EXCEPTION 'The PM, stock manager or logistics keep the fixture list'; END IF;
  IF (SELECT costing_closed_at FROM projects WHERE id = p_project) IS NOT NULL THEN RAISE EXCEPTION 'Costing on this project is closed'; END IF;
  FOR x IN SELECT * FROM jsonb_array_elements(COALESCE(p_items, '[]'::jsonb)) LOOP
    v_order := v_order + 1;
    v_id := NULLIF(x->>'id', '')::uuid;
    IF COALESCE((x->>'remove')::boolean, false) THEN
      IF EXISTS (SELECT 1 FROM fixture_check_lines l WHERE l.fixture_id = v_id) THEN
        RAISE EXCEPTION '% has been checked out or back — it stays on the list', (SELECT name FROM project_fixtures WHERE id = v_id);
      END IF;
      DELETE FROM project_fixtures WHERE id = v_id AND project_id = p_project;
      CONTINUE;
    END IF;
    v_type := NULL;
    IF NULLIF(x->>'fixture_type_id', '') IS NOT NULL THEN
      SELECT * INTO v_type FROM fixture_types WHERE id = (x->>'fixture_type_id')::uuid;
      IF v_type.id IS NULL THEN RAISE EXCEPTION 'A piece type on this list no longer exists — refresh'; END IF;
    END IF;
    v_name := COALESCE(v_type.name, NULLIF(btrim(x->>'name'), ''));
    v_unit := COALESCE(v_type.unit, NULLIF(btrim(x->>'unit'), ''), 'pcs');
    IF v_name IS NULL THEN RAISE EXCEPTION 'Each fixture needs a name'; END IF;
    IF COALESCE(NULLIF(x->>'quantity', '')::numeric, 0) <= 0 THEN RAISE EXCEPTION '%: how many?', v_name; END IF;
    IF v_type.id IS NOT NULL AND EXISTS (SELECT 1 FROM project_fixtures WHERE project_id = p_project AND fixture_type_id = v_type.id AND id IS DISTINCT FROM v_id) THEN
      RAISE EXCEPTION '% is already on this job — change its count instead', v_name;
    END IF;
    IF v_id IS NULL THEN
      INSERT INTO project_fixtures (project_id, name, quantity, unit, boq_item_id, note, sort_order, created_by, fixture_type_id)
      VALUES (p_project, v_name, (x->>'quantity')::numeric, v_unit,
              NULLIF(x->>'boq_item_id', '')::uuid, NULLIF(btrim(x->>'note'), ''), v_order, auth.uid(), v_type.id);
    ELSE
      SELECT s.still_out INTO v_out FROM project_fixture_status(p_project) s WHERE s.fixture_id = v_id;
      IF (x->>'quantity')::numeric < COALESCE(v_out, 0) THEN
        RAISE EXCEPTION '%: % are out at the event — the count can''t go below that', v_name, trim_scale(v_out);
      END IF;
      UPDATE project_fixtures SET name = v_name, quantity = (x->>'quantity')::numeric, unit = v_unit, note = NULLIF(btrim(x->>'note'), ''), sort_order = v_order,
             fixture_type_id = CASE WHEN x ? 'fixture_type_id' THEN v_type.id ELSE fixture_type_id END
       WHERE id = v_id AND project_id = p_project;
    END IF;
    v_n := v_n + 1;
  END LOOP;
  RETURN v_n;
END $f$;

-- Start a job from a kit: the kit's pieces go on the job's list at the kit's
-- counts, and the job remembers the kit. Pieces already on the job keep their
-- counts, so picking a kit again (or another kit) only adds what's missing.
CREATE OR REPLACE FUNCTION public.project_fixtures_apply_kit(p_project uuid, p_kit uuid)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_n int; v_start int;
BEGIN
  IF NOT fixture_inspector(p_project) THEN RAISE EXCEPTION 'The PM, stock manager or logistics keep the fixture list'; END IF;
  IF (SELECT costing_closed_at FROM projects WHERE id = p_project) IS NOT NULL THEN RAISE EXCEPTION 'Costing on this project is closed'; END IF;
  IF NOT EXISTS (SELECT 1 FROM fixture_kits WHERE id = p_kit) THEN RAISE EXCEPTION 'Kit not found — refresh'; END IF;
  UPDATE projects SET fixture_kit_id = p_kit WHERE id = p_project;
  SELECT COALESCE(max(sort_order), 0) INTO v_start FROM project_fixtures WHERE project_id = p_project;
  INSERT INTO project_fixtures (project_id, name, quantity, unit, sort_order, created_by, fixture_type_id)
  SELECT p_project, t.name, l.quantity, t.unit, v_start + l.sort_order, auth.uid(), t.id
    FROM fixture_kit_lines l JOIN fixture_types t ON t.id = l.fixture_type_id
   WHERE l.kit_id = p_kit
     AND NOT EXISTS (SELECT 1 FROM project_fixtures f WHERE f.project_id = p_project AND f.fixture_type_id = t.id);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $f$;

-- A job's pieces against its kit, with the one line that says how it differs.
CREATE OR REPLACE FUNCTION public.project_fixture_kit(p_project uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE p projects%ROWTYPE; k fixture_kits%ROWTYPE; v_lines jsonb; v_parts text[] := '{}'; r record;
BEGIN
  IF NOT project_can_see_closing(p_project) THEN RAISE EXCEPTION 'Not available'; END IF;
  SELECT * INTO p FROM projects WHERE id = p_project;
  IF p.id IS NULL THEN RAISE EXCEPTION 'Project not found'; END IF;
  SELECT * INTO k FROM fixture_kits WHERE id = p.fixture_kit_id;
  -- Every piece on the job, and every kit piece the job dropped.
  FOR r IN
    SELECT s.fixture_id, f.fixture_type_id, COALESCE(s.name, t.name) AS name, COALESCE(s.unit, t.unit) AS unit,
           COALESCE(s.quantity, 0) AS quantity, kl.quantity AS kit_qty, COALESCE(s.still_out, 0) AS still_out,
           COALESCE(s.sent, 0) AS sent, COALESCE(s.back, 0) AS back, COALESCE(s.missing, 0) AS missing, COALESCE(s.damaged, 0) AS damaged,
           f.assembly_note, COALESCE(f.assembly_photos, '[]'::jsonb) AS assembly_photos, f.assembly_by_name, f.assembly_at,
           COALESCE(t.kind, t2.kind) AS kind, COALESCE(t.details, t2.details) AS details,
           COALESCE(kl.sort_order, 1000 + f.sort_order) AS ord
      FROM project_fixture_status(p_project) s
      JOIN project_fixtures f ON f.id = s.fixture_id
      FULL JOIN (SELECT * FROM fixture_kit_lines WHERE kit_id = k.id) kl ON kl.fixture_type_id = f.fixture_type_id
      LEFT JOIN fixture_types t ON t.id = kl.fixture_type_id
      LEFT JOIN fixture_types t2 ON t2.id = f.fixture_type_id
     ORDER BY ord, name
  LOOP
    IF k.id IS NOT NULL THEN
      IF r.kit_qty IS NULL THEN v_parts := v_parts || ('+' || trim_scale(r.quantity) || ' ' || r.name);
      ELSIF r.quantity = 0 THEN v_parts := v_parts || ('no ' || r.name);
      ELSIF r.quantity > r.kit_qty THEN v_parts := v_parts || ('+' || trim_scale(r.quantity - r.kit_qty) || ' ' || r.name);
      ELSIF r.quantity < r.kit_qty THEN v_parts := v_parts || ('−' || trim_scale(r.kit_qty - r.quantity) || ' ' || r.name);
      END IF;
    ELSE
      v_parts := v_parts || (trim_scale(r.quantity) || ' ' || r.name);
    END IF;
    v_lines := COALESCE(v_lines, '[]'::jsonb) || jsonb_build_object('fixture_id', r.fixture_id, 'fixture_type_id', r.fixture_type_id, 'name', r.name,
      'unit', r.unit, 'quantity', r.quantity, 'kit_qty', r.kit_qty, 'still_out', r.still_out, 'sent', r.sent, 'back', r.back,
      'missing', r.missing, 'damaged', r.damaged, 'kind', r.kind, 'details', r.details,
      'assembly_note', r.assembly_note, 'assembly_photos', r.assembly_photos, 'assembly_by_name', r.assembly_by_name, 'assembly_at', r.assembly_at,
      -- How it was put together on the last jobs that used it.
      'earlier', COALESCE((SELECT jsonb_agg(e ORDER BY e->>'at' DESC) FROM (
          SELECT jsonb_build_object('project_name', op.project_name, 'note', o.assembly_note, 'photos', o.assembly_photos,
                                    'by', o.assembly_by_name, 'at', o.assembly_at) AS e
            FROM project_fixtures o JOIN projects op ON op.id = o.project_id
           WHERE r.fixture_type_id IS NOT NULL AND o.fixture_type_id = r.fixture_type_id AND o.project_id <> p_project
             AND (o.assembly_note IS NOT NULL OR jsonb_array_length(o.assembly_photos) > 0)
           ORDER BY o.assembly_at DESC NULLS LAST LIMIT 3) z), '[]'::jsonb));
  END LOOP;
  RETURN jsonb_build_object(
    'project_id', p.id, 'project_name', p.project_name, 'department', p.department, 'start_date', p.start_date,
    'kit_id', k.id, 'kit_name', k.name, 'sheet_code', p.fixture_sheet_code,
    'summary', CASE WHEN k.id IS NULL THEN array_to_string(v_parts, ', ')
                    WHEN cardinality(v_parts) = 0 THEN k.name
                    ELSE k.name || ', ' || array_to_string(v_parts, ', ') END,
    'lines', COALESCE(v_lines, '[]'::jsonb),
    'can_edit', fixture_inspector(p_project),
    'closed', p.costing_closed_at IS NOT NULL);
END $f$;

-- The job's store sheet: gives the job its sheet code the first time it is
-- printed (the same code every time after), and what goes on the paper.
CREATE OR REPLACE FUNCTION public.project_fixture_sheet(p_project uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_code text;
BEGIN
  IF NOT fixture_inspector(p_project) THEN RAISE EXCEPTION 'The PM, stock manager or logistics print the store sheet'; END IF;
  IF NOT EXISTS (SELECT 1 FROM project_fixtures WHERE project_id = p_project) THEN RAISE EXCEPTION 'List the fixtures first — start from a kit'; END IF;
  SELECT fixture_sheet_code INTO v_code FROM projects WHERE id = p_project FOR UPDATE;
  IF v_code IS NULL THEN
    v_code := 'FXS-' || to_char(now() AT TIME ZONE 'Africa/Addis_Ababa', 'YY') || '-' || lpad(nextval('fixture_sheet_seq')::text, 4, '0');
    UPDATE projects SET fixture_sheet_code = v_code WHERE id = p_project;
  END IF;
  RETURN project_fixture_kit(p_project) || jsonb_build_object('sheet_code', v_code,
    'pm_name', (SELECT s.full_name FROM projects p JOIN staff s ON s.id = p.project_manager_id WHERE p.id = p_project));
END $f$;

-- Type in a filled store sheet. The photo of the sheet is required; only the
-- lines that differ from the paper's printed counts are typed:
--   dispatch  [{fixture_id, quantity, note}]  how many actually went (default:
--             all of it that is still in)
--   return    [{fixture_id, damaged_qty, missing_qty, note}]  default: all
--             that is out came back fine
-- A return from paper is inspected as it is saved: the store marked the
-- condition on the sheet.
CREATE OR REPLACE FUNCTION public.fixture_sheet_enter(p_project uuid, p_kind text, p_sheet_code text, p_photos jsonb,
  p_exceptions jsonb DEFAULT '[]'::jsonb, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE v_code text; v_id uuid; s record; x jsonb; v_lines jsonb := '[]'; v_insp jsonb := '[]'; v_qty numeric; v_missing numeric; v_dmg numeric;
BEGIN
  IF NOT fixture_inspector(p_project) THEN RAISE EXCEPTION 'The stock manager, logistics or the PM check fixtures out and back'; END IF;
  IF p_kind NOT IN ('dispatch', 'return') THEN RAISE EXCEPTION 'Out or back?'; END IF;
  SELECT fixture_sheet_code INTO v_code FROM projects WHERE id = p_project;
  IF v_code IS NULL THEN RAISE EXCEPTION 'This job has no store sheet yet — print it first'; END IF;
  IF upper(btrim(COALESCE(p_sheet_code, ''))) <> upper(v_code) THEN
    RAISE EXCEPTION 'That sheet is % — this job''s sheet is %', COALESCE(NULLIF(btrim(p_sheet_code), ''), 'not given'), v_code;
  END IF;
  IF jsonb_typeof(p_photos) IS DISTINCT FROM 'array' OR jsonb_array_length(p_photos) = 0 THEN RAISE EXCEPTION 'Add a photo of the filled sheet'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p_exceptions, '[]'::jsonb)) e
              WHERE NOT EXISTS (SELECT 1 FROM project_fixtures f WHERE f.project_id = p_project AND f.id::text = e->>'fixture_id')) THEN
    RAISE EXCEPTION 'A line typed from the sheet isn''t on this job — refresh the page';
  END IF;
  FOR s IN SELECT * FROM project_fixture_status(p_project) LOOP
    SELECT e INTO x FROM jsonb_array_elements(COALESCE(p_exceptions, '[]'::jsonb)) e WHERE e->>'fixture_id' = s.fixture_id::text;
    IF p_kind = 'dispatch' THEN
      v_qty := COALESCE(NULLIF(x->>'quantity', '')::numeric, s.quantity - s.still_out);
      IF v_qty < 0 THEN RAISE EXCEPTION '%: how many went?', s.name; END IF;
      IF v_qty > 0 THEN
        v_lines := v_lines || jsonb_build_object('fixture_id', s.fixture_id, 'quantity', v_qty, 'note', x->>'note');
      END IF;
    ELSIF s.still_out > 0 THEN
      v_missing := COALESCE(NULLIF(x->>'missing_qty', '')::numeric, 0);
      v_dmg := COALESCE(NULLIF(x->>'damaged_qty', '')::numeric, 0);
      IF v_missing < 0 OR v_dmg < 0 THEN RAISE EXCEPTION '%: counts can''t be below zero', s.name; END IF;
      IF v_missing > s.still_out THEN RAISE EXCEPTION '%: only % are out', s.name, trim_scale(s.still_out); END IF;
      v_qty := s.still_out - v_missing;
      IF v_dmg > v_qty THEN RAISE EXCEPTION '%: % came back — damaged can''t be more than that', s.name, trim_scale(v_qty); END IF;
      v_lines := v_lines || jsonb_build_object('fixture_id', s.fixture_id, 'quantity', v_qty, 'missing_qty', v_missing, 'note', x->>'note');
      IF v_qty > 0 THEN
        v_insp := v_insp || jsonb_build_object('fixture_id', s.fixture_id, 'ok_qty', v_qty - v_dmg, 'damaged_qty', v_dmg, 'note', x->>'note');
      END IF;
    END IF;
  END LOOP;
  IF jsonb_array_length(v_lines) = 0 THEN
    RAISE EXCEPTION '%', CASE WHEN p_kind = 'dispatch' THEN 'Everything on this job is already out' ELSE 'Nothing from this job is out' END;
  END IF;
  v_id := fixture_check_save(p_project, p_kind, v_lines, p_note, p_photos);
  UPDATE fixture_checks SET sheet_code = v_code, entered_from = 'paper' WHERE id = v_id;
  IF p_kind = 'return' AND (SELECT status FROM fixture_checks WHERE id = v_id) = 'received' THEN
    PERFORM fixture_return_inspect(v_id, v_insp, 'From store sheet ' || v_code);
  END IF;
  RETURN v_id;
END $f$;

-- The store's view: for each piece type, how many Kuncho has, how many are
-- out and at which jobs, how many wait for repair (damaged on a return with
-- no finished repair work order), how many were lost, and so how many are in.
CREATE OR REPLACE FUNCTION public.fixture_stock()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
BEGIN
  IF NOT fixture_stock_viewer() THEN RAISE EXCEPTION 'Not available'; END IF;
  RETURN COALESCE((
    WITH per_job AS (
      SELECT f.fixture_type_id, f.project_id, s.still_out, s.missing
        FROM project_fixtures f
        CROSS JOIN LATERAL (SELECT x.still_out, x.missing FROM project_fixture_status(f.project_id) x WHERE x.fixture_id = f.id) s
       WHERE f.fixture_type_id IS NOT NULL
    ), repair AS (
      SELECT f.fixture_type_id, sum(l.damaged_qty) AS n
        FROM fixture_check_lines l
        JOIN fixture_checks c ON c.id = l.check_id AND c.kind = 'return' AND c.status = 'inspected'
        JOIN project_fixtures f ON f.id = l.fixture_id
       WHERE f.fixture_type_id IS NOT NULL AND l.damaged_qty > 0
         AND NOT EXISTS (SELECT 1 FROM work_orders w WHERE w.repair_of_check_id = c.id AND w.repair_fixture_id = f.id AND w.status = 'completed')
       GROUP BY f.fixture_type_id
    ), agg AS (
      SELECT t.id, t.name, t.unit, t.owned_qty, t.active, t.note, t.kind, t.details, t.photos, t.made_for_project_id,
             (SELECT project_name FROM projects WHERE id = t.made_for_project_id) AS made_for_name,
             COALESCE((SELECT sum(j.still_out) FROM per_job j WHERE j.fixture_type_id = t.id), 0) AS out_qty,
             COALESCE((SELECT sum(j.missing) FROM per_job j WHERE j.fixture_type_id = t.id), 0) AS lost_qty,
             COALESCE((SELECT r.n FROM repair r WHERE r.fixture_type_id = t.id), 0) AS repair_qty,
             COALESCE((SELECT jsonb_agg(jsonb_build_object('project_id', j.project_id, 'project_name', p.project_name, 'qty', j.still_out) ORDER BY p.project_name)
                         FROM per_job j JOIN projects p ON p.id = j.project_id WHERE j.fixture_type_id = t.id AND j.still_out > 0), '[]'::jsonb) AS at_jobs
        FROM fixture_types t
    )
    SELECT jsonb_agg(jsonb_build_object('id', a.id, 'name', a.name, 'unit', a.unit, 'note', a.note, 'active', a.active,
             'kind', a.kind, 'details', a.details, 'photos', a.photos, 'made_for_project_id', a.made_for_project_id, 'made_for_name', a.made_for_name,
             'owned', a.owned_qty, 'out', a.out_qty, 'repair', a.repair_qty, 'lost', a.lost_qty,
             'in_store', GREATEST(a.owned_qty - a.out_qty - a.repair_qty - a.lost_qty, 0),
             'short', GREATEST(a.out_qty + a.repair_qty + a.lost_qty - a.owned_qty, 0),
             'at', a.at_jobs) ORDER BY a.active DESC, a.name)
      FROM agg a), '[]'::jsonb);
END $f$;

-- How a piece or structure is put together on this job: a note and photos.
CREATE OR REPLACE FUNCTION public.project_fixture_assembly_save(p_fixture uuid, p_note text, p_photos jsonb DEFAULT '[]'::jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE f project_fixtures%ROWTYPE;
BEGIN
  SELECT * INTO f FROM project_fixtures WHERE id = p_fixture;
  IF f.id IS NULL THEN RAISE EXCEPTION 'Fixture not found — refresh'; END IF;
  IF NOT fixture_inspector(f.project_id) THEN RAISE EXCEPTION 'The PM, stock manager or logistics record how it is assembled'; END IF;
  UPDATE project_fixtures SET assembly_note = NULLIF(btrim(p_note), ''), assembly_photos = COALESCE(p_photos, '[]'::jsonb),
         assembly_by_name = (SELECT full_name FROM user_profiles WHERE id = auth.uid()), assembly_at = now()
   WHERE id = p_fixture;
END $f$;

-- A structure newly made in the workshop for an event (615's event pieces)
-- becomes its own stock item: its name, how many, the job it was made for,
-- and the details and photos given here. Once registered, the next job picks
-- it like any other piece.
CREATE OR REPLACE FUNCTION public.fixture_type_from_piece(p_piece uuid, p_name text DEFAULT NULL, p_details text DEFAULT NULL,
  p_photos jsonb DEFAULT '[]'::jsonb, p_owned numeric DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $f$
DECLARE c workshop_package_pieces%ROWTYPE; v_project uuid; v_id uuid; v_name text;
BEGIN
  IF NOT fixture_catalog_editor() THEN RAISE EXCEPTION 'The store, logistics, operations or a PM register new structures'; END IF;
  SELECT * INTO c FROM workshop_package_pieces WHERE id = p_piece;
  IF c.id IS NULL THEN RAISE EXCEPTION 'Piece not found — refresh'; END IF;
  SELECT id INTO v_id FROM fixture_types WHERE made_from_piece_id = p_piece;
  IF v_id IS NOT NULL THEN RAISE EXCEPTION 'Already in fixture stock as %', (SELECT name FROM fixture_types WHERE id = v_id); END IF;
  SELECT project_id INTO v_project FROM workshop_packages WHERE id = c.package_id;
  v_name := COALESCE(NULLIF(btrim(p_name), ''), btrim(c.name));
  v_id := fixture_type_save(NULL, v_name, 'pcs',
            COALESCE(p_owned, c.store_reuse_qty, c.returned_qty, c.quantity, 1), NULL, true, 'structure', p_details, p_photos, v_project);
  UPDATE fixture_types SET made_from_piece_id = p_piece WHERE id = v_id;
  RETURN v_id;
END $f$;

-- Event pieces made in the workshop that aren't in fixture stock yet.
CREATE OR REPLACE FUNCTION public.fixture_new_structures()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $f$
  SELECT CASE WHEN NOT fixture_stock_viewer() THEN '[]'::jsonb ELSE COALESCE(jsonb_agg(jsonb_build_object(
           'piece_id', c.id, 'name', c.name, 'quantity', c.quantity, 'project_id', k.project_id, 'project_name', p.project_name,
           'event_end', k.event_end, 'returned_at', c.returned_at, 'store_outcome', c.store_outcome, 'reuse_qty', c.store_reuse_qty)
           ORDER BY c.returned_at DESC NULLS LAST, c.created_at DESC), '[]'::jsonb) END
    FROM workshop_package_pieces c
    JOIN workshop_packages k ON k.id = c.package_id AND k.is_event
    JOIN projects p ON p.id = k.project_id
   WHERE NOT c.made_before AND NOT c.no_dismantle
     AND COALESCE(c.store_outcome, '') <> 'dispose'
     AND NOT EXISTS (SELECT 1 FROM fixture_types t WHERE t.made_from_piece_id = c.id);
$f$;
