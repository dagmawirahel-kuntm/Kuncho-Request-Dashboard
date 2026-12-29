-- 629: confirming that a work order has started.
--
-- An order only moved to In progress when somebody recorded more than 0%, a
-- day on site or paid work. Work that has started but has nothing to measure
-- yet stayed "Not started", with no way to say otherwise.
--
--   work_orders.started_on   the day the work began (null: not recorded)
--   start_work_order()       the Start button: the lead, the crew, the site's
--                            team or operations confirm it, with the day, and
--                            a note or photo if there is one. On an order that
--                            is already going it records or corrects the day.
--
-- The other ways an order starts (first progress, a day on site, the workshop
-- sheet, paid work) stamp the day by themselves. Moving an order back to Not
-- started clears it. Orders already going keep no date until someone sets it.

ALTER TABLE work_orders ADD COLUMN IF NOT EXISTS started_on date;
COMMENT ON COLUMN work_orders.started_on IS 'The day the work began. Null: not started, or started before 629 and not recorded.';

CREATE OR REPLACE FUNCTION trg_stamp_order_start() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  IF NEW.status = 'requested' THEN
    NEW.started_on := NULL;
  ELSIF NEW.status = 'in_progress' AND NEW.started_on IS NULL
        AND (TG_OP = 'INSERT' OR OLD.status = 'requested') THEN
    NEW.started_on := addis_today();
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS stamp_order_start ON work_orders;
CREATE TRIGGER stamp_order_start BEFORE INSERT OR UPDATE OF status ON work_orders
  FOR EACH ROW EXECUTE FUNCTION trg_stamp_order_start();

CREATE OR REPLACE FUNCTION start_work_order(p_wo uuid, p_on date DEFAULT NULL, p_note text DEFAULT NULL, p_photo text DEFAULT NULL)
RETURNS date
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  w    work_orders%ROWTYPE;
  v_on date := COALESCE(p_on, addis_today());
BEGIN
  SELECT * INTO w FROM work_orders WHERE id = p_wo FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Work order not found'; END IF;
  IF NOT (can_run_work_order(p_wo) OR works_on_work_order(p_wo)) THEN
    RAISE EXCEPTION 'Only the people on this job, the site''s team or operations can start it';
  END IF;
  IF w.status IN ('completed', 'cancelled') THEN RAISE EXCEPTION 'This work order is %; reopen it first', w.status; END IF;
  IF v_on > addis_today() THEN RAISE EXCEPTION 'That day hasn''t come yet'; END IF;
  -- Tapped twice, or by two people: the first one stands.
  IF w.status = 'in_progress' AND (p_on IS NULL OR w.started_on = v_on) THEN RETURN w.started_on; END IF;

  UPDATE work_orders SET status = 'in_progress', started_on = v_on WHERE id = p_wo;
  INSERT INTO wo_progress_updates (work_order_id, progress_pct, note, photos, updated_by_staff_id)
  VALUES (p_wo, COALESCE(w.current_progress_pct, 0),
          CASE WHEN w.status = 'requested' THEN 'Work started' ELSE 'Start day set to' END
            || CASE WHEN w.status = 'in_progress' OR v_on <> addis_today() THEN ' ' || to_char(v_on, 'FMDD Mon YYYY') ELSE '' END
            || COALESCE(' — ' || NULLIF(btrim(p_note), ''), ''),
          CASE WHEN p_photo IS NOT NULL THEN jsonb_build_array(p_photo) END, current_staff_id());
  RETURN v_on;
END $$;

REVOKE ALL ON FUNCTION start_work_order(uuid, date, text, text) FROM public, anon;
GRANT EXECUTE ON FUNCTION start_work_order(uuid, date, text, text) TO authenticated;
