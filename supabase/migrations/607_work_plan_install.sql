-- 607: work plans (606, first called workshop packages) take site work too.
--
-- The stages run Fabrication → Finishing → Delivery → Install → QC, one way
-- for the workshop and for site work. QC is the last check, wherever the
-- piece ends up. A piece marks any stage it doesn't need: a gypsum ceiling
-- built on site has no fabrication and no delivery; a sofa has no finishing
-- and no install. Work orders can now be the install stage of a piece.
-- The functions' messages say "work plan".

ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS no_delivery boolean NOT NULL DEFAULT false;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS no_install boolean NOT NULL DEFAULT false;

ALTER TABLE work_orders DROP CONSTRAINT IF EXISTS work_orders_package_stage_check;
ALTER TABLE work_orders ADD CONSTRAINT work_orders_package_stage_check CHECK (package_stage IN ('fabrication', 'finishing', 'install'));

CREATE OR REPLACE FUNCTION save_workshop_package(p_project uuid, p_title text DEFAULT NULL, p_target date DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  IF NOT EXISTS (SELECT 1 FROM projects WHERE id = p_project) THEN RAISE EXCEPTION 'Project not found'; END IF;
  INSERT INTO workshop_packages (project_id, title, target_date, note, created_by_name)
  VALUES (p_project, COALESCE(NULLIF(btrim(p_title), ''), 'Work plan'), p_target, NULLIF(btrim(p_note), ''), workshop_writer_name())
  ON CONFLICT (project_id) DO UPDATE
    SET title = COALESCE(NULLIF(btrim(p_title), ''), workshop_packages.title),
        target_date = p_target, note = NULLIF(btrim(p_note), ''), updated_at = now()
  RETURNING id INTO v_id;
  RETURN v_id;
END $$;
ALTER TABLE workshop_packages ALTER COLUMN title SET DEFAULT 'Work plan';
UPDATE workshop_packages SET title = 'Work plan' WHERE title = 'Workshop job';

DROP FUNCTION IF EXISTS save_workshop_piece(uuid, uuid, text, numeric, boolean, boolean);
CREATE OR REPLACE FUNCTION save_workshop_piece(p_package uuid, p_id uuid, p_name text, p_quantity numeric DEFAULT NULL,
  p_made_before boolean DEFAULT false, p_no_finishing boolean DEFAULT false, p_no_delivery boolean DEFAULT false, p_no_install boolean DEFAULT false)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_id uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  IF NULLIF(btrim(p_name), '') IS NULL THEN RAISE EXCEPTION 'Name the piece'; END IF;
  IF p_id IS NULL THEN
    INSERT INTO workshop_package_pieces (package_id, name, quantity, made_before, no_finishing, no_delivery, no_install, sort_order)
    VALUES (p_package, btrim(p_name), p_quantity, COALESCE(p_made_before, false), COALESCE(p_no_finishing, false),
            COALESCE(p_no_delivery, false), COALESCE(p_no_install, false),
            COALESCE((SELECT max(sort_order) + 1 FROM workshop_package_pieces WHERE package_id = p_package), 0))
    RETURNING id INTO v_id;
  ELSE
    UPDATE workshop_package_pieces
       SET name = btrim(p_name), quantity = p_quantity, made_before = COALESCE(p_made_before, false), no_finishing = COALESCE(p_no_finishing, false),
           no_delivery = COALESCE(p_no_delivery, false), no_install = COALESCE(p_no_install, false)
     WHERE id = p_id AND package_id = p_package
    RETURNING id INTO v_id;
    IF v_id IS NULL THEN RAISE EXCEPTION 'Piece not found'; END IF;
  END IF;
  RETURN v_id;
END $$;

CREATE OR REPLACE FUNCTION remove_workshop_piece(p_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  UPDATE work_orders SET package_piece_id = NULL, package_stage = NULL WHERE package_piece_id = p_id;
  DELETE FROM workshop_package_pieces WHERE id = p_id;
END $$;

CREATE OR REPLACE FUNCTION place_work_order(p_wo uuid, p_piece uuid, p_stage text, p_after uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v_project uuid; v_pkg_project uuid;
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can arrange a work plan'; END IF;
  SELECT project_id INTO v_project FROM work_orders WHERE id = p_wo;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
  IF p_piece IS NULL THEN
    UPDATE work_orders SET package_piece_id = NULL, package_stage = NULL, after_work_order_id = NULL WHERE id = p_wo;
    RETURN;
  END IF;
  IF p_stage IS NULL OR p_stage NOT IN ('fabrication', 'finishing', 'install') THEN RAISE EXCEPTION 'A work order is fabrication, finishing or install'; END IF;
  SELECT k.project_id INTO v_pkg_project FROM workshop_package_pieces c JOIN workshop_packages k ON k.id = c.package_id WHERE c.id = p_piece;
  IF v_pkg_project IS NULL THEN RAISE EXCEPTION 'Piece not found'; END IF;
  IF v_pkg_project IS DISTINCT FROM v_project THEN RAISE EXCEPTION 'That work order is on another project'; END IF;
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
  UPDATE work_orders SET package_piece_id = p_piece, package_stage = p_stage, after_work_order_id = p_after WHERE id = p_wo;
END $$;

CREATE OR REPLACE FUNCTION sign_workshop_piece_qc(p_piece uuid, p_note text DEFAULT NULL, p_undo boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can sign off QC on a work plan'; END IF;
  UPDATE workshop_package_pieces
     SET qc_signed_at = CASE WHEN p_undo THEN NULL ELSE now() END,
         qc_signed_by = CASE WHEN p_undo THEN NULL ELSE auth.uid() END,
         qc_signed_by_name = CASE WHEN p_undo THEN NULL ELSE workshop_writer_name() END,
         qc_note = CASE WHEN p_undo THEN NULL ELSE NULLIF(btrim(p_note), '') END
   WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found'; END IF;
END $$;

CREATE OR REPLACE FUNCTION mark_workshop_piece_delivered(p_piece uuid, p_trip uuid DEFAULT NULL, p_undo boolean DEFAULT false)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NOT can_arrange_workshop_package() THEN RAISE EXCEPTION 'Only PMs and operations can mark a piece of a work plan delivered'; END IF;
  UPDATE workshop_package_pieces
     SET delivered_at = CASE WHEN p_undo THEN NULL ELSE now() END,
         delivered_by_name = CASE WHEN p_undo THEN NULL ELSE workshop_writer_name() END,
         delivery_trip_id = CASE WHEN p_undo THEN NULL ELSE p_trip END
   WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found'; END IF;
END $$;

REVOKE ALL ON FUNCTION save_workshop_piece(uuid, uuid, text, numeric, boolean, boolean, boolean, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION save_workshop_piece(uuid, uuid, text, numeric, boolean, boolean, boolean, boolean) TO authenticated;
