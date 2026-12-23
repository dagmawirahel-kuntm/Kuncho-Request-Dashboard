-- 621: The technician's asset list (Kuncho_Asset_material_list.xlsx, 23 Dec 2026) into the machine list.
-- 78 machines and tools. Motors are written on the machine they belong to; three numbered rows with nothing in them
-- (43, 44, 61) are left out. Purchases are linked where the kind, brand and date match a purchase order.
-- The 14 problems he noted are repair jobs for the technician, who now looks after mechanical as well as electrical.
-- Runs once: nothing happens if the machine list already has anything in it.
DO $do$
DECLARE
  v_place uuid := (SELECT id FROM properties WHERE property_name = 'Main Workshop' LIMIT 1);
  v_tech uuid := (SELECT staff_id FROM maint_trade_people WHERE trade = 'electrical' ORDER BY sort_order, staff_id LIMIT 1);
  -- row | name | kind | t(ool) or m(achine) | trade | make | model | serial | power | condition | bought | to check | where | note | purchase order | its line
  v_list text := $list$
7|Compressor 300 L|Compressor|m|mechanical|Cruiser||||good
8|Compressor 100 L|Compressor|m|mechanical|||||fair||plate
9|Compressor 50 L|Compressor|m|mechanical|Cruiser|FAST2050EU||silent|new|2026-09-07||On site||PO-2026-0129|Compressor 50L
10|Compressor 50 L|Compressor|m|mechanical|Cruiser|ZA2050EU|||new|2026-09-07||||PO-2026-0129|Compressor 50L
11|Compressor 50 L|Compressor|m|mechanical|Cruiser||2025090936|2 Piston|good
12|Compressor 50 L|Compressor|m|mechanical|Rambo|ZBM 50|||good
13|Compressor 50 L|Compressor|m|mechanical|Cruiser
14|Unnamed machine (listed with the compressors)|Compressor|m|mechanical|||||||The list only says 'xxx': say what it is, and its make and model.
16|Generator|Generator and batteries|m|electrical|||||fair||plate
17|Battery 12V 120AH|Generator and batteries|m|electrical||||12V 120AH|new|2026-09-23|plate|||PO-2026-0224|12v 120a
18|Battery 12V 90AH|Generator and batteries|m|electrical|Rock||R90/91/07/205425|12V 90AH
19|Battery|Generator and batteries|m|electrical|GS||95E41R
21|CNC|Workshop machine|m|mechanical|||||good||plate
22|Table saw|Workshop machine|m|mechanical||MJ-45|||good||||Big motor: YE-112-2K, good. Small motor: excellent.
25|Table saw|Workshop machine|m|mechanical|||||good||plate||Motor: good; the pulley needs changing.
27|Dust collector (small)|Workshop machine|m|mechanical|||||||plate||Motor: YL-100-2-80, at the repair shop.
29|Surface planer|Workshop machine|m|mechanical|||||||plate||Motor needs a capacitor and/or rewinding.
32|Mitre saw|Workshop machine|m|electrical|INGCO|BM2S180017|24088200142|1800 W|fair
33|Mitre saw|Workshop machine|m|electrical|Makita
34|Mitre saw|Workshop machine|m|electrical|Edon|MS-92552A|ED4622100259||good
35|Mitre saw|Workshop machine|m|electrical|INGCO||||good
37|Circular saw|Circular saw|t|electrical|INGCO|CSLI1853|25011020566|20v|good|||||PO-2026-0226|circle saw inco
38|Circular saw|Circular saw|t|electrical|INGCO|CSLI1854|2501102551|20v|good||Model and serial look copied from the saw above it on the list: read them off the plate.
40|Grinder|Grinder|t|electrical|INGCO|AG110028|2621450470|1100 w|new|2026-09-19||||PO-2026-0208|grinder
41|Grinder|Grinder|t|electrical|INGCO|AG110029|2621450471|1100 w|new|2026-09-19|Model, serial and power look copied from the grinder above it on the list: read them off the plate.|||PO-2026-0208|grinder
42|Grinder|Grinder|t|electrical|Makita|9555HN|C03 222|710w
45|Grinder (battery)|Grinder|t|electrical|Makita|DGA506||18v
46|Grinder|Grinder|t|electrical|INGCO|||1100 w
47|Grinder|Grinder|t|electrical|INGCO
48|Grinder|Grinder|t|electrical|Total|TG10711576|23389770116
49|Grinder|Grinder|t|electrical|Bosch
50|Grinder|Grinder|t|electrical|Makita (local copy)|86099||840W
52|Router|Router|t|electrical|Makita|RP0900||900W|fair
53|Router|Router|t|electrical|Makita|LS1216|22548G|1650W|||LS1216 is a Makita mitre saw model, not a router: check what this is.
55|Drill (battery)|Drill|t|electrical|Makita|||18v
56|Drill (battery)|Drill|t|electrical|Bosch|GSR-180-LI 3601JF8 100|422300274|18v
57|Drill (battery)|Drill|t|electrical|INGCO|C/DL/426981|25319010477|42V Brushless|new|2026-09-16||||PO-2026-0191|Ingco drill
58|Drill (battery)|Drill|t|electrical|INGCO|C/DL/426982|||new|2026-09-16|Model looks copied from the drill above it on the list, and there is no serial: read them off the plate.|||PO-2026-0191|Ingco drill
59|Drill (battery)|Drill|t|electrical|INGCO|CIRL12028|25100660841|20v
60|Drill (battery)|Drill|t|electrical|INGCO||25367020612|42v
62|Drill (battery)|Drill|t|electrical|Makita|DHP453||18V
63|Drill (battery)|Drill|t|electrical|Makita|DHP454||18V
65|Drill (electric)|Drill|t|electrical|||||||plate
68|Nail gun|Nail gun|t|mechanical|Makita|AF506|022 0831754||fair
69|Nail gun|Nail gun|t|mechanical|Makita||||fair
70|Nail gun|Nail gun|t|mechanical|Meakida
71|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
72|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
73|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
74|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
75|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
76|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
77|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
78|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
79|Nail gun|Nail gun|t|mechanical|Rongpeng|F50B
80|Nail gun|Nail gun|t|mechanical|INGCO|ACN50401|2548510447
81|Nail gun|Nail gun|t|mechanical|INGCO
82|Nail gun|Nail gun|t|mechanical|Meite
84|Concrete nail gun|Nail gun|t|mechanical|MLS|ST64
85|Concrete nail gun|Nail gun|t|mechanical|||||||plate
87|Staple gun|Staple gun|t|mechanical|MLS||||new
88|Staple gun|Staple gun|t|mechanical|MLS||||new
89|Staple gun|Staple gun|t|mechanical|MLS||||new
90|Staple gun|Staple gun|t|mechanical|MLS|||Small|good
91|Staple gun|Staple gun|t|mechanical|||||||plate
93|Brad nailer (battery)|Nail gun|t|electrical|INGCO|CBNLI5008|25022620197|20V
95|Jigsaw|Jigsaw|t|electrical|INGCO|JS80028|26176410404|800w||||||PO-2026-0226|jig saw inco
98|Orbital sander (battery)|Sander|t|electrical|INGCO|CROSLI20021|24461830932|20v
100|Rotary sander|Sander|t|electrical|INGCO|RS3208|2314380879|320w
101|Rotary sander|Sander|t|electrical|INGCO|RS3208|23214350894|320w
103|Belt sander|Sander|t|electrical|Makita||988286|190w
104|Belt sander|Sander|t|electrical|INGCO|PS2416|23332930526|240w
106|Wall sander|Sander|t|electrical|INGCO|DWS10501|24109820825|1050w
108|Spray gun|Other tool|t|electrical|INGCO|SPG5008|2354610510|550w
110|Heat gun|Other tool|t|electrical|||||||plate
112|Welding machine|Workshop machine|m|electrical|||||||plate
113|Metal grinder|Grinder|t|electrical|||||||plate
115|Dry vacuum|Other tool|t|electrical|||||||plate
$list$;
  -- row | trade | status | what is wrong | detail
  v_jobs text := $jobs$
