-- 592: indirect costs spread onto projects, month by month, back to the
-- start of the fiscal year.
--
-- Two pools each month (Ethiopian tax months, like the salary allocation):
--
-- * Workshop: everything carried by the Workshop, Workshop Maintenance and
--   Workshop PPE buckets (Zuriyash's supplies, machine upkeep, PPE) plus the
--   part of workshop staff salaries not already on a project. Spread by the
--   worker-days each project used that month (site crew sheets and the
--   workshop day sheet); a month with no worker-days falls back to direct cost.
-- * Office & admin: office salaries, rent, office and admin, vehicles,
--   transport, marketing and other overhead buckets, bills marked company
--   overhead, receipt-facilitation commission, bank and petty-cash charges.
--   Spread by each project's share of that month's direct cost.
--
-- Not spread: costs that only lack a project (bills and goods receipts with
-- no project, which belong in "Needs a project"), taxes and government fees,
-- owner drawings, loans, equipment bought, company stock.
--
-- Posted as one journal entry a month (source 'overhead_allocation'): 6801
-- "Overhead carried by projects" on each project, and 6802 offsetting it on
-- the buckets it came from, so company totals don't change and every project
-- report shows the overhead in its Overhead group. Re-running replaces the
-- month's entry.
--
-- Workshop staff salaries: sync_salary_allocation now puts the part of a
-- workshop person's month not recorded on any project onto the Workshop
-- bucket (until now it stayed on no project), so it joins the workshop pool.

-- ── Accounts ─────────────────────────────────────────────────────────────
INSERT INTO chart_of_accounts (account_code, account_name, nature, parent_account_id, is_postable, active, cash_flow_section, system_key, description)
SELECT '6800', 'Overhead spread to projects', 'Expense', (SELECT id FROM chart_of_accounts WHERE account_code = '6000'), false, true, NULL, NULL,
       'Indirect costs carried by projects (592).'
 WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE account_code = '6800');
INSERT INTO chart_of_accounts (account_code, account_name, nature, parent_account_id, is_postable, active, cash_flow_section, system_key, description)
SELECT '6801', 'Overhead carried by projects', 'Expense', (SELECT id FROM chart_of_accounts WHERE account_code = '6800'), true, true, 'operating', 'overhead_absorbed',
       'Workshop and office overhead charged to each project by worker-days or direct cost (592).'
 WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE system_key = 'overhead_absorbed');
INSERT INTO chart_of_accounts (account_code, account_name, nature, parent_account_id, is_postable, active, cash_flow_section, system_key, description)
SELECT '6802', 'Overhead charged to projects (offset)', 'Expense', (SELECT id FROM chart_of_accounts WHERE account_code = '6800'), true, true, 'operating', 'overhead_recharged',
       'Offsets 6801 on the buckets the overhead came from, so total cost is unchanged (592).'
 WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE system_key = 'overhead_recharged');

-- ── Which buckets are which ───────────────────────────────────────────────
CREATE OR REPLACE FUNCTION overhead_bucket_kind(p_project uuid)
RETURNS text LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN p_project IS NULL THEN 'none'
    ELSE (SELECT CASE
      WHEN NOT p.is_internal THEN 'project'
      WHEN btrim(p.project_name) IN ('Workshop', 'Workshop Maintenance', 'Workshop PPE') THEN 'workshop'
      WHEN btrim(p.project_name) IN ('Taxes & Government Fees', 'Company Stock', 'Test 2', 'Owner drawings', 'Loan Installments', 'Equipment & Machinery')
           OR NOT COALESCE(p.bucket_counts_as_overhead, false) THEN 'excluded'
      ELSE 'office' END
      FROM projects p WHERE p.id = p_project)
  END
$$;

