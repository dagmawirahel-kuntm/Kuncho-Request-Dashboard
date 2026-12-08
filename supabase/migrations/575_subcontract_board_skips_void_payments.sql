-- 575: A voided payment no longer counts as requested on a subcontract.
--
-- v_subcontract_board summed every payment on a subcontract except rejected
-- ones, so a payment voided to be redone stayed in "requested". Ashenafi Geto
-- Belayneh x Businesses' Fiber Decoration (Midroc Carrefour Event) showed
-- 505,250 requested against 270,250 agreed: the voided 235,000 (the figure
-- before VAT) plus its 270,250 replacement. Voided and archived payments are
-- now left out of "requested" and "paid".
CREATE OR REPLACE VIEW v_subcontract_board WITH (security_invoker = true) AS
WITH c AS (
  SELECT engagement_id, sum(certified_amount) AS certified, count(*) AS certs, max(certified_at) AS last_cert_at
  FROM subcontractor_completion_certificates GROUP BY engagement_id
), x AS (
  SELECT e.id AS engagement_id,
         sum(ex.amount_etb) FILTER (WHERE ex.approval_status::text <> 'rejected' AND ex.payment_state IS DISTINCT FROM 'void' AND NOT COALESCE(ex.is_archived, false)) AS requested,
         sum(ex.amount_etb) FILTER (WHERE ex.approval_status::text <> 'rejected' AND ex.payment_state = ANY (ARRAY['paid', 'sent']) AND NOT COALESCE(ex.is_archived, false)) AS paid
  FROM subcontractor_engagements e
  JOIN expenses ex ON ex.subcontractor_engagement_id = e.id OR ex.id = e.recorded_from_expense_id
  GROUP BY e.id
), u AS (
  SELECT engagement_id, max(created_at) AS last_update_at, count(*) AS updates
  FROM subcontract_progress_updates GROUP BY engagement_id
), r AS (
  SELECT subcontract_rated_ids() AS subcontract_id
), n AS (
  SELECT engagement_id, count(*) AS line_count FROM subcontract_lines GROUP BY engagement_id
), b AS (
  SELECT e.id, e.vendor_id, v.vendor_name, v.phone_contact AS vendor_phone, e.project_id, p.project_name,
         e.scope_of_work, e.agreed_amount, e.status, e.start_date, e.target_completion_date,
         COALESCE(e.percent_complete, 0::numeric) AS percent_complete, e.approved_at, e.created_at, e.notes,
         COALESCE(c.certified, 0::numeric) AS certified, COALESCE(c.certs, 0::bigint) AS certs, c.last_cert_at,
         COALESCE(x.requested, 0::numeric) AS requested, COALESCE(x.paid, 0::numeric) AS paid,
         GREATEST(round(e.agreed_amount * COALESCE(e.percent_complete, 0::numeric) / 100.0 - COALESCE(c.certified, 0::numeric)), 0::numeric) AS uncertified_work,
         GREATEST(e.agreed_amount - COALESCE(c.certified, 0::numeric), 0::numeric) AS left_to_certify,
         e.target_completion_date < CURRENT_DATE AND e.status = ANY (ARRAY['drafting', 'agreed', 'in_progress']) AS overdue,
         CASE WHEN e.target_completion_date < CURRENT_DATE AND e.status = ANY (ARRAY['drafting', 'agreed', 'in_progress'])
              THEN CURRENT_DATE - e.target_completion_date ELSE NULL::integer END AS days_late,
         COALESCE(u.last_update_at, e.updated_at) AS last_update_at, COALESCE(u.updates, 0::bigint) AS updates,
         CURRENT_DATE - COALESCE(u.last_update_at, e.updated_at)::date AS days_since_update,
         r.subcontract_id IS NOT NULL AS rated,
         e.work_order_id, wo.title AS work_order_title, COALESCE(n.line_count, 0::bigint) AS line_count
  FROM subcontractor_engagements e
  LEFT JOIN vendors v ON v.id = e.vendor_id
  LEFT JOIN projects p ON p.id = e.project_id
  LEFT JOIN work_orders wo ON wo.id = e.work_order_id
  LEFT JOIN c ON c.engagement_id = e.id
  LEFT JOIN x ON x.engagement_id = e.id
  LEFT JOIN u ON u.engagement_id = e.id
  LEFT JOIN r ON r.subcontract_id = e.id
  LEFT JOIN n ON n.engagement_id = e.id
)
SELECT id, vendor_id, vendor_name, vendor_phone, project_id, project_name, scope_of_work, agreed_amount, status,
       start_date, target_completion_date, percent_complete, approved_at, created_at, notes, certified, certs,
       last_cert_at, requested, paid, uncertified_work, left_to_certify, overdue, days_late, last_update_at,
       updates, days_since_update, rated,
       CASE
         WHEN status = 'terminated' THEN NULL::text
         WHEN status = 'drafting' THEN 'agree'
         WHEN overdue THEN 'overdue'
         WHEN uncertified_work >= GREATEST(agreed_amount * 0.05, 1::numeric) THEN 'certify'
         WHEN status = 'agreed' AND COALESCE(start_date, CURRENT_DATE) <= CURRENT_DATE THEN 'start'
         WHEN status = 'in_progress' AND percent_complete >= 100::numeric THEN 'complete'
         WHEN status = 'in_progress' AND days_since_update >= 7 THEN 'update'
         WHEN status = 'completed' AND left_to_certify > 0.5 THEN 'certify'
         WHEN status = 'completed' AND NOT rated THEN 'rate'
         ELSE NULL::text
       END AS next_step,
       work_order_id, work_order_title, line_count
FROM b;
