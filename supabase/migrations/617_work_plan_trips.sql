-- 617: trips booked from a work plan know their pieces.
--
-- "Book the trip" on a work plan (606 delivery, 615 bring back) opened the
-- trip form, but the trip was never tied to the pieces: the plan kept saying
-- "ready to deliver" or "to bring back" after the trip was done. Now:
--
--   link_trip_to_workshop_pieces   the trip form ties a new trip to the
--                                  pieces it was booked for (delivery or
--                                  return leg)
--   trip done                      the pieces are delivered, or back at the
--                                  workshop (with their whole count, which
--                                  can be counted again before the store check)
--   trip cancelled                 the pieces are free to book again

CREATE OR REPLACE FUNCTION link_trip_to_workshop_pieces(p_trip uuid, p_pieces uuid[], p_leg text)
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE t transportation_requests; v_n int;
BEGIN
  IF p_leg NOT IN ('delivery', 'return') THEN RAISE EXCEPTION 'A trip takes pieces out (delivery) or brings them back (return)'; END IF;
  SELECT * INTO t FROM transportation_requests WHERE id = p_trip;
  IF NOT FOUND THEN RAISE EXCEPTION 'Trip not found'; END IF;
  IF NOT (t.requested_by_id = auth.uid() OR can_return_workshop_piece()) THEN
    RAISE EXCEPTION 'Only whoever booked the trip, PMs, operations and logistics can tie it to pieces';
  END IF;
  IF p_leg = 'delivery' THEN
    UPDATE workshop_package_pieces c SET delivery_trip_id = p_trip
      FROM workshop_packages k
     WHERE k.id = c.package_id AND k.project_id = t.project_id AND c.id = ANY(p_pieces) AND c.delivered_at IS NULL AND NOT c.no_delivery;
  ELSE
    UPDATE workshop_package_pieces c SET return_trip_id = p_trip
      FROM workshop_packages k
     WHERE k.id = c.package_id AND k.project_id = t.project_id AND c.id = ANY(p_pieces) AND c.returned_at IS NULL AND NOT c.no_dismantle;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  IF t.job_status = 'completed' THEN PERFORM workshop_pieces_trip_done(p_trip, t.request_name); END IF;
  RETURN v_n;
END $$;

-- The pieces on a trip that is done: delivered, or back at the workshop.
CREATE OR REPLACE FUNCTION workshop_pieces_trip_done(p_trip uuid, p_name text)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path TO 'public' AS $$
  UPDATE workshop_package_pieces SET delivered_at = now(), delivered_by_name = left('Trip: ' || COALESCE(p_name, 'done'), 120)
   WHERE delivery_trip_id = p_trip AND delivered_at IS NULL;
  UPDATE workshop_package_pieces SET returned_at = now(), returned_by_name = left('Trip: ' || COALESCE(p_name, 'done'), 120),
         returned_qty = quantity, left_qty = CASE WHEN quantity IS NULL THEN NULL ELSE 0 END
   WHERE return_trip_id = p_trip AND returned_at IS NULL AND NOT no_dismantle;
$$;

CREATE OR REPLACE FUNCTION workshop_pieces_follow_trip()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  IF NEW.job_status = 'completed' AND OLD.job_status IS DISTINCT FROM 'completed' THEN
    PERFORM workshop_pieces_trip_done(NEW.id, NEW.request_name);
  ELSIF NEW.job_status = 'cancelled' AND OLD.job_status IS DISTINCT FROM 'cancelled' THEN
    UPDATE workshop_package_pieces SET delivery_trip_id = NULL WHERE delivery_trip_id = NEW.id AND delivered_at IS NULL;
    UPDATE workshop_package_pieces SET return_trip_id = NULL WHERE return_trip_id = NEW.id AND returned_at IS NULL;
  END IF;
  RETURN NULL;
END $$;

DROP TRIGGER IF EXISTS trg_workshop_pieces_follow_trip ON transportation_requests;
CREATE TRIGGER trg_workshop_pieces_follow_trip AFTER UPDATE OF job_status ON transportation_requests
  FOR EACH ROW EXECUTE FUNCTION workshop_pieces_follow_trip();

REVOKE ALL ON FUNCTION link_trip_to_workshop_pieces(uuid, uuid[], text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION workshop_pieces_trip_done(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION workshop_pieces_follow_trip() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION link_trip_to_workshop_pieces(uuid, uuid[], text) TO authenticated;
