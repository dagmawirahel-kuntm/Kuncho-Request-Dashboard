-- 585 · The client accepts (or declines) a variation order online
--
-- A variation order goes to the client as an addendum to the agreement
-- (459), and was marked agreed by hand once the signed paper came back. Now:
--   * the addendum is filed in the document register like proformas and
--     contracts (doc type 'variation'), so it is printed, sent as an HTML
--     file, shared by link and emailed with its QR check
--   * "Get acceptance link" gives the client a page (no sign-in) with the
--     addendum and a form: name, position, signature, accept or decline
--   * accepting marks the VO agreed; declining closes it with the reason;
--     the addendum then prints with the client's acceptance filled in, and
--     the people who raised and submitted it are told
-- Agreeing by hand (with the signed paper) still works as before.

-- ── The document register takes variation orders ───────────────────────────
ALTER TABLE public.issued_documents DROP CONSTRAINT IF EXISTS issued_documents_doc_type_check;
ALTER TABLE public.issued_documents ADD CONSTRAINT issued_documents_doc_type_check
  CHECK (doc_type = ANY (ARRAY['proforma', 'invoice', 'client_payment_request', 'purchase_order', 'contract', 'variation']));

CREATE OR REPLACE FUNCTION public.can_issue_document(p_doc_type text)
 RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public'
AS $function$
  SELECT COALESCE(CASE p_doc_type
    WHEN 'purchase_order' THEN get_user_role() = ANY (ARRAY['admin', 'executive', 'finance', 'procurement_officer']::user_role[])
    WHEN 'proforma'       THEN get_user_role() = ANY (ARRAY['admin', 'executive', 'finance', 'sales']::user_role[])
    WHEN 'contract'       THEN get_user_role() = ANY (ARRAY['admin', 'executive', 'finance', 'sales']::user_role[])
    WHEN 'variation'      THEN get_user_role() = ANY (ARRAY['admin', 'executive', 'finance', 'project_manager', 'operations_manager']::user_role[])
                               OR is_ops_manager()
    ELSE get_user_role() = ANY (ARRAY['admin', 'executive', 'finance']::user_role[])
  END, false);
$function$;

-- ── The client's answer ────────────────────────────────────────────────────
ALTER TABLE public.variation_orders
  ADD COLUMN IF NOT EXISTS client_token text UNIQUE,
  ADD COLUMN IF NOT EXISTS client_response text CHECK (client_response IN ('accepted', 'declined')),
  ADD COLUMN IF NOT EXISTS client_signed_name text,
  ADD COLUMN IF NOT EXISTS client_signed_title text,
  ADD COLUMN IF NOT EXISTS client_signature text,
  ADD COLUMN IF NOT EXISTS client_response_note text,
  ADD COLUMN IF NOT EXISTS client_responded_at timestamptz;
COMMENT ON COLUMN public.variation_orders.client_token IS 'The client''s acceptance link (585)';
COMMENT ON COLUMN public.variation_orders.client_signature IS 'The signature the client drew when accepting online (PNG data URL, 585)';

INSERT INTO notification_kinds (kind, grp, label, description, default_priority, sort_order) VALUES
  ('variation.client_response', 'Projects', 'A client answered a variation order', 'The client accepted or declined a variation order online', 'normal', 40)
ON CONFLICT (kind) DO NOTHING;

-- The link for the client: made once, kept. A VO ready to send counts as
-- sent once its link is made.
CREATE OR REPLACE FUNCTION public.variation_client_link(p_id uuid)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v variation_orders%ROWTYPE;
BEGIN
  IF NOT (can_manage_variations() OR COALESCE(get_user_role()::text = 'finance', false)) THEN RAISE EXCEPTION 'Not allowed'; END IF;
  SELECT * INTO v FROM variation_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Variation not found'; END IF;
  IF v.status NOT IN ('ready', 'sent') THEN
    RAISE EXCEPTION 'Only a variation ready to send, or sent and not answered, can go to the client for acceptance';
  END IF;
  IF v.client_token IS NULL THEN
    UPDATE variation_orders SET client_token = staff_detail_token() WHERE id = p_id RETURNING * INTO v;
  END IF;
  IF v.status = 'ready' THEN
    UPDATE variation_orders SET status = 'sent', sent_at = now(), sent_to = 'Shared online for acceptance' WHERE id = p_id;
  END IF;
  RETURN v.client_token;
