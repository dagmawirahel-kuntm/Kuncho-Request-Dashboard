-- 606: the workshop job of a project — its work orders as stages.
--
-- A project's workshop work is one job (the "workshop package"): the pieces
-- being made (barstools, Wanza works, a sofa) and, for each, the stages they
-- go through. Every work order already raised is one stage of it, given to
-- the lead for that trade: Birhanu's steel works is fabrication, Werku's
-- finishing & painting is finishing. QC and delivery are signed on the piece.
--
--   workshop_packages        one per project
--   workshop_package_pieces  the pieces of a package, in order, with their
--                            QC sign-off and delivery
--   work_orders.package_piece_id / package_stage / after_work_order_id
--                            where a work order sits, and the one it waits for
--
-- "Waits for" is only flagged, never enforced: a finishing order can start
-- before its fabrication is closed, and the page says so.
-- PMs and operations (and admin/executive) start a package and arrange it.

CREATE TABLE IF NOT EXISTS workshop_packages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id      uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  title           text NOT NULL DEFAULT 'Workshop job',
  target_date     date,
  note            text,
  created_by      uuid DEFAULT auth.uid(),
  created_by_name text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS workshop_packages_one_per_project ON workshop_packages (project_id);

CREATE TABLE IF NOT EXISTS workshop_package_pieces (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  package_id          uuid NOT NULL REFERENCES workshop_packages(id) ON DELETE CASCADE,
  name                text NOT NULL CHECK (btrim(name) <> ''),
  quantity            numeric CHECK (quantity IS NULL OR quantity > 0),
  sort_order          int NOT NULL DEFAULT 0,
  -- Fabrication happened before the system, or this piece has no finishing.
  made_before         boolean NOT NULL DEFAULT false,
  no_finishing        boolean NOT NULL DEFAULT false,
  qc_signed_at        timestamptz,
  qc_signed_by        uuid,
  qc_signed_by_name   text,
  qc_note             text,
  delivered_at        timestamptz,
  delivered_by_name   text,
  delivery_trip_id    uuid REFERENCES transportation_requests(id) ON DELETE SET NULL,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workshop_package_pieces_pkg ON workshop_package_pieces (package_id, sort_order);

ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS package_piece_id uuid REFERENCES workshop_package_pieces(id) ON DELETE SET NULL;
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS package_stage text CHECK (package_stage IN ('fabrication', 'finishing'));
ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS after_work_order_id uuid REFERENCES work_orders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS work_orders_package_piece ON work_orders (package_piece_id) WHERE package_piece_id IS NOT NULL;
ALTER TABLE work_orders DROP CONSTRAINT IF EXISTS work_orders_after_not_self;
ALTER TABLE work_orders ADD CONSTRAINT work_orders_after_not_self CHECK (after_work_order_id IS DISTINCT FROM id);

ALTER TABLE workshop_packages ENABLE ROW LEVEL SECURITY;
ALTER TABLE workshop_package_pieces ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS workshop_packages_read ON workshop_packages;
CREATE POLICY workshop_packages_read ON workshop_packages FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS workshop_package_pieces_read ON workshop_package_pieces;
CREATE POLICY workshop_package_pieces_read ON workshop_package_pieces FOR SELECT TO authenticated USING (true);
-- Writes go through the functions below.

-- PMs and operations arrange the workshop job; admin and executive too.
CREATE OR REPLACE FUNCTION can_arrange_workshop_package()
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT COALESCE(get_user_role()::text IN ('admin', 'executive', 'operations_manager', 'project_manager'), false) OR COALESCE(is_ops_manager(), false)
$$;

CREATE OR REPLACE FUNCTION workshop_writer_name()
RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT full_name FROM user_profiles WHERE id = auth.uid()
$$;

-- Start (or update) the project's workshop job.
CREATE OR REPLACE FUNCTION save_workshop_package(p_project uuid, p_title text DEFAULT NULL, p_target date DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange the workshop job'; END IF;
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = p_project) THEN RAISE EXCEPTION 'Project not found'; END IF;
  INSERT INTO workshop_packages (project_id, title, target_date, note, created_by_name)
  VALUES (p_project, COALESCE(NULLIF(btrim(p_title), ''), 'Workshop job'), p_target, NULLIF(btrim(p_note), ''), workshop_writer_name())
  ON CONFLICT (project_id) DO UPDATE
    SET title = COALESCE(NULLIF(btrim(p_title), ''), workshop_packages.title),
        target_date = p_target, note = NULLIF(btrim(p_note), ''), updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;

-- Add or rename a piece. p_id NULL adds one at the end.
CREATE OR REPLACE FUNCTION save_workshop_piece(p_package uuid, p_id uuid, p_name text, p_quantity numeric DEFAULT NULL,
  p_made_before boolean DEFAULT false, p_no_finishing boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange the workshop job'; END IF;
  IF NULLIF(btrim(p_name), '') IS NULL THEN RAISE EXCEPTION 'Name the piece'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO workshop_package_pieces (package_id, name, quantity, made_before, no_finishing, sort_order)
    VALUES (p_package, btrim(p_name), p_quantity, COALESCE(p_made_before, false), COALESCE(p_no_finishing, false),
            COALESCE((SELECT max(sort_order) + 1 FROM workshop_package_pieces WHERE package_id = p_package), 0))
    RETURNING id INTO v_id;
  ELSE
    UPDATE workshop_package_pieces
       SET name = btrim(p_name), quantity = p_quantity, made_before = COALESCE(p_made_before, false), no_finishing = COALESCE(p_no_finishing, false)
     WHERE id = p_id AND package_id = p_package
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Piece not found'; END IF;
  END IF;
  RETURN v_id;
END $$;

-- Take a piece off; its work orders stay, unplaced.
CREATE OR REPLACE FUNCTION remove_workshop_piece(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange the workshop job'; END IF;
  UPDATE work_orders SET package_piece_id = NULL, package_stage = NULL WHERE package_piece_id = p_id;
  DELETE FROM workshop_package_pieces WHERE id = p_id;
END $$;

-- Put a work order on a piece at a stage, and say which order it comes
-- after. p_piece NULL takes it off the job.
CREATE OR REPLACE FUNCTION place_work_order(p_wo uuid, p_piece uuid, p_stage text, p_after uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_project uuid; v_pkg_project uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange the workshop job'; END IF;
  SELECT project_id INTO v_project FROM work_orders WHERE id = p_wo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
  IF p_piece IS NULL THEN
    UPDATE work_orders SET package_piece_id = NULL, package_stage = NULL, after_work_order_id = NULL WHERE id = p_wo;
    RETURN;
  END IF;
  IF p_stage NOT IN ('fabrication', 'finishing') THEN RAISE EXCEPTION 'A work order is fabrication or finishing'; END IF;
  SELECT k.project_id INTO v_pkg_project FROM workshop_package_pieces c JOIN workshop_packages k ON k.id = c.package_id WHERE c.id = p_piece;
  IF v_pkg_project IS NULL THEN RAISE EXCEPTION 'Piece not found'; END IF;
  IF v_pkg_project IS DISTINCT FROM v_project THEN RAISE EXCEPTION 'That work order is on another project'; END IF;
  IF p_after = p_wo THEN RAISE EXCEPTION 'A work order cannot wait for itself'; END IF;
  IF p_after IS NOT NULL AND NOT EXISTS (SELECT 1 FROM work_orders WHERE id = p_after AND project_id = v_project) THEN
    RAISE EXCEPTION 'It can only wait for a work order on the same project';
  END IF;
  -- No loops: what p_after waits for, all the way back, must not be this one.
  IF p_after IS NOT NULL AND EXISTS (
    WITH RECURSIVE back(id) AS (
      SELECT after_work_order_id FROM work_orders WHERE id = p_after
      UNION SELECT w.after_work_order_id FROM work_orders w JOIN back b ON w.id = b.id WHERE w.after_work_order_id IS NOT NULL
    ) SELECT 1 FROM back WHERE id = p_wo) THEN
    RAISE EXCEPTION 'That would make the two wait for each other';
  END IF;
  UPDATE work_orders SET package_piece_id = p_piece, package_stage = p_stage, after_work_order_id = p_after WHERE id = p_wo;
END $$;

-- QC on a piece: signed by the PM, operations or admin. p_undo clears it.
CREATE OR REPLACE FUNCTION sign_workshop_piece_qc(p_piece uuid, p_note text DEFAULT NULL, p_undo boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can sign off QC'; END IF;
  UPDATE workshop_package_pieces
     SET qc_signed_at = CASE WHEN p_undo THEN NULL ELSE now() END,
         qc_signed_by = CASE WHEN p_undo THEN NULL ELSE auth.uid() END,
         qc_signed_by_name = CASE WHEN p_undo THEN NULL ELSE workshop_writer_name() END,
         qc_note = CASE WHEN p_undo THEN NULL ELSE NULLIF(btrim(p_note), '') END
   WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found'; END IF;
END $$;

-- Delivered (optionally with the trip that took it). p_undo clears it.
CREATE OR REPLACE FUNCTION mark_workshop_piece_delivered(p_piece uuid, p_trip uuid DEFAULT NULL, p_undo boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can mark a piece delivered'; END IF;
  UPDATE workshop_package_pieces
     SET delivered_at = CASE WHEN p_undo THEN NULL ELSE now() END,
         delivered_by_name = CASE WHEN p_undo THEN NULL ELSE workshop_writer_name() END,
         delivery_trip_id = CASE WHEN p_undo THEN NULL ELSE p_trip END
   WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found'; END IF;
END $$;

REVOKE ALL ON FUNCTION save_workshop_package(uuid, text, date, text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION save_workshop_piece(uuid, uuid, text, numeric, boolean, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION remove_workshop_piece(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION place_work_order(uuid, uuid, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION sign_workshop_piece_qc(uuid, text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION mark_workshop_piece_delivered(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION save_workshop_package(uuid, text, date, text) TO authenticated;
GRANT EXECUTE ON FUNCTION save_workshop_piece(uuid, uuid, text, numeric, boolean, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION remove_workshop_piece(uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION place_work_order(uuid, uuid, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION sign_workshop_piece_qc(uuid, text, boolean) TO authenticated;
GRANT EXECUTE ON FUNCTION mark_workshop_piece_delivered(uuid, uuid, boolean) TO authenticated;
