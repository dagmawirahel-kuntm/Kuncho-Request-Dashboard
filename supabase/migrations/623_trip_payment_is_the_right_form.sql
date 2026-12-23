-- 623: A trip's own payment form is the right form.
--
-- 618 sends transport to its trip, but it also stopped the trip's own
-- "Request payment" form, so no transport payment could be raised at all.
-- A payment for a trip that isn't paid for yet goes through; transport
-- with no trip, or a second payment for the same trip, is still stopped.

CREATE OR REPLACE FUNCTION public.trg_expense_right_form() RETURNS trigger
LANGUAGE plpgsql SET search_path TO 'public' AS $$
DECLARE v_kind text; v_type text := NEW.expense_type::text; v_said boolean := false; v_reason text := NULLIF(btrim(COALESCE(NEW.plain_reason, '')), '');
BEGIN
  IF current_user <> 'authenticated' OR NEW.split_parent_id IS NOT NULL THEN RETURN NEW; END IF;
  IF v_type NOT IN ('general', 'labor_payment', 'transportation') OR NOT expense_routing_on() THEN RETURN NEW; END IF;
  -- Raised from the trip's own Request payment form: a trip not paid for yet, on its project.
  IF v_type = 'transportation' AND EXISTS (
    SELECT 1 FROM transportation_requests t
     WHERE t.expense_id IS NULL AND t.job_status::text <> 'cancelled'
       AND NEW.item_service_description = 'Transport: ' || COALESCE(t.request_name, 'job')
       AND (t.project_id IS NULL OR t.project_id = NEW.project_id)) THEN
    RETURN NEW;
  END IF;
  IF v_type = 'labor_payment' THEN v_kind := 'labour'; v_said := true;
  ELSIF v_type = 'transportation' THEN v_kind := 'transport'; v_said := true;
  ELSE
    v_kind := expense_reads_like(NEW.item_service_description, NEW.category_id);
    v_said := NEW.category_id IS NOT NULL AND expense_reads_like('', NEW.category_id) IS NOT NULL;
  END IF;
  IF v_kind = 'personal' AND NOT sees_owner_drawings() AND v_said THEN
    RAISE EXCEPTION 'Personal money has its own form: New expense, then Personal';
  END IF;
  IF v_kind IS NULL OR v_kind = 'personal' THEN RETURN NEW; END IF;
  -- Recording what the bank already paid out.
  IF v_reason IS NULL AND COALESCE(NEW.notes, '') LIKE 'Recorded from the bank%' AND COALESCE(get_user_role()::text IN ('admin', 'finance'), false) THEN
    NEW.plain_reason := 'Recorded from the bank statement';
    RETURN NEW;
  END IF;
  IF COALESCE(get_user_role()::text IN ('admin', 'finance'), false) THEN
    IF v_reason IS NULL OR length(v_reason) < 5 THEN
      RAISE EXCEPTION 'This is %. Use its own form, or write why it stays a plain expense', CASE v_kind WHEN 'labour' THEN 'someone''s work' ELSE 'transport' END;
    END IF;
    RETURN NEW;
  END IF;
  -- The words can be wrong; the type and the ledger are what the person chose.
  IF v_said OR v_reason IS NULL OR length(v_reason) < 5 THEN
    RAISE EXCEPTION '%', CASE v_kind
      WHEN 'labour' THEN 'This is someone''s work, so it needs its job order. Reload the page, press New expense and choose Someone''s work'
      ELSE 'This is transport, so it needs its trip. Reload the page, press New expense and choose Moving things or people' END;
  END IF;
  RETURN NEW;
END $$;
