-- 639: A CPO goes to the project's client, never to a vendor.
--
-- The CPO form read the client only from a contract, so the 40 projects with
-- a client but no contract left "Made out to" empty, and a project whose
-- contracts are with many sponsors took one of them. The form now starts from
-- the project's own client. The names on CPOs also stop counting as vendors
-- somebody typed in (562).

-- Project managers read projects but not clients.
CREATE OR REPLACE FUNCTION public.cpo_project_client(p_project uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
  SELECT NULLIF(btrim(c.client_name), '') FROM projects p JOIN clients c ON c.id = p.client_id WHERE p.id = p_project AND can_request_cpo(p_project)
$$;
REVOKE ALL ON FUNCTION public.cpo_project_client(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cpo_project_client(uuid) TO authenticated;

DO $$
DECLARE d text; f text; a text; b text;
BEGIN
  FOR f, a, b IN VALUES
    ('public.typed_vendor_names()', 'WHERE x.vendor_id IS NULL AND', 'WHERE x.expense_type IS DISTINCT FROM ''cpo_bond'' AND x.vendor_id IS NULL AND'),
    ('public.link_typed_vendor(text,uuid)', 'WHERE vendor_id IS NULL AND', 'WHERE expense_type IS DISTINCT FROM ''cpo_bond'' AND vendor_id IS NULL AND')
  LOOP
    d := pg_get_functiondef(f::regprocedure);
    CONTINUE WHEN position('cpo_bond' IN d) > 0;
    IF position(a IN d) = 0 THEN RAISE EXCEPTION '% reads differently than expected', f; END IF;
    EXECUTE replace(d, a, b);
  END LOOP;
END $$;
