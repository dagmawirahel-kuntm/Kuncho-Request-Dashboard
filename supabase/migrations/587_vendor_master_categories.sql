-- Vendor master, part 1 (587): what a vendor supplies comes from a managed
-- list in groups, not free text, and the vendor types say who the party is
-- and what tax receipt it gives.
--
-- Before this, category was a free-text box: ~70 values with typos
-- ("Maintainence"), near-duplicates (Tile/Ceramics, Metal/Steel) and ledger
-- codes copied from expenses ("VRF", "Components", "Inventory") that say
-- nothing about the vendor. Groups line up with the material sections items
-- are already sorted into (v_vendor_items_bought.section, migration 416), so
-- "who sells boards" and "what boards we bought" answer the same way.
--
-- vendor_type codes are NOT renamed: the tax functions read them by name.
-- party/receipt only describe them so the form can ask two plain questions.
-- The old category text is kept in category_legacy.

-- ── Groups and categories ─────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS vendor_category_groups (
  code       text PRIMARY KEY,
  label      text NOT NULL,
  kind       text NOT NULL CHECK (kind IN ('goods', 'services', 'other')),
  section    text,
  hint       text,
  sort_order int NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS vendor_categories (
  name       text PRIMARY KEY,
  group_code text NOT NULL REFERENCES vendor_category_groups(code) ON UPDATE CASCADE,
  hint       text,
  sort_order int NOT NULL DEFAULT 0,
  active     boolean NOT NULL DEFAULT true,
  created_by uuid DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE vendor_category_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE vendor_categories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vendor_category_groups_read ON vendor_category_groups;
CREATE POLICY vendor_category_groups_read ON vendor_category_groups FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS vendor_categories_read ON vendor_categories;
CREATE POLICY vendor_categories_read ON vendor_categories FOR SELECT TO authenticated USING (true);
DROP POLICY IF EXISTS vendor_categories_add ON vendor_categories;
CREATE POLICY vendor_categories_add ON vendor_categories FOR INSERT TO authenticated
  WITH CHECK (get_user_role()::text IN ('admin', 'executive', 'finance', 'procurement_officer'));
DROP POLICY IF EXISTS vendor_categories_edit ON vendor_categories;
CREATE POLICY vendor_categories_edit ON vendor_categories FOR UPDATE TO authenticated
  USING (get_user_role()::text IN ('admin', 'executive', 'finance', 'procurement_officer'))
  WITH CHECK (get_user_role()::text IN ('admin', 'executive', 'finance', 'procurement_officer'));
GRANT SELECT ON vendor_category_groups TO authenticated;
GRANT SELECT, INSERT, UPDATE ON vendor_categories TO authenticated;

INSERT INTO vendor_category_groups (code, label, kind, section, hint, sort_order) VALUES
  ('wood',         'Wood & boards',          'goods',    'board',        'Timber, MDF, plywood, veneer, decking, flooring', 10),
  ('metal',        'Metal & glass',          'goods',    'aluminium',    'Aluminium profiles, steel, glass, acrylic',        20),
  ('electrical',   'Electrical & lighting',  'goods',    'electrical',   'Cables, switches, lights, fittings',              30),
  ('plumbing',     'Plumbing & sanitary',    'goods',    'plumbing',     'Pipes, taps, sanitary ware',                     40),
  ('hardware',     'Hardware & fittings',    'goods',    'hardware',     'Hinges, handles, screws, plastics',              50),
  ('finishes',     'Paint & finishes',       'goods',    'paint',        'Paint, adhesives, silicone, cladding',           60),
  ('upholstery',   'Upholstery & textiles',  'goods',    'decor',        'Foam, leather, fabric, curtains, carpet',        70),
  ('construction', 'Construction materials', 'goods',    'construction', 'Cement, sand, ceramics, stone, gypsum',          80),
  ('decor',        'Furniture & décor',      'goods',    'decor',        'Ready-made furniture, plants, props',            90),
  ('tools',        'Tools & machines',       'goods',    'tools',        'Hand and power tools, machines, rentals, PPE',  100),
  ('production',   'Outsourced production',  'services', NULL,           'Metal work, wood work, subcontracted jobs',     110),
  ('labour',       'Labour',                 'services', NULL,           'Daily workers and labour brokers',              120),
  ('print',        'Printing & design',      'services', NULL,           'Printing, branding, packaging, design',         130),
  ('transport',    'Transport & travel',     'services', NULL,           'Trucks, fuel, flights',                         140),
  ('office',       'Office & facilities',    'services', NULL,           'Rent, repairs, cleaning, catering, IT, insurance', 150),
  ('internal',     'Government & internal',  'other',    NULL,           'Tax offices, staff, sister company, own store', 160)
ON CONFLICT (code) DO UPDATE SET label = EXCLUDED.label, kind = EXCLUDED.kind, section = EXCLUDED.section,
  hint = EXCLUDED.hint, sort_order = EXCLUDED.sort_order;

INSERT INTO vendor_categories (name, group_code, sort_order, created_by) VALUES
  ('Timber & Wood', 'wood', 1, NULL), ('MDF & Boards', 'wood', 2, NULL), ('Veneer', 'wood', 3, NULL),
  ('WPC & Decking', 'wood', 4, NULL), ('Flooring', 'wood', 5, NULL),
  ('Aluminium Profiles', 'metal', 1, NULL), ('Steel & Metal', 'metal', 2, NULL), ('Glass & Mirror', 'metal', 3, NULL),
  ('Acrylic & Fibre', 'metal', 4, NULL),
  ('Electrical & Lighting', 'electrical', 1, NULL),
  ('Plumbing & Sanitary', 'plumbing', 1, NULL),
  ('Hardware & Fittings', 'hardware', 1, NULL), ('Plastics', 'hardware', 2, NULL),
  ('Paint & Coatings', 'finishes', 1, NULL), ('Adhesives & Chemicals', 'finishes', 2, NULL),
  ('Cladding & Wall Finishes', 'finishes', 3, NULL),
  ('Foam', 'upholstery', 1, NULL), ('Leather', 'upholstery', 2, NULL), ('Fabric & Curtains', 'upholstery', 3, NULL),
  ('Carpet & Rugs', 'upholstery', 4, NULL),
  ('Building Materials (general)', 'construction', 1, NULL), ('Cement & Sand', 'construction', 2, NULL),
  ('Ceramics & Tiles', 'construction', 3, NULL), ('Granite & Stone', 'construction', 4, NULL), ('Gypsum', 'construction', 5, NULL),
  ('Ready-made Furniture', 'decor', 1, NULL), ('Plants & Planters', 'decor', 2, NULL), ('Décor & Props', 'decor', 3, NULL),
  ('Tools', 'tools', 1, NULL), ('Machines & Equipment', 'tools', 2, NULL), ('Machinery Rent', 'tools', 3, NULL),
  ('Safety & PPE', 'tools', 4, NULL),
  ('Metal Work', 'production', 1, NULL), ('Wood Work & Veneer Sticking', 'production', 2, NULL), ('Subcontractor', 'production', 3, NULL),
  ('Labour', 'labour', 1, NULL),
  ('Printing & Branding', 'print', 1, NULL), ('Packaging', 'print', 2, NULL), ('Design', 'print', 3, NULL),
  ('Transport', 'transport', 1, NULL), ('Fuel', 'transport', 2, NULL), ('Flights & Travel', 'transport', 3, NULL),
  ('Rent', 'office', 1, NULL), ('Repairs & Maintenance', 'office', 2, NULL), ('Cleaning', 'office', 3, NULL),
  ('Catering', 'office', 4, NULL), ('Office Supplies & Stationery', 'office', 5, NULL), ('Uniforms', 'office', 6, NULL),
  ('Software & IT', 'office', 7, NULL), ('Insurance', 'office', 8, NULL), ('Medical', 'office', 9, NULL),
  ('Government & Tax', 'internal', 1, NULL), ('Staff', 'internal', 2, NULL), ('Sister Company', 'internal', 3, NULL),
  ('Internal Store', 'internal', 4, NULL), ('Paid Personally', 'internal', 5, NULL)
ON CONFLICT (name) DO NOTHING;

-- ── Move the free text onto the list ──────────────────────────────────────
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS category_legacy text;

-- Not mapped (ledger codes or placeholders, left blank for a suggestion):
-- Components, VRF, Inventory, Services, NEW, EGA, TAP, Property Supplier.

UPDATE vendors SET category_legacy = category WHERE category IS NOT NULL AND category_legacy IS NULL;

-- Re-filing a category isn't an edit anyone made: keep updated_at as it was.
ALTER TABLE vendors DISABLE TRIGGER set_updated_at;
UPDATE vendors v SET category = m.new
  FROM (SELECT v2.id, cm.new FROM vendors v2
          LEFT JOIN (VALUES
  ('Building Materials', 'Building Materials (general)'), ('Electrical Materials', 'Electrical & Lighting'),
  ('Transportation', 'Transport'), ('Wood', 'Timber & Wood'), ('Paints', 'Paint & Coatings'),
  ('Printing', 'Printing & Branding'), ('Steel', 'Steel & Metal'), ('Aluminum', 'Aluminium Profiles'),
  ('Glass', 'Glass & Mirror'), ('Foam', 'Foam'), ('Labor', 'Labour'), ('Subcontractor', 'Subcontractor'),
  ('Property Rent', 'Rent'), ('Carpet', 'Carpet & Rugs'), ('Tools', 'Tools'),
  ('Stationery', 'Office Supplies & Stationery'), ('Ceramics', 'Ceramics & Tiles'), ('Government', 'Government & Tax'),
  ('Machine', 'Machines & Equipment'), ('Plastic', 'Plastics'), ('Leather', 'Leather'), ('Staff', 'Staff'),
  ('Tile', 'Ceramics & Tiles'), ('Machinery Rent', 'Machinery Rent'), ('Gypsum', 'Gypsum'),
  ('Maintenance', 'Repairs & Maintenance'), ('Maintainence', 'Repairs & Maintenance'),
  ('Furniture', 'Ready-made Furniture'), ('Cement', 'Cement & Sand'), ('Metal', 'Steel & Metal'),
  ('Planter Pot', 'Plants & Planters'), ('Veneer & related Materials', 'Veneer'), ('Insurance', 'Insurance'),
  ('Uniform', 'Uniforms'), ('Construction', 'Building Materials (general)'), ('Petty', 'Paid Personally'),
  ('MDF', 'MDF & Boards'), ('Airways', 'Flights & Travel'), ('Store', 'Internal Store'), ('Metal Work', 'Metal Work'),
  ('Glass & Fiber', 'Acrylic & Fibre'), ('SPC & Skirting', 'Flooring'), ('Fuel', 'Fuel'),
  ('Cladding', 'Cladding & Wall Finishes'), ('Ceramic Disc', 'Tools'), ('Software Provider', 'Software & IT'),
  ('Sister Company', 'Sister Company'), ('Veneer Sticking', 'Wood Work & Veneer Sticking'), ('Granite', 'Granite & Stone'),
  ('Catering', 'Catering'), ('Leather Tools', 'Leather'), ('Design', 'Design'), ('Curtains', 'Fabric & Curtains'),
  ('WPC', 'WPC & Decking'), ('Tools and Building Materials', 'Tools'), ('Sand', 'Cement & Sand'),
  ('Cleaning Services', 'Cleaning'), ('Deck', 'WPC & Decking'), ('Wood Materials & Building Materials', 'Timber & Wood'),
  ('Hospital', 'Medical')
          ) AS cm(old, new) ON cm.old = v2.category
         WHERE v2.category IS NOT NULL) m
 WHERE v.id = m.id AND v.category IS DISTINCT FROM m.new;
ALTER TABLE vendors ENABLE TRIGGER set_updated_at;

ALTER TABLE vendors DROP CONSTRAINT IF EXISTS vendors_category_fkey;
ALTER TABLE vendors ADD CONSTRAINT vendors_category_fkey
  FOREIGN KEY (category) REFERENCES vendor_categories(name) ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS vendors_category_idx ON vendors (category);

-- ── Vendor types: who the party is, what receipt it gives ─────────────────
ALTER TABLE vendor_types ADD COLUMN IF NOT EXISTS party text;
ALTER TABLE vendor_types ADD COLUMN IF NOT EXISTS receipt text;

UPDATE vendor_types SET party = x.party, receipt = x.receipt, hint = x.hint, sort_order = x.sort_order
  FROM (VALUES
    ('Supplier with VAT',        'business',     'vat',     'VAT-registered: gives a VAT receipt, and the input VAT can be claimed.', 1),
    ('Supplier with TOT',        'business',     'tot',     'Pays turnover tax: gives a receipt without VAT.', 2),
    ('Supplier with no receipt', 'business',     'none',    'Gives no tax receipt: the purchase needs a receipt arrangement.', 3),
    ('Supplier',                 'business',     'unknown', 'Receipt not checked yet. Ask and switch to VAT, TOT or no receipt.', 4),
    ('Service Provider',         'service',      NULL,      'Repairs, installation, rentals and other services. Withholding uses the services threshold. If they give a VAT receipt, choose Business → VAT instead.', 10),
    ('Contractor',               'contractor',   NULL,      'Takes on part of a project''s work. Withholding uses the services threshold.', 11),
    ('Labor Broker',             'labour',       NULL,      'Supplies workers for labour requisitions.', 12),
    ('Individual',               'person',       NULL,      'A person, not a business, paid without a tax receipt.', 20),
    ('Foreign Supplier',         'foreign',      NULL,      'Outside Ethiopia: imports and foreign payments.', 21),
    ('Facilitation',             'facilitation', NULL,      'Handles receipts or clearance on our behalf.', 22),
    ('Government',               'government',   NULL,      'Government office or agency: tax, fees, permits.', 30),
    ('Staff',                    'staff',        NULL,      'One of our own staff, paid as a payee.', 31),
    ('Store',                    'store',        NULL,      'Our own store, used to move stock.', 32),
    ('Refundee',                 'refund',       NULL,      'Someone we are paying back.', 33),
    ('Other',                    'other',        NULL,      'Anything else.', 99)
  ) AS x(code, party, receipt, hint, sort_order)
 WHERE vendor_types.code = x.code;

-- ── Category suggestions ──────────────────────────────────────────────────
-- For vendors with no category (or only the general building-materials one),
-- what we've bought from them, the ledger their bills went to, or their name.
CREATE TABLE IF NOT EXISTS vendor_category_hints (
  kind     text NOT NULL CHECK (kind IN ('section', 'ledger', 'name')),
  pattern  text NOT NULL,
  category text NOT NULL REFERENCES vendor_categories(name) ON UPDATE CASCADE,
  priority int NOT NULL DEFAULT 0,
  PRIMARY KEY (kind, pattern)
);
ALTER TABLE vendor_category_hints ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS vendor_category_hints_read ON vendor_category_hints;
CREATE POLICY vendor_category_hints_read ON vendor_category_hints FOR SELECT TO authenticated USING (true);
GRANT SELECT ON vendor_category_hints TO authenticated;

INSERT INTO vendor_category_hints (kind, pattern, category, priority) VALUES
  -- item sections (v_vendor_items_bought.section)
  ('section', 'board', 'MDF & Boards', 0), ('section', 'aluminium', 'Aluminium Profiles', 0),
  ('section', 'electrical', 'Electrical & Lighting', 0), ('section', 'plumbing', 'Plumbing & Sanitary', 0),
  ('section', 'hardware', 'Hardware & Fittings', 0), ('section', 'paint', 'Paint & Coatings', 0),
  ('section', 'tools', 'Tools', 0), ('section', 'construction', 'Building Materials (general)', 0),
  ('section', 'decor', 'Décor & Props', 0),
  -- expense ledger names (categories.category_name, trimmed, lower case)
  ('ledger', 'mdf', 'MDF & Boards', 0), ('ledger', 'magnesium board', 'MDF & Boards', 0), ('ledger', 'uv wood', 'MDF & Boards', 0),
  ('ledger', 'veneer', 'Veneer', 0), ('ledger', 'wood', 'Timber & Wood', 0), ('ledger', 'deck', 'WPC & Decking', 0),
  ('ledger', 'jotun paints', 'Paint & Coatings', 0), ('ledger', 'paints', 'Paint & Coatings', 0), ('ledger', 'putty', 'Paint & Coatings', 0),
  ('ledger', 'silicon', 'Adhesives & Chemicals', 0), ('ledger', 'cladding', 'Cladding & Wall Finishes', 0),
  ('ledger', 'granite', 'Granite & Stone', 0), ('ledger', 'ceramic', 'Ceramics & Tiles', 0), ('ledger', 'cement', 'Cement & Sand', 0),
  ('ledger', 'gypsum', 'Gypsum', 0), ('ledger', 'building materials', 'Building Materials (general)', 0),
  ('ledger', 'glass', 'Glass & Mirror', 0), ('ledger', 'aluminum', 'Aluminium Profiles', 0), ('ledger', 'steel', 'Steel & Metal', 0),
  ('ledger', 'foam', 'Foam', 0), ('ledger', 'fabric', 'Fabric & Curtains', 0), ('ledger', 'leather materials', 'Leather', 0),
  ('ledger', 'electrical materials', 'Electrical & Lighting', 0), ('ledger', 'sanitary material', 'Plumbing & Sanitary', 0),
  ('ledger', 'plastic', 'Plastics', 0), ('ledger', 'small tools', 'Tools', 0), ('ledger', 'equipment rental', 'Machinery Rent', 0),
  ('ledger', 'safety gear & first aid', 'Safety & PPE', 0), ('ledger', 'transportation', 'Transport', 0), ('ledger', 'fuel', 'Fuel', 0),
  ('ledger', 'labor', 'Labour', 0), ('ledger', 'sub contrcators', 'Subcontractor', 0), ('ledger', 'printing', 'Printing & Branding', 0),
  ('ledger', 'office supplies', 'Office Supplies & Stationery', 0), ('ledger', 'property rent', 'Rent', 0),
  ('ledger', 'government expense', 'Government & Tax', 0), ('ledger', 'personal withdraws', 'Paid Personally', 0),
  -- name words (regex, case-insensitive; lower priority number wins)
  ('name', 'electric', 'Electrical & Lighting', 1), ('name', 'alumin', 'Aluminium Profiles', 2),
  ('name', 'fib(er|re)board|\mmdf\M|plywood|chipwood', 'MDF & Boards', 3), ('name', 'glass|mirror', 'Glass & Mirror', 4),
  ('name', 'curtain|sofa|textile|fabric', 'Fabric & Curtains', 5), ('name', 'packag', 'Packaging', 6),
  ('name', 'printing|\mprint\M|advert', 'Printing & Branding', 7), ('name', 'stationer', 'Office Supplies & Stationery', 8),
  ('name', 'nursery', 'Plants & Planters', 9), ('name', 'furniture', 'Ready-made Furniture', 10),
  ('name', 'paint|jotun', 'Paint & Coatings', 11), ('name', 'ceramic|\mtiles?\M', 'Ceramics & Tiles', 12),
  ('name', 'plastic', 'Plastics', 13), ('name', 'transport|logistic|truck', 'Transport', 14), ('name', '\mfoam', 'Foam', 15),
  ('name', 'leather', 'Leather', 16), ('name', 'cement', 'Cement & Sand', 17), ('name', 'gypsum', 'Gypsum', 18),
  ('name', 'granite|marble', 'Granite & Stone', 19), ('name', 'sanitary|plumb', 'Plumbing & Sanitary', 20),
  ('name', 'hardware', 'Hardware & Fittings', 21), ('name', 'steel|metal', 'Steel & Metal', 22),
  ('name', '\mwood', 'Timber & Wood', 23), ('name', 'cons(truction)?\.? material|building material', 'Building Materials (general)', 24),
  ('name', '\mlabou?r', 'Labour', 25)
ON CONFLICT (kind, pattern) DO UPDATE SET category = EXCLUDED.category, priority = EXCLUDED.priority;

CREATE OR REPLACE VIEW v_vendor_category_suggestions WITH (security_invoker = true) AS
WITH todo AS (
  SELECT v.id, v.vendor_name, v.category FROM vendors v
   WHERE v.category IS NULL OR v.category = 'Building Materials (general)'
),
sec AS (
  SELECT b.vendor_id, COALESCE(b.section, 'other') AS section, sum(b.total_value) AS val
    FROM v_vendor_items_bought b JOIN todo o ON o.id = b.vendor_id GROUP BY 1, 2
),
sec_top AS (
  SELECT DISTINCT ON (vendor_id) vendor_id, section, val / NULLIF(sum(val) OVER (PARTITION BY vendor_id), 0) AS share
    FROM sec ORDER BY vendor_id, val DESC
),
led AS (
  SELECT e.vendor_id, lower(btrim(c.category_name)) AS ledger, count(*) AS n
    FROM expenses e JOIN todo o ON o.id = e.vendor_id JOIN categories c ON c.id = e.category_id
   GROUP BY 1, 2
),
led_top AS (
  SELECT DISTINCT ON (vendor_id) vendor_id, ledger, n::numeric / NULLIF(sum(n) OVER (PARTITION BY vendor_id), 0) AS share
    FROM led ORDER BY vendor_id, n DESC
),
cand AS (
  SELECT o.id AS vendor_id, h.category, 1 AS rank, 'items' AS source,
         'Mostly ' || h.pattern || ' items bought (' || round(s.share * 100) || '%)' AS detail
    FROM todo o JOIN sec_top s ON s.vendor_id = o.id JOIN vendor_category_hints h ON h.kind = 'section' AND h.pattern = s.section
   WHERE s.share >= 0.6
  UNION ALL
  SELECT o.id, h.category, 2, 'ledger', 'Bills mostly coded ' || l.ledger || ' (' || round(l.share * 100) || '%)'
    FROM todo o JOIN led_top l ON l.vendor_id = o.id JOIN vendor_category_hints h ON h.kind = 'ledger' AND h.pattern = l.ledger
   WHERE l.share >= 0.6
  UNION ALL
  SELECT * FROM (
    SELECT DISTINCT ON (o.id) o.id, h.category, 3, 'name', 'From the name'
      FROM todo o JOIN vendor_category_hints h ON h.kind = 'name' AND o.vendor_name ~* h.pattern
     ORDER BY o.id, h.priority) nm
)
SELECT DISTINCT ON (c.vendor_id) c.vendor_id, c.category AS suggested, g.code AS group_code, c.source, c.detail
  FROM cand c
  JOIN todo o ON o.id = c.vendor_id
  JOIN vendor_categories vc ON vc.name = c.category
  JOIN vendor_category_groups g ON g.code = vc.group_code
 WHERE c.category IS DISTINCT FROM o.category
 ORDER BY c.vendor_id, c.rank;

GRANT SELECT ON v_vendor_category_suggestions TO authenticated;

-- One call to file many vendors (the "Sort out" tab's accept buttons).
CREATE OR REPLACE FUNCTION set_vendor_categories(p_items jsonb)
RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $$
DECLARE
  v_n int;
BEGIN
  IF COALESCE(get_user_role()::text, '') NOT IN ('admin', 'executive', 'finance', 'procurement_officer') THEN
    RAISE EXCEPTION 'Only finance, procurement or admin can file vendors';
  END IF;
  UPDATE vendors v SET category = NULLIF(x->>'category', '')
    FROM jsonb_array_elements(p_items) x
   WHERE v.id = (x->>'id')::uuid AND v.category IS DISTINCT FROM NULLIF(x->>'category', '');
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END $$;
REVOKE ALL ON FUNCTION set_vendor_categories(jsonb) FROM public;
GRANT EXECUTE ON FUNCTION set_vendor_categories(jsonb) TO authenticated;
