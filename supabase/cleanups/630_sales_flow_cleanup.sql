-- 630 clean-up: brings live records in line with the new sales flow.
-- Runs once, after migration 630, and only on Dagmawi's yes.
-- Every change is listed in the PR. Nothing here deletes a record.
BEGIN;
SELECT set_config('kuncho.cleanup', 'on', true);
-- Keep last-activity dates as they are: this is filing, not work on the jobs
-- (the executive view reads projects.updated_at as activity).
ALTER TABLE projects DISABLE TRIGGER set_updated_at;
ALTER TABLE work_orders DISABLE TRIGGER trg_work_orders_updated_at;

-- 1. Lead department for the active projects, as agreed on Dec 29.
--    The 6 ARCH projects with nothing to go on, and the 3 with no department
--    (House of Culture, Prana gate and letter cut out, Prana Light box), stay
--    unmatched for Dagmawi to place.
WITH m(id, code) AS (VALUES
  -- Projects (civil or wet work)
  ('b458f88d-5db7-4b7f-ade4-7ebc03d84185'::uuid, 'projects'),  -- Biniyam Residence
  ('e4c4d9a2-3838-49af-b729-8b53e9bc84fb'::uuid, 'projects'),  -- Chalachew Residence
  ('bba28280-a6b1-4920-b91a-f9cfa6c73d59'::uuid, 'projects'),  -- Girma's Home
  ('198881e8-6f56-4056-bcc0-5ed62b3017c9'::uuid, 'projects'),  -- Meskel Flower
  ('e43f2beb-e1c8-45e8-9eba-c6b382d669e9'::uuid, 'projects'),  -- Solomon Apartment
  ('282d1d51-2c62-4ade-b834-9d92c4a22cf5'::uuid, 'projects'),  -- Solomon Garden
  ('13b6979d-724c-470b-90cf-e54523312331'::uuid, 'projects'),  -- Temesgen Garden
  ('150015f6-a81c-4514-b27d-df2ebcc9c7d4'::uuid, 'projects'),  -- Mesob Exhibition Center A
  ('6f3eb86a-7054-495e-8c34-f441b718c063'::uuid, 'projects'),  -- Mesob Exhibition Center (maybe a duplicate of A)
  ('283410fe-3a76-480b-9ef5-d2db4a2bbd6a'::uuid, 'projects'),  -- Mesob Kitchen
  -- Interiors (fit-out and finishing)
  ('563f2411-f84b-472a-965d-4fb4e6f8c2fc'::uuid, 'interiors'), -- AW Apartment
  ('c7389884-51ae-4bca-bdfa-d856727de94d'::uuid, 'interiors'), -- Debre-Berhan Chalachew
  ('7b94b0f1-c596-4c73-9692-e08f287710b8'::uuid, 'interiors'), -- INTERIOR DESIGN WORK FOR AIH
  ('8b9d5c14-63d0-4d13-88a2-cfe6ce8bcfe4'::uuid, 'interiors'), -- Mesob Airport
  ('b3714c1a-db58-40c9-8c86-157d9c70bcaa'::uuid, 'interiors'), -- Fiker - Kitchen
  ('8f22f376-3793-43f6-8a94-fbd6be277522'::uuid, 'interiors'), -- Endurance shop
  ('7ac7c2d8-ac0d-48d8-b669-8797bfb39724'::uuid, 'interiors'), -- Waza Kality Shop
  ('c1fdb789-7c30-4dd0-9c88-84cb783a7e60'::uuid, 'interiors'), -- Jotun New Shops (Ethio Ceramics)
  ('aa3858a7-7a28-4424-b5c0-b5088c4d0141'::uuid, 'interiors'), -- Jotun New Shops (Summit)
  ('c3d3cfd7-48fd-4f60-b87a-a1ca07f73e61'::uuid, 'interiors'), -- Jotun
  ('233125b0-876e-4fdf-8b29-a05aebaa0aee'::uuid, 'interiors'), -- Jotun -
  ('628de5a5-a5f4-4db3-922f-9c78f6e490fc'::uuid, 'interiors'), -- Girma Bar
  ('5e4ed602-97d9-4146-aceb-9073856968a6'::uuid, 'interiors'), -- Assefa House (typed Interior)
  ('442feb7e-d3b8-44ac-9ca0-847d9ea2302f'::uuid, 'interiors'), -- Wellosefer Apartement (typed Interior fit out)
  -- MICE
  ('0b778682-0527-4c09-9a9b-4b52585626ac'::uuid, 'mice'),      -- Jotun Big5
  ('805a6a70-80b0-49b5-a29a-5c7a7615ce9f'::uuid, 'mice'),      -- Flawless AI Event
  ('dcf29e38-11d6-4f94-a51f-0b6851848c1e'::uuid, 'mice'),      -- Flawless Ent.
  ('5f3786d0-43bf-41d9-8070-aaa36e0dc7f5'::uuid, 'mice'),      -- CPHIA
  ('31f1f1f8-8ebe-45c2-9e59-799a8d516663'::uuid, 'mice'),      -- Zemen Stage
  ('9c6d9f92-42d9-4f4e-8845-aeb4a269103f'::uuid, 'mice'),      -- African Private Sector Forum On Displacement 2026
  ('65935262-b1b6-4262-b554-ef9c701e37b6'::uuid, 'mice'),      -- Color Trend 2027
  ('1f56a92f-c7e9-438a-b64b-67df856a9c36'::uuid, 'mice'),      -- Cop 32
  ('b457ff09-7df4-4753-be5a-5a495f26805b'::uuid, 'mice'),      -- EFF 2026
  ('f20ed908-db9b-45f2-828c-1616d77d0b8f'::uuid, 'mice'),      -- Midroc Carrefour Event
  ('05d8accf-2293-4eeb-9678-1757d96da326'::uuid, 'mice'),      -- Midroc Leghar Exhibition 2026
  ('0a08788f-1137-4241-8f3b-fb25e3654bdc'::uuid, 'mice'),      -- Refugee Event
  ('25c71fb7-d591-4522-a4bf-7236f2f8cac3'::uuid, 'mice'),      -- Trade mark
  ('aa7cde9e-171d-4910-b3ff-bf54cebbc5d8'::uuid, 'mice'),      -- ODA Awards
  -- Workshop Production
  ('d46e6cea-2125-40c6-aaa1-91261e5b0d1f'::uuid, 'workshop'),  -- Prana Letter cut out 1m by 7m
  ('a55871e4-1506-456d-9a05-ac6b67a0a62e'::uuid, 'workshop'),  -- Ethio Telecom | Tele Kelemat
  ('c73ac7f9-83b3-4e27-a650-14c6048b6509'::uuid, 'workshop'),  -- National Bank (Gift)
  -- Leather
  ('ca7d334c-f37e-46f0-a5a5-012c70d7db82'::uuid, 'leather'),   -- Leather Projects
  ('8959da8b-9b62-4313-8145-ebc7624ab8ba'::uuid, 'leather'),   -- Niyala Insurance | Leather
  ('53e79acd-b6a5-411e-9125-3f6ff4dc8914'::uuid, 'leather'),   -- Tenaw Flowers
  ('a32a3e2d-269c-45ee-bebf-8999c57c08db'::uuid, 'leather'),   -- Zemen bank Bags
  ('03b2fe3d-9d52-4672-9fe3-4c90fe965f58'::uuid, 'leather')    -- Zemen Bank's Branded Table Organizers
)
UPDATE projects p SET lead_department_id = d.id
  FROM m JOIN job_departments d ON d.code = m.code
 WHERE p.id = m.id AND p.lead_department_id IS NULL;

