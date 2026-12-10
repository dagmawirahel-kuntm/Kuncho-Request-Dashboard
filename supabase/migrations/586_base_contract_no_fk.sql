-- 586: the Contracts list stopped loading after 584.
--
-- 584 gave projects.base_contract_id a foreign key to contracts. With that,
-- contracts and projects are linked two ways (contracts.project_id and
-- projects.base_contract_id), so the API can no longer tell which one
-- "contracts?select=*,projects(project_name)" means and refuses it with
-- HTTP 300 (PGRST201) — the Contracts page showed nothing.
--
-- The column stays; only the foreign key goes. What it did on delete (clear
-- the common contract) is kept by a trigger, and project_set_common_contract
-- already checks the contract belongs to the project.

ALTER TABLE public.projects DROP CONSTRAINT IF EXISTS projects_base_contract_id_fkey;

CREATE OR REPLACE FUNCTION public.clear_deleted_base_contract()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
BEGIN
  PERFORM set_config('kuncho.contract_sync', 'on', true);
  UPDATE projects SET base_contract_id = NULL WHERE base_contract_id = OLD.id;
  PERFORM set_config('kuncho.contract_sync', 'off', true);
  RETURN OLD;
END $$;
DROP TRIGGER IF EXISTS trg_clear_deleted_base_contract ON public.contracts;
CREATE TRIGGER trg_clear_deleted_base_contract AFTER DELETE ON public.contracts
  FOR EACH ROW EXECUTE FUNCTION public.clear_deleted_base_contract();

-- The API reloads its picture of the tables.
NOTIFY pgrst, 'reload schema';
