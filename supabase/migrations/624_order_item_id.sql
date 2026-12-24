-- 624: A line added while editing a purchase request.
--
-- The form saves old and new lines in one go. The old ones carry an id, so
-- the new ones arrived with an empty one, and the whole save was refused
-- ("null value in column id"). A line that arrives without an id gets one.

CREATE OR REPLACE FUNCTION public.order_item_give_id()
RETURNS trigger LANGUAGE plpgsql SET search_path TO 'public' AS $$
BEGIN
  NEW.id := COALESCE(NEW.id, gen_random_uuid());
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.order_item_give_id() FROM public, anon, authenticated;
CREATE OR REPLACE TRIGGER trg_00_order_item_id BEFORE INSERT ON public.order_items
  FOR EACH ROW WHEN (NEW.id IS NULL) EXECUTE FUNCTION public.order_item_give_id();
