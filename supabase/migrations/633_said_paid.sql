-- "Said paid, check the bank": an invoice the client says they paid, with no
-- bank credit matched to it yet. It stays Invoiced (and in the books as owed)
-- until the money is found; the mark only keeps people from chasing it.
ALTER TABLE public.sales ADD COLUMN IF NOT EXISTS said_paid boolean NOT NULL DEFAULT false;
COMMENT ON COLUMN public.sales.said_paid IS 'The client says this invoice is paid, but no bank credit is matched to it yet. Only means something while the sale is Invoiced.';

-- The 20 invoices whose notes already say so (EFF 2026 client list).
UPDATE public.sales SET said_paid = true
WHERE sales_status = 'Invoiced' AND NOT COALESCE(is_archived, false)
  AND notes LIKE 'Marked paid on the EFF client list; no credit seen%';

CREATE OR REPLACE VIEW public.v_client_relationships WITH (security_invoker = true) AS
WITH win AS (
  SELECT COALESCE((SELECT value FROM sales_settings WHERE key = 'contact_active_days'), 90::numeric)::integer AS active_days
)
SELECT c.id AS client_id,
  c.client_name, c.logo_url, c.tin, c.business_type, c.phone_number, c.email, c.address,
  c.created_at AS client_since,
  p.projects_total, p.projects_open, p.open_contract_value,
  ct.contacts_total, ct.contacts_active,
  ia.last_interaction_at, ia.interactions_recent,
  ns.next_step, ns.next_step_due, ns.next_steps_open,
  d.open_deals, d.pipeline_value, d.lost_deals,
  k.contracts_signed, k.contracted_value,
  m.invoiced, m.received,
  m.invoiced - m.received AS outstanding,
  m.last_payment_at,
  COALESCE(e.docs_missing, 0::numeric) AS docs_missing,
  (SELECT active_days FROM win) AS active_window_days,
  LEAST(c.created_at, f.first_project, f.first_sale, f.first_deal, f.first_contract, f.first_talk) AS first_seen,
  m.unpaid_invoices,
  m.oldest_unpaid,
  p.lead_departments,
  pk.package_events,
  m.said_paid,
  m.oldest_owed,
  m.oldest_said_paid
FROM clients c
LEFT JOIN LATERAL (
  SELECT count(*) AS projects_total,
    count(*) FILTER (WHERE pr.active_for_year AND NOT COALESCE(pr.is_internal, false)) AS projects_open,
    COALESCE(sum(pr.contract_value) FILTER (WHERE pr.active_for_year AND NOT COALESCE(pr.is_internal, false)), 0::numeric) AS open_contract_value,
    string_agg(DISTINCT jd.name, ', ' ORDER BY jd.name) AS lead_departments
  FROM projects pr
  LEFT JOIN job_departments jd ON jd.id = pr.lead_department_id
  WHERE pr.client_id = c.id) p ON true
LEFT JOIN LATERAL (
  SELECT count(*) FILTER (WHERE cc.is_active) AS contacts_total,
    count(*) FILTER (WHERE cc.is_active AND EXISTS (
      SELECT 1 FROM client_interactions i
      WHERE i.contact_id = cc.id AND i.occurred_at >= now() - make_interval(days => (SELECT active_days FROM win)))) AS contacts_active
  FROM client_contacts cc
  WHERE cc.client_id = c.id) ct ON true
LEFT JOIN LATERAL (
  SELECT max(i.occurred_at) AS last_interaction_at,
    count(*) FILTER (WHERE i.occurred_at >= now() - make_interval(days => (SELECT active_days FROM win))) AS interactions_recent
  FROM client_interactions i
  WHERE i.client_id = c.id) ia ON true
LEFT JOIN LATERAL (
  SELECT (array_agg(i.next_step ORDER BY i.next_step_due, i.occurred_at))[1] AS next_step,
    min(i.next_step_due) AS next_step_due,
    count(*) AS next_steps_open
  FROM client_interactions i
  WHERE i.client_id = c.id AND i.next_step IS NOT NULL AND i.next_step_done_at IS NULL) ns ON true
LEFT JOIN LATERAL (
  SELECT count(*) FILTER (WHERE o.stage IN ('enquiry','design_quote','quote_sent','lead','qualified','site_visit','quoted','negotiating')) AS open_deals,
    COALESCE(sum(o.estimated_value) FILTER (WHERE o.stage IN ('enquiry','design_quote','quote_sent','lead','qualified','site_visit','quoted','negotiating')), 0::numeric) AS pipeline_value,
    count(*) FILTER (WHERE o.stage = 'lost') AS lost_deals
  FROM opportunities o
  WHERE o.client_id = c.id) d ON true
LEFT JOIN LATERAL (
  SELECT count(*) FILTER (WHERE ko.status <> 'draft') AS contracts_signed,
    COALESCE(sum(ko.contract_value) FILTER (WHERE ko.status <> 'draft'), 0::numeric) AS contracted_value
  FROM contracts ko
  WHERE ko.client_id = c.id) k ON true
LEFT JOIN LATERAL (
  SELECT COALESCE(sum(s.amount) FILTER (WHERE s.sales_status IN ('Invoiced','Paid')), 0::numeric) AS invoiced,
    COALESCE(sum(s.amount) FILTER (WHERE s.sales_status = 'Paid'), 0::numeric) AS received,
    max(s.payment_date) FILTER (WHERE s.sales_status = 'Paid') AS last_payment_at,
    count(*) FILTER (WHERE s.sales_status = 'Invoiced') AS unpaid_invoices,
    min(COALESCE(s.due_date, s.date)) FILTER (WHERE s.sales_status = 'Invoiced') AS oldest_unpaid,
    COALESCE(sum(s.amount) FILTER (WHERE s.sales_status = 'Invoiced' AND s.said_paid), 0::numeric) AS said_paid,
    min(COALESCE(s.due_date, s.date)) FILTER (WHERE s.sales_status = 'Invoiced' AND NOT s.said_paid) AS oldest_owed,
    min(COALESCE(s.due_date, s.date)) FILTER (WHERE s.sales_status = 'Invoiced' AND s.said_paid) AS oldest_said_paid
  FROM sales s
  WHERE s.client_id = c.id AND NOT COALESCE(s.is_archived, false)) m ON true
LEFT JOIN LATERAL (
  SELECT string_agg(DISTINCT ppr.project_name, ', ' ORDER BY ppr.project_name) AS package_events
  FROM sales s
  JOIN project_packages pp ON pp.id = s.package_id
  JOIN projects ppr ON ppr.id = pp.project_id
  WHERE s.client_id = c.id AND NOT COALESCE(s.is_archived, false)) pk ON true
LEFT JOIN LATERAL (
  SELECT sum(se.docs_missing) AS docs_missing
  FROM v_sales_engagements se
  WHERE se.client_id = c.id) e ON true
LEFT JOIN LATERAL (
  SELECT (SELECT min(pr.start_date)::timestamptz FROM projects pr WHERE pr.client_id = c.id) AS first_project,
    (SELECT min(s.date)::timestamptz FROM sales s WHERE s.client_id = c.id AND NOT COALESCE(s.is_archived, false)) AS first_sale,
    (SELECT min(o.created_at) FROM opportunities o WHERE o.client_id = c.id) AS first_deal,
    (SELECT min(ko.signed_date)::timestamptz FROM contracts ko WHERE ko.client_id = c.id) AS first_contract,
    (SELECT min(i.occurred_at) FROM client_interactions i WHERE i.client_id = c.id) AS first_talk) f ON true;
