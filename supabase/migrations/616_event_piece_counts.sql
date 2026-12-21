-- 616: event pieces come back in part (615 counted a piece as all or nothing).
--
-- A piece with a count (Letters & Structure, 12 pcs) is brought back by
-- count: how many came back, and why the rest stayed (left at the venue,
-- given to the client, or broken and thrown away there). The store then
-- splits what came back: so many reused, so many to repair, so many disposed.
-- A piece with no count works as before.
--
--   returned_qty / left_qty / left_reason / left_note
--                     on bring back; nothing came back (0) needs no store check
--   store_reuse_qty / store_repair_qty / store_dispose_qty
--                     the store check by count; store_outcome is the one
--                     outcome, or 'mixed' when it is split

ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS returned_qty numeric CHECK (returned_qty IS NULL OR returned_qty >= 0);
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS left_qty numeric CHECK (left_qty IS NULL OR left_qty >= 0);
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS left_reason text CHECK (left_reason IN ('left_at_venue', 'given_to_client', 'broken_thrown'));
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS left_note text;
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS store_reuse_qty numeric CHECK (store_reuse_qty IS NULL OR store_reuse_qty >= 0);
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS store_repair_qty numeric CHECK (store_repair_qty IS NULL OR store_repair_qty >= 0);
ALTER TABLE workshop_package_pieces ADD COLUMN IF NOT EXISTS store_dispose_qty numeric CHECK (store_dispose_qty IS NULL OR store_dispose_qty >= 0);

ALTER TABLE workshop_package_pieces DROP CONSTRAINT IF EXISTS workshop_package_pieces_store_outcome_check;
ALTER TABLE workshop_package_pieces ADD CONSTRAINT workshop_package_pieces_store_outcome_check
  CHECK (store_outcome IN ('reuse', 'repair', 'dispose', 'mixed'));

-- How many came back: what was counted on bring back, else the whole count.
CREATE OR REPLACE FUNCTION workshop_piece_back_count(c workshop_package_pieces)
RETURNS numeric LANGUAGE sql IMMUTABLE AS $$ SELECT COALESCE(c.returned_qty, c.quantity) $$;

-- All of them back (one piece or several, as a whole stand comes back on one
-- truck); undo clears the counts too.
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
         return_trip_id = CASE WHEN p_undo THEN NULL ELSE COALESCE(p_trip, return_trip_id) END,
         returned_qty = CASE WHEN p_undo THEN NULL WHEN returned_at IS NULL THEN quantity ELSE returned_qty END,
         left_qty = CASE WHEN p_undo THEN NULL WHEN returned_at IS NULL THEN CASE WHEN quantity IS NULL THEN NULL ELSE 0 END ELSE left_qty END,
         left_reason = CASE WHEN p_undo THEN NULL ELSE left_reason END,
         left_note = CASE WHEN p_undo THEN NULL ELSE left_note END
   WHERE id = ANY(p_pieces) AND NOT no_dismantle;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'No piece to mark'; END IF;
  RETURN v_n;
END $$;