8|mechanical|reported|Needs maintenance: air cleaner, pressure pipe, electric cover, capacitor holder|On the list: "Need additional maintenac, air cleaner, pressur pipe, electic cover capacitor holder".
13|mechanical|reported|Needs full maintenance|On the list: "Need overall maintenac".
14|mechanical|reported|Needs maintenance: air cleaner, support bolt|On the list: "Need additional maintenas, air cleaner, suport bolt".
25|mechanical|reported|Change the motor pulley|On the list: "Need to chang pully type". Its motor needs a different type of pulley.
27|electrical|in_progress|Motor is at the repair shop|On the list: "repair shop". Motor YL-100-2-80. Check whether PO-2026-0503 (motor rewinding, 9 Dec) is for this one or the surface planer.
29|electrical|reported|Motor needs a capacitor and/or rewinding|On the list: "Need capacitor / and or / motor rewinding". Check whether PO-2026-0503 (motor rewinding, 9 Dec) is for this one or the dust collector.
32|mechanical|reported|Handle needs repair|On the list: "Handel need repair".
33|electrical|in_progress|Being repaired|On the list: "Repair is on progress".
45|mechanical|reported|Cutter does not turn freely|On the list: "Cutter nor free to re".
46|electrical|reported|Needs a rotor and carbon brushes|On the list: "Need rotter and carbun brush".
56|electrical|reported|Needs a battery charger|On the list: "Battrey charger". A Bosch 18V charger was asked for on PR-2026-0614 (4 Nov) and is still waiting for approval.
62|electrical|reported|DC motor problem|On the list: "DC moter / after one m". A brushless motor was asked for on PR-2026-0799 (16 Dec): check whether it is for this drill.
69|mechanical|reported|Leaks air|On the list: "air likage".
82|mechanical|reported|Nail holder clamp|On the list: "nail holder clamp".
$jobs$;
  r text; f text[]; v_id uuid; v_ids jsonb := '{}';