-- 2. Deals: link each won deal to the project its proforma or contract is on.
UPDATE opportunities o SET project_id = x.project_id
  FROM (
    SELECT DISTINCT ON (opportunity_id) opportunity_id, project_id FROM (
      SELECT opportunity_id, project_id, 1 AS pri, created_at FROM contracts
       WHERE opportunity_id IS NOT NULL AND project_id IS NOT NULL AND status <> 'archived'
      UNION ALL
      SELECT opportunity_id, project_id, 2, created_at FROM proformas
       WHERE opportunity_id IS NOT NULL AND project_id IS NOT NULL AND status <> 'superseded'
    ) l ORDER BY opportunity_id, pri, created_at DESC
  ) x
 WHERE o.id = x.opportunity_id AND o.project_id IS NULL;

-- Endurance Shop: same client and name as the project, nothing links them yet.
UPDATE opportunities o SET project_id = p.id
  FROM projects p
 WHERE o.project_id IS NULL AND o.stage = 'won' AND lower(btrim(o.title)) = 'endurance shop'
   AND lower(btrim(p.project_name)) = 'endurance shop' AND p.client_id = o.client_id;

-- A deal's lead department follows its project's.
UPDATE opportunities o SET lead_department_id = p.lead_department_id
  FROM projects p WHERE p.id = o.project_id AND o.lead_department_id IS NULL AND p.lead_department_id IS NOT NULL;

-- 3. Deals: old stage names to new; a won deal whose project already has
--    work orders is handed over.
UPDATE opportunities SET stage = deal_stage(stage) WHERE stage IN ('lead', 'qualified', 'site_visit', 'quoted', 'negotiating');
UPDATE opportunities o SET stage = 'handed_over', handed_over_at = now()
 WHERE o.stage = 'won' AND o.project_id IS NOT NULL
   AND EXISTS (SELECT 1 FROM work_orders w WHERE w.project_id = o.project_id);

-- 4. Archive the empty draft contracts (no value, no signed date, no file,
--    nothing billed or requested against them). 57 on Dec 29.
UPDATE contracts c SET status = 'archived'
 WHERE c.status = 'draft' AND COALESCE(c.contract_value, 0) = 0
   AND c.signed_date IS NULL AND c.document_url IS NULL
   AND NOT EXISTS (SELECT 1 FROM sales s WHERE s.contract_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM client_payment_requests r WHERE r.contract_id = c.id)
   AND NOT EXISTS (SELECT 1 FROM projects p WHERE p.base_contract_id = c.id);

-- 5. Work orders: the department doing them.
UPDATE work_orders SET department_id = (SELECT id FROM job_departments WHERE code = 'workshop')
 WHERE department_id IS NULL AND work_type = 'workshop';
UPDATE work_orders w SET department_id = p.lead_department_id
  FROM projects p WHERE p.id = w.project_id AND w.department_id IS NULL AND p.lead_department_id IS NOT NULL;

ALTER TABLE projects ENABLE TRIGGER set_updated_at;
ALTER TABLE work_orders ENABLE TRIGGER trg_work_orders_updated_at;
COMMIT;
