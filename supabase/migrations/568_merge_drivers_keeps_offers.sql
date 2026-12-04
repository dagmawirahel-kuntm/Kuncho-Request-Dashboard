-- 568: Merging two driver entries keeps their offers, trip steps, vendor
-- regulars and stand.
--
-- merge_transport_drivers (529) moved trips, quotes and goods received, then
-- deleted the extra entry. Tables added since (565, 566) cascade or null out
-- on that delete, so a merge would quietly drop the merged driver's offers,
-- the driver on his trip steps, and logistics' "regular for" choices. Now
-- they move to the kept driver too, and a stand the driver or logistics
-- gave wins over one worked out from history.
CREATE OR REPLACE FUNCTION public.merge_transport_drivers(p_keep uuid, p_merge uuid[])
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $f$
DECLARE k transport_drivers; d transport_drivers; v_id uuid; n int := 0;
BEGIN
  IF NOT can_manage_drivers() THEN RAISE EXCEPTION 'Only logistics, procurement, finance or management can merge drivers'; END IF;
  SELECT * INTO k FROM transport_drivers WHERE id = p_keep FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Driver not found'; END IF;
  FOREACH v_id IN ARRAY COALESCE(p_merge, '{}') LOOP
    CONTINUE WHEN v_id = p_keep;
    SELECT * INTO d FROM transport_drivers WHERE id = v_id FOR UPDATE;
    CONTINUE WHEN NOT FOUND;
    UPDATE transportation_requests SET hired_driver_id = p_keep WHERE hired_driver_id = v_id;
    UPDATE transport_quotes        SET driver_id = p_keep       WHERE driver_id = v_id;
    UPDATE goods_received_notes    SET hired_driver_id = p_keep WHERE hired_driver_id = v_id;
    UPDATE transport_job_events    SET driver_id = p_keep       WHERE driver_id = v_id;
    -- one offer per job and driver: a job both were offered keeps the kept one's
    UPDATE transport_offers o SET driver_id = p_keep
     WHERE o.driver_id = v_id AND NOT EXISTS (SELECT 1 FROM transport_offers x WHERE x.job_id = o.job_id AND x.driver_id = p_keep);
    INSERT INTO transport_driver_vendors (driver_id, vendor_id, is_regular, set_by, set_at)
    SELECT p_keep, m.vendor_id, m.is_regular, m.set_by, m.set_at FROM transport_driver_vendors m WHERE m.driver_id = v_id
    ON CONFLICT (driver_id, vendor_id) DO NOTHING;
    DELETE FROM transport_drivers WHERE id = v_id;
    UPDATE transport_drivers SET
      phone          = COALESCE(phone, d.phone),
      plate_number   = COALESCE(plate_number, d.plate_number),
      vehicle_class  = COALESCE(vehicle_class, d.vehicle_class),
      usual_vendor_id = COALESCE(usual_vendor_id, d.usual_vendor_id),
      payout_method  = COALESCE(payout_method, d.payout_method),
      bank_name      = COALESCE(bank_name, d.bank_name),
      account_number = COALESCE(account_number, d.account_number),
      account_name   = COALESCE(account_name, d.account_name),
      licence_number = COALESCE(licence_number, d.licence_number),
      owner_name     = COALESCE(owner_name, d.owner_name),
      home_area      = COALESCE(home_area, d.home_area),
      notes          = NULLIF(concat_ws(E'\n', notes, d.notes), ''),
      is_active      = is_active OR d.is_active,
      -- a stand someone said wins over one worked out from history
      base_location_id = CASE WHEN COALESCE(base_source, 'history') = 'history' AND d.base_source IN ('driver', 'logistics') THEN d.base_location_id ELSE base_location_id END,
      base_lat         = CASE WHEN COALESCE(base_source, 'history') = 'history' AND d.base_source IN ('driver', 'logistics') THEN d.base_lat ELSE base_lat END,
      base_lng         = CASE WHEN COALESCE(base_source, 'history') = 'history' AND d.base_source IN ('driver', 'logistics') THEN d.base_lng ELSE base_lng END,
      base_set_at      = CASE WHEN COALESCE(base_source, 'history') = 'history' AND d.base_source IN ('driver', 'logistics') THEN d.base_set_at ELSE base_set_at END,
      base_source      = CASE WHEN COALESCE(base_source, 'history') = 'history' AND d.base_source IN ('driver', 'logistics') THEN d.base_source ELSE base_source END,
      updated_at     = now()
    WHERE id = p_keep;
    n := n + 1;
  END LOOP;
  -- with the trips together, the stand from history may change
  PERFORM transport_infer_driver_base(p_keep);
  RETURN n;
END $f$;