BEGIN
  IF EXISTS (SELECT 1 FROM maint_machines) THEN RAISE NOTICE 'The machine list is not empty: nothing loaded'; RETURN; END IF;
  IF v_tech IS NOT NULL THEN
    INSERT INTO maint_trade_people (trade, staff_id, sort_order) VALUES ('mechanical', v_tech, 0) ON CONFLICT DO NOTHING;
  END IF;
  FOREACH r IN ARRAY string_to_array(btrim(v_list, E'\n'), E'\n') LOOP
    SELECT array_agg(NULLIF(btrim(split_part(r, '|', n)), '') ORDER BY n) INTO f FROM generate_series(1, 16) n;
    INSERT INTO maint_machines (name, kind, is_tool, trade, make, model, serial_number, spec, condition, purchase_date, to_check, location_note, property_id, notes, purchase_item_id)
    VALUES (f[2], f[3], f[4] = 't', f[5], f[6], f[7], f[8], f[9], f[10], f[11]::date,
            CASE WHEN f[12] = 'plate' THEN 'Add its make, model and serial number.' ELSE f[12] END,
            f[13], CASE WHEN f[13] IS NULL THEN v_place END,
            concat_ws(' ', f[14], format('Row %s of the technician''s list, Dec 2026.', f[1])),
            (SELECT i.id FROM sourcing_bundle_items i JOIN sourcing_bundles b ON b.id = i.bundle_id JOIN order_items o ON o.id = i.order_item_id
              WHERE b.bundle_code = f[15] AND o.item_name = f[16] LIMIT 1))
    RETURNING id INTO v_id;
    v_ids := v_ids || jsonb_build_object(f[1], v_id);
  END LOOP;
  FOREACH r IN ARRAY string_to_array(btrim(v_jobs, E'\n'), E'\n') LOOP
    f := string_to_array(r, '|');
    INSERT INTO maint_jobs (kind, trade, status, title, details, property_id, machine_id, started_at, assigned_staff_id, reported_by_name, cost_project_id)
    VALUES ('fault', f[2], f[3], f[4], f[5], (SELECT property_id FROM maint_machines WHERE id = (v_ids->>f[1])::uuid), (v_ids->>f[1])::uuid,
            CASE WHEN f[3] = 'in_progress' THEN now() END, v_tech, 'Technician''s list', maint_default_bucket());
  END LOOP;
END $do$;