-- A cost on no project is overhead unless it's a bill or goods receipt that
-- only lacks its project.
CREATE OR REPLACE FUNCTION is_unplaced_cost(p_source_table text, p_source_id uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path TO 'public' AS $$
  SELECT CASE
    WHEN p_source_table = 'grn_cost' THEN true
    WHEN p_source_table IN ('expenses', 'expense_accrual', 'expense_po_vat_adjust', 'expense_reclass', 'expense_project_split', 'expense_input_vat')
      THEN NOT COALESCE((SELECT e.is_overhead FROM expenses e WHERE e.id = p_source_id), false)
    ELSE false
  END
$$;

-- ── Workshop salaries: the unrecorded part goes to the Workshop bucket ────
CREATE OR REPLACE FUNCTION public.sync_salary_allocation(p_y integer, p_m integer)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
DECLARE v_from date; v_to date; v_lines jsonb := '[]'::jsonb; v_total numeric;
BEGIN
  IF p_y IS NULL OR p_m IS NULL THEN RETURN; END IF;
  SELECT b.start_greg, b.end_greg INTO v_from, v_to FROM tax_period_bounds(p_y, p_m) b(start_greg, end_greg);
  IF in_current_fy(v_to) THEN
    WITH cost AS (
      SELECT ps.staff_id, sum(COALESCE(ps.gross_amount, 0) + COALESCE(ps.pension_employer, 0)) AS c
        FROM payroll_staff ps JOIN payroll p ON p.id = ps.payroll_id
       WHERE p.payment_status = 'paid' AND NOT COALESCE(p.is_archived, false) AND ps.frozen_at IS NOT NULL
         AND p.tax_ec_year = p_y AND p.tax_ec_month = p_m
       GROUP BY ps.staff_id
    ), days AS (
      SELECT u.staff_id, u.project_id, sum(u.d) AS n FROM (
        SELECT a.staff_id, a.project_id, COALESCE(a.days, 1)::numeric AS d
          FROM labour_day_allocations a JOIN labour_days ld ON ld.id = a.day_id
         WHERE a.project_id IS NOT NULL AND ld.work_date BETWEEN v_from AND v_to
        UNION ALL
        -- 590: days on the daily workshop sheet
        SELECT wl.staff_id, wl.project_id, wl.share
          FROM workshop_day_lines wl JOIN workshop_day_sheets ws ON ws.id = wl.sheet_id
         WHERE ws.status = 'submitted' AND wl.project_id IS NOT NULL
           AND ws.work_date BETWEEN v_from AND v_to
        UNION ALL
        SELECT sa.staff_id, sa.project_id, 1
          FROM staff_attendance sa
         WHERE sa.project_id IS NOT NULL AND sa.work_date BETWEEN v_from AND v_to
           AND NOT EXISTS (SELECT 1 FROM labour_day_allocations a JOIN labour_days ld ON ld.id = a.day_id
                            WHERE a.staff_id = sa.staff_id AND ld.work_date = sa.work_date)
      ) u GROUP BY u.staff_id, u.project_id
    ), tot0 AS (SELECT staff_id, sum(n) AS t FROM days GROUP BY staff_id),
    -- 592: the rest of a workshop person's month is workshop time.
    rest AS (
      SELECT c.staff_id, workshop_project_id() AS project_id, GREATEST(26 - COALESCE(t0.t, 0), 0)::numeric AS n
        FROM cost c JOIN staff s ON s.id = c.staff_id LEFT JOIN tot0 t0 ON t0.staff_id = c.staff_id
       WHERE s.staff_type IN ('Work Shop', 'Leather Workshop') AND workshop_project_id() IS NOT NULL
    ), days2 AS (SELECT * FROM days UNION ALL SELECT * FROM rest WHERE n > 0),
    tot AS (SELECT staff_id, sum(n) AS t FROM days2 GROUP BY staff_id),
    share AS (
      SELECT d.project_id, round(c.c * d.n / GREATEST(t.t, 26), 2) AS amt
        FROM days2 d JOIN tot t ON t.staff_id = d.staff_id JOIN cost c ON c.staff_id = d.staff_id
    ), per AS (SELECT project_id, sum(amt) AS amt FROM share GROUP BY project_id HAVING sum(amt) > 0)
    SELECT COALESCE(jsonb_agg(ledger_line(coa_id('project_salaries'), amt, 'Staff time on the project', project_id)), '[]'::jsonb),
           COALESCE(sum(amt), 0)
      INTO v_lines, v_total FROM per;
    IF v_total > 0 THEN
      v_lines := v_lines || jsonb_build_array(ledger_line(coa_id('salaries_recharged'), -v_total, 'Salaries carried by projects'));
    END IF;
  END IF;
  PERFORM ledger_sync('salary_allocation', md5('salary_allocation ' || p_y || '-' || p_m)::uuid, COALESCE(v_to, CURRENT_DATE),
                      'Salaries charged to projects: ' || ec_month_name(p_m) || ' ' || p_y, v_lines);
EXCEPTION WHEN OTHERS THEN
  PERFORM log_posting_failure('salary_allocation', md5('salary_allocation ' || p_y || '-' || p_m)::uuid, SQLERRM);
END $function$;

-- ── The monthly spread ───────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION allocate_overhead(p_y integer, p_m integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE
  v_from date; v_to date;
  v_abs uuid := coa_id('overhead_absorbed');
  v_rec uuid := coa_id('overhead_recharged');
  v_lines jsonb := '[]'::jsonb;
  v_pool_w numeric := 0; v_pool_o numeric := 0; v_drv_w numeric := 0; v_drv_o numeric := 0;
  v_w_basis text;
  v_key uuid := md5('overhead_allocation ' || p_y || '-' || p_m)::uuid;
BEGIN
  SELECT b.start_greg, b.end_greg INTO v_from, v_to FROM tax_period_bounds(p_y, p_m) b(start_greg, end_greg);
  IF v_from IS NULL OR NOT in_current_fy(v_to) THEN
    PERFORM ledger_sync('overhead_allocation', v_key, COALESCE(v_to, CURRENT_DATE), 'Overhead spread to projects', '[]'::jsonb);
    RETURN jsonb_build_object('month', p_y || '-' || p_m, 'posted', false);
  END IF;

  CREATE TEMP TABLE IF NOT EXISTS _oh_src (pool text, project_id uuid, amount numeric) ON COMMIT DROP;
  CREATE TEMP TABLE IF NOT EXISTS _oh_drv (project_id uuid, direct numeric, wdays numeric) ON COMMIT DROP;
  DELETE FROM _oh_src; DELETE FROM _oh_drv;

  -- Where the month's cost sits.
  INSERT INTO _oh_src
  SELECT CASE k.kind WHEN 'workshop' THEN 'workshop' ELSE 'office' END, x.project_id, sum(x.net)
    FROM (
      SELECT l.project_id, je.source_table, je.source_id, (l.debit - l.credit) AS net
        FROM journal_lines l
        JOIN journal_entries je ON je.id = l.journal_entry_id
        JOIN chart_of_accounts c ON c.id = l.account_id AND c.nature = 'Expense'
       WHERE je.entry_date BETWEEN v_from AND v_to
         AND je.source_table <> 'overhead_allocation'
         AND COALESCE(c.system_key, '') NOT IN ('overhead_absorbed', 'overhead_recharged')
    ) x
    CROSS JOIN LATERAL (SELECT overhead_bucket_kind(x.project_id) AS kind) k
   WHERE k.kind IN ('workshop', 'office')
      OR (k.kind = 'none' AND NOT is_unplaced_cost(x.source_table, x.source_id))
   GROUP BY 1, 2;

  -- What each project used: its direct cost, and its worker-days.
  INSERT INTO _oh_drv
  SELECT p.id,
         COALESCE((SELECT sum(l.debit - l.credit) FROM journal_lines l
                     JOIN journal_entries je ON je.id = l.journal_entry_id
                     JOIN chart_of_accounts c ON c.id = l.account_id AND c.nature = 'Expense'
                    WHERE l.project_id = p.id AND je.entry_date BETWEEN v_from AND v_to
                      AND je.source_table <> 'overhead_allocation'
                      AND COALESCE(c.system_key, '') NOT IN ('overhead_absorbed', 'overhead_recharged')), 0),
         COALESCE((SELECT sum(COALESCE(a.days, 1)) FROM labour_day_allocations a JOIN labour_days ld ON ld.id = a.day_id
                    WHERE a.project_id = p.id AND ld.work_date BETWEEN v_from AND v_to), 0)
         + COALESCE((SELECT sum(wl.share) FROM workshop_day_lines wl JOIN workshop_day_sheets ws ON ws.id = wl.sheet_id
                      WHERE wl.project_id = p.id AND ws.status = 'submitted' AND ws.work_date BETWEEN v_from AND v_to), 0)
    FROM projects p WHERE NOT COALESCE(p.is_internal, false);
  DELETE FROM _oh_drv WHERE direct <= 0 AND wdays <= 0;
  UPDATE _oh_drv SET direct = 0 WHERE direct < 0;

  SELECT COALESCE(sum(amount), 0) INTO v_pool_w FROM _oh_src WHERE pool = 'workshop';
  SELECT COALESCE(sum(amount), 0) INTO v_pool_o FROM _oh_src WHERE pool = 'office';
  SELECT COALESCE(sum(wdays), 0), COALESCE(sum(direct), 0) INTO v_drv_w, v_drv_o FROM _oh_drv;
  v_w_basis := CASE WHEN v_drv_w > 0 THEN 'worker-days' ELSE 'direct cost' END;

  -- Workshop pool.
  IF v_pool_w > 0 AND (v_drv_w > 0 OR v_drv_o > 0) THEN
    v_lines := v_lines || COALESCE((
      SELECT jsonb_agg(ledger_line(v_abs, amt, 'Workshop costs, by ' || v_w_basis, project_id))
        FROM (SELECT project_id, round(v_pool_w * CASE WHEN v_drv_w > 0 THEN wdays / v_drv_w ELSE direct / v_drv_o END, 2) AS amt
                FROM _oh_drv) z WHERE amt <> 0), '[]'::jsonb);
    v_lines := v_lines || COALESCE((
      SELECT jsonb_agg(ledger_line(v_rec, -amount, 'Workshop costs spread to projects', project_id))
        FROM _oh_src WHERE pool = 'workshop' AND amount <> 0), '[]'::jsonb);
  END IF;

  -- Office & admin pool.
  IF v_pool_o > 0 AND v_drv_o > 0 THEN
    v_lines := v_lines || COALESCE((
      SELECT jsonb_agg(ledger_line(v_abs, amt, 'Office & admin overhead, by direct cost', project_id))
        FROM (SELECT project_id, round(v_pool_o * direct / v_drv_o, 2) AS amt FROM _oh_drv) z WHERE amt <> 0), '[]'::jsonb);
    v_lines := v_lines || COALESCE((
      SELECT jsonb_agg(ledger_line(v_rec, -amount, 'Office & admin overhead spread to projects', project_id))
        FROM _oh_src WHERE pool = 'office' AND amount <> 0), '[]'::jsonb);
  END IF;

  -- Rounding: whatever the round() calls left over goes to the largest line.
  IF jsonb_array_length(v_lines) > 0 THEN
    DECLARE v_diff numeric; v_i int;
    BEGIN
      SELECT sum((x->>'amount')::numeric) INTO v_diff FROM jsonb_array_elements(v_lines) x;
      IF v_diff IS NOT NULL AND v_diff <> 0 THEN
        SELECT (o - 1)::int INTO v_i FROM jsonb_array_elements(v_lines) WITH ORDINALITY t(x, o)
         WHERE (x->>'account')::uuid = v_abs ORDER BY (x->>'amount')::numeric DESC LIMIT 1;
        IF v_i IS NOT NULL THEN
          v_lines := jsonb_set(v_lines, ARRAY[v_i::text, 'amount'], to_jsonb(((v_lines->v_i->>'amount')::numeric - v_diff)));
        END IF;
      END IF;
    END;
  END IF;

  PERFORM ledger_sync('overhead_allocation', v_key, v_to,
                      'Overhead spread to projects: ' || ec_month_name(p_m) || ' ' || p_y, v_lines);
  RETURN jsonb_build_object('month', ec_month_name(p_m) || ' ' || p_y, 'workshop_pool', round(v_pool_w), 'workshop_basis', v_w_basis,
                            'office_pool', round(v_pool_o), 'projects', (SELECT count(*) FROM _oh_drv));
EXCEPTION WHEN OTHERS THEN
  PERFORM log_posting_failure('overhead_allocation', v_key, SQLERRM);
  RETURN jsonb_build_object('month', p_y || '-' || p_m, 'error', SQLERRM);
END $$;
REVOKE ALL ON FUNCTION allocate_overhead(integer, integer) FROM public;

-- Re-run salaries and overhead for every month of the fiscal year so far.
CREATE OR REPLACE FUNCTION rebuild_cost_allocation()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public' AS $$
DECLARE m record; v_out jsonb := '[]'::jsonb;
BEGIN
  IF auth.uid() IS NOT NULL AND COALESCE(get_user_role()::text, '') NOT IN ('admin', 'finance', 'executive') THEN
    RAISE EXCEPTION 'Only finance or admin re-runs the cost spread';
  END IF;
  FOR m IN
    SELECT DISTINCT t.ec_year, t.ec_month, min(d) AS first_day
      FROM generate_series(CURRENT_DATE - 400, CURRENT_DATE, interval '1 day') g(d)
      CROSS JOIN LATERAL tax_period_for_date(g.d::date) t(ec_year, ec_month)
     WHERE in_current_fy(g.d::date)
     GROUP BY 1, 2 ORDER BY 3
  LOOP
    PERFORM sync_salary_allocation(m.ec_year, m.ec_month);
    v_out := v_out || allocate_overhead(m.ec_year, m.ec_month);
  END LOOP;
  RETURN v_out;
END $$;
REVOKE ALL ON FUNCTION rebuild_cost_allocation() FROM public;
GRANT EXECUTE ON FUNCTION rebuild_cost_allocation() TO authenticated;

-- What each project carries, month by month.
CREATE OR REPLACE VIEW v_project_overhead WITH (security_invoker = true) AS
SELECT je.entry_date, l.project_id, btrim(p.project_name) AS project_name,
       CASE WHEN l.notes ILIKE 'Workshop%' THEN 'workshop' ELSE 'office' END AS pool,
       sum(l.debit - l.credit) AS amount
  FROM journal_lines l
  JOIN journal_entries je ON je.id = l.journal_entry_id AND je.source_table = 'overhead_allocation'
  JOIN chart_of_accounts c ON c.id = l.account_id AND c.system_key = 'overhead_absorbed'
  JOIN projects p ON p.id = l.project_id
 GROUP BY 1, 2, 3, 4;
GRANT SELECT ON v_project_overhead TO authenticated;