END $$;
REVOKE ALL ON FUNCTION public.variation_client_link(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.variation_client_link(uuid) TO authenticated;

-- What the client's page shows: the addendum as filed, and where it stands.
CREATE OR REPLACE FUNCTION public.variation_client_open(p_token text)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v variation_orders%ROWTYPE; v_html text; v_project text; v_client text; v_code text;
BEGIN
  IF NULLIF(btrim(COALESCE(p_token, '')), '') IS NULL THEN RETURN jsonb_build_object('state', 'gone'); END IF;
  SELECT * INTO v FROM variation_orders WHERE client_token = p_token;
  IF NOT FOUND THEN RETURN jsonb_build_object('state', 'gone'); END IF;
  SELECT p.project_name, c.client_name INTO v_project, v_client
    FROM projects p LEFT JOIN clients c ON c.id = p.client_id WHERE p.id = v.project_id;
  SELECT vo_code INTO v_code FROM v_variation_orders WHERE id = v.id;
  SELECT d.html INTO v_html FROM issued_documents d
   WHERE d.doc_type = 'variation' AND d.source_id = v.id AND d.status = 'issued' AND d.html IS NOT NULL
   ORDER BY d.version DESC LIMIT 1;
  RETURN jsonb_build_object(
    'state', CASE WHEN v.client_response IS NOT NULL THEN v.client_response
                  WHEN v.status IN ('ready', 'sent') THEN 'open'
                  WHEN v.status = 'agreed' THEN 'accepted'
                  ELSE 'closed' END,
    'code', v_code, 'title', v.title, 'project', v_project, 'client', v_client,
    'total', v.total, 'days', v.time_extension_days, 'html', v_html,
    'signed_name', v.client_signed_name, 'signed_title', v.client_signed_title, 'responded_at', v.client_responded_at);
END $$;
REVOKE ALL ON FUNCTION public.variation_client_open(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.variation_client_open(text) TO anon, authenticated;

-- The client accepts (signing) or declines (saying why).
CREATE OR REPLACE FUNCTION public.variation_client_respond(p_token text, p_accept boolean, p_name text, p_title text,
                                                           p_signature text DEFAULT NULL, p_note text DEFAULT NULL)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE v variation_orders%ROWTYPE; v_code text; v_name text := left(btrim(COALESCE(p_name, '')), 120);
  v_title text := left(NULLIF(btrim(COALESCE(p_title, '')), ''), 120); v_note text := left(NULLIF(btrim(COALESCE(p_note, '')), ''), 1000);
BEGIN
  SELECT * INTO v FROM variation_orders WHERE client_token = p_token AND p_token IS NOT NULL FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'This link is no longer in use'; END IF;
  IF v.client_response IS NOT NULL OR v.status NOT IN ('ready', 'sent') THEN
    RAISE EXCEPTION 'This variation order has already been answered';
  END IF;
  IF v_name = '' THEN RAISE EXCEPTION 'Write your name'; END IF;
  IF p_accept THEN
    IF COALESCE(p_signature, '') !~ '^data:image/png;base64,' THEN RAISE EXCEPTION 'Sign in the box to accept'; END IF;
    IF length(p_signature) > 400000 THEN RAISE EXCEPTION 'The signature is too large — clear it and sign again'; END IF;
    UPDATE variation_orders SET status = 'agreed', agreed_at = now(), agreed_on = current_date,
           agreement_note = 'Accepted online by ' || v_name || COALESCE(', ' || v_title, '') || COALESCE(' — ' || v_note, ''),
           client_response = 'accepted', client_signed_name = v_name, client_signed_title = v_title,
           client_signature = p_signature, client_response_note = v_note, client_responded_at = now(),
           sent_at = COALESCE(sent_at, now())
     WHERE id = v.id;
  ELSE
    IF v_note IS NULL THEN RAISE EXCEPTION 'Say why the variation is declined'; END IF;
    UPDATE variation_orders SET status = 'declined', closed_at = now(),
           close_note = 'Declined online by ' || v_name || COALESCE(', ' || v_title, '') || ': ' || v_note,
           client_response = 'declined', client_signed_name = v_name, client_signed_title = v_title,
           client_response_note = v_note, client_responded_at = now(), sent_at = COALESCE(sent_at, now())
     WHERE id = v.id;
  END IF;
  SELECT vo_code INTO v_code FROM v_variation_orders WHERE id = v.id;
  PERFORM notify(ARRAY(SELECT DISTINCT u FROM unnest(ARRAY[v.created_by, v.submitted_by]) u WHERE u IS NOT NULL),
    'variation.client_response',
    format('%s %s by the client', COALESCE(v_code, 'A variation order'), CASE WHEN p_accept THEN 'accepted' ELSE 'declined' END),
    concat_ws(' · ', v.title, v_name || COALESCE(', ' || v_title, ''), v_note),
    '/variations/' || v.id, 'variation', v.id);
END $$;
REVOKE ALL ON FUNCTION public.variation_client_respond(text, boolean, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.variation_client_respond(text, boolean, text, text, text, text) TO anon, authenticated;
