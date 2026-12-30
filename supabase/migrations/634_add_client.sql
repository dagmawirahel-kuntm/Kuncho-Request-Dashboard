-- Adding a client in one go: the client, who we talk to there, the deal they
-- asked for and the first next step. All of it is saved or none of it. It
-- runs as the person adding, so the usual row rules decide who may.
CREATE OR REPLACE FUNCTION public.add_client(p jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO 'public'
AS $function$
DECLARE
  v_name   text := btrim(COALESCE(p->>'name', ''));
  v_tin    text := NULLIF(btrim(COALESCE(p->>'tin', '')), '');
  v_phone  text := NULLIF(btrim(COALESCE(p->>'phone', '')), '');
  v_email  text := NULLIF(btrim(COALESCE(p->>'email', '')), '');
  v_person text := NULLIF(btrim(COALESCE(p->>'person', '')), '');
  v_nature text := NULLIF(p->>'nature', '');
  v_title  text := NULLIF(btrim(COALESCE(p->>'title', '')), '');
  v_next   text := NULLIF(btrim(COALESCE(p->>'next_step', '')), '');
  v_due    date := NULLIF(p->>'next_step_due', '')::date;
  v_client uuid;
  v_contact uuid;
  v_deal   uuid;
BEGIN
  IF v_name = '' THEN RAISE EXCEPTION 'Give the client a name'; END IF;
  IF v_tin IS NOT NULL AND v_tin !~ '^\d{10}$' THEN RAISE EXCEPTION 'A TIN has 10 digits'; END IF;
  IF v_title IS NOT NULL AND v_nature IS NULL THEN RAISE EXCEPTION 'Pick the kind of job, so the right department gets it'; END IF;
  IF v_due IS NOT NULL AND v_next IS NULL THEN RAISE EXCEPTION 'Say what the next step is for that date'; END IF;

  INSERT INTO clients (client_name, business_type, tin, email, phone_number)
  VALUES (v_name, NULLIF(p->>'type', ''), v_tin, v_email, v_phone)
  RETURNING id INTO v_client;

  IF v_person IS NOT NULL THEN
    INSERT INTO client_contacts (client_id, full_name, role, phone, is_primary, created_by)
    VALUES (v_client, v_person, COALESCE(NULLIF(p->>'role', ''), 'other'), v_phone, true, auth.uid())
    RETURNING id INTO v_contact;
  END IF;

  IF v_nature IS NOT NULL THEN
    INSERT INTO opportunities (title, client_id, stage, nature, estimated_value, source, next_step, next_step_due)
    VALUES (COALESCE(v_title, 'Enquiry from ' || v_name), v_client, 'enquiry', v_nature,
            NULLIF(p->>'value', '')::numeric, NULLIF(p->>'source', ''), v_next, v_due)
    RETURNING id INTO v_deal;
  ELSIF v_next IS NOT NULL THEN
    -- No deal to hang it on, so the next step sits on their first talk.
    INSERT INTO client_interactions (client_id, contact_id, kind, summary, next_step, next_step_due, logged_by)
    VALUES (v_client, v_contact, 'other', 'Added as a client', v_next, v_due, auth.uid());
  END IF;

  RETURN jsonb_build_object('client_id', v_client, 'contact_id', v_contact, 'opportunity_id', v_deal);
END $function$;

REVOKE ALL ON FUNCTION public.add_client(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_client(jsonb) TO authenticated;