-- Part of a piece back: how many came back, and why the rest stayed.
-- Counting again (before the store check) corrects it.
CREATE OR REPLACE FUNCTION mark_workshop_piece_returned_count(p_piece uuid, p_back numeric, p_left_reason text DEFAULT NULL,
  p_left_note text DEFAULT NULL, p_trip uuid DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c workshop_package_pieces;
BEGIN
  IF NOT can_return_workshop_piece() THEN RAISE EXCEPTION 'Only PMs, operations and logistics can mark pieces brought back'; END IF;
  SELECT * INTO c FROM workshop_package_pieces WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found'; END IF;
  IF c.no_dismantle THEN RAISE EXCEPTION 'This piece stays at the venue'; END IF;
  IF c.quantity IS NULL THEN RAISE EXCEPTION 'This piece has no count: mark it back as a whole, or give it a count first'; END IF;
  IF c.store_outcome IS NOT NULL THEN RAISE EXCEPTION 'The store has checked it already: take the store check back first'; END IF;
  IF p_back IS NULL OR p_back < 0 OR p_back > c.quantity THEN
    RAISE EXCEPTION 'Between 0 and % came back', c.quantity;
  END IF;
  IF p_back < c.quantity AND (p_left_reason IS NULL OR p_left_reason NOT IN ('left_at_venue', 'given_to_client', 'broken_thrown')) THEN
    RAISE EXCEPTION 'Say why the rest stayed';
  END IF;
  UPDATE workshop_package_pieces
     SET returned_at = COALESCE(returned_at, now()),
         returned_by_name = COALESCE(returned_by_name, workshop_writer_name()),
         return_trip_id = COALESCE(p_trip, return_trip_id),
         returned_qty = p_back,
         left_qty = c.quantity - p_back,
         left_reason = CASE WHEN p_back < c.quantity THEN p_left_reason END,
         left_note = CASE WHEN p_back < c.quantity THEN NULLIF(btrim(p_left_note), '') END
   WHERE id = p_piece;
END $$;

-- The store check, one outcome for each piece (and for each piece's whole
-- count back). Nothing back means nothing to check.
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
  IF NOT p_undo AND EXISTS (SELECT 1 FROM workshop_package_pieces WHERE id = ANY(p_pieces) AND returned_qty = 0) THEN
    RAISE EXCEPTION 'Nothing of it came back: there is nothing to check';
  END IF;
  UPDATE workshop_package_pieces c
     SET store_outcome = CASE WHEN p_undo THEN NULL ELSE p_outcome END,
         store_note = CASE WHEN p_undo THEN NULL ELSE NULLIF(btrim(p_note), '') END,
         store_checked_at = CASE WHEN p_undo THEN NULL ELSE now() END,
         store_checked_by_name = CASE WHEN p_undo THEN NULL ELSE workshop_writer_name() END,
         store_reuse_qty = CASE WHEN NOT p_undo AND p_outcome = 'reuse' THEN workshop_piece_back_count(c) END,
         store_repair_qty = CASE WHEN NOT p_undo AND p_outcome = 'repair' THEN workshop_piece_back_count(c) END,
         store_dispose_qty = CASE WHEN NOT p_undo AND p_outcome = 'dispose' THEN workshop_piece_back_count(c) END
   WHERE id = ANY(p_pieces);
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF v_n = 0 THEN RAISE EXCEPTION 'Piece not found'; END IF;
  RETURN v_n;
END $$;

-- The store check by count: what came back, split. A note is needed when any
-- is disposed (why) and helps for repair (what is broken) and reuse (where).
CREATE OR REPLACE FUNCTION check_workshop_piece_counts(p_piece uuid, p_reuse numeric, p_repair numeric, p_dispose numeric, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE c workshop_package_pieces; v_back numeric; v_r numeric := COALESCE(p_reuse, 0); v_p numeric := COALESCE(p_repair, 0); v_d numeric := COALESCE(p_dispose, 0);
BEGIN
  IF NOT can_check_workshop_piece_in_store() THEN RAISE EXCEPTION 'Only the store, PMs and operations can check pieces in'; END IF;
  SELECT * INTO c FROM workshop_package_pieces WHERE id = p_piece;
  IF NOT FOUND THEN RAISE EXCEPTION 'Piece not found'; END IF;
  IF c.returned_at IS NULL THEN RAISE EXCEPTION 'Mark it brought back first'; END IF;
  v_back := workshop_piece_back_count(c);
  IF v_back IS NULL THEN RAISE EXCEPTION 'This piece has no count: check it as a whole'; END IF;
  IF v_back = 0 THEN RAISE EXCEPTION 'Nothing of it came back: there is nothing to check'; END IF;
  IF v_r < 0 OR v_p < 0 OR v_d < 0 THEN RAISE EXCEPTION 'A count cannot be below 0'; END IF;
  IF v_r + v_p + v_d <> v_back THEN RAISE EXCEPTION '% came back: reuse, repair and dispose must add up to %', v_back, v_back; END IF;
  IF v_d > 0 AND NULLIF(btrim(p_note), '') IS NULL THEN RAISE EXCEPTION 'Say why some are disposed'; END IF;
  UPDATE workshop_package_pieces
     SET store_reuse_qty = v_r, store_repair_qty = v_p, store_dispose_qty = v_d,
         store_outcome = CASE WHEN v_r = v_back THEN 'reuse' WHEN v_p = v_back THEN 'repair' WHEN v_d = v_back THEN 'dispose' ELSE 'mixed' END,
         store_note = NULLIF(btrim(p_note), ''),
         store_checked_at = now(),
         store_checked_by_name = workshop_writer_name()
   WHERE id = p_piece;
END $$;

REVOKE ALL ON FUNCTION workshop_piece_back_count(workshop_package_pieces) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION mark_workshop_piece_returned_count(uuid, numeric, text, text, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION check_workshop_piece_counts(uuid, numeric, numeric, numeric, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION workshop_piece_back_count(workshop_package_pieces) TO authenticated;
GRANT EXECUTE ON FUNCTION mark_workshop_piece_returned_count(uuid, numeric, text, text, uuid) TO authenticated;
GRANT EXECUTE ON FUNCTION check_workshop_piece_counts(uuid, numeric, numeric, numeric, text) TO authenticated;

-- The store reminder skips a piece of which nothing came back.
CREATE OR REPLACE FUNCTION work_plan_event_nudge()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE r record; v_n int := 0; v_today date := addis_today();
        v_week date := addis_today() - (extract(isodow FROM addis_today())::int - 1);
BEGIN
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

  FOR r IN
    SELECT k.id, btrim(p.project_name) AS project, count(*) AS n, max(s.user_id::text)::uuid AS pm
      FROM workshop_packages k
      JOIN projects p ON p.id = k.project_id
      LEFT JOIN staff s ON s.id = p.project_manager_id
      JOIN workshop_package_pieces c ON c.package_id = k.id
     WHERE k.is_event AND c.returned_at IS NOT NULL AND c.store_outcome IS NULL AND c.returned_at < now() - interval '2 days'
       AND COALESCE(c.returned_qty, 1) > 0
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

-- Pieces already marked back with a count: all of it came back, as 615 recorded.
UPDATE workshop_package_pieces SET returned_qty = quantity, left_qty = 0
 WHERE returned_at IS NOT NULL AND quantity IS NOT NULL AND returned_qty IS NULL;
