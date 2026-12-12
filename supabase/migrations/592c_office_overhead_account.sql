-- 592c: office & admin overhead gets its own account (6803) so a project's
-- report keeps the workshop and office shares apart (one entry would
-- otherwise merge a project's two 6801 lines into one).
INSERT INTO chart_of_accounts (account_code, account_name, nature, parent_account_id, is_postable, active, cash_flow_section, system_key, description)
SELECT '6803', 'Office overhead carried by projects', 'Expense', (SELECT id FROM chart_of_accounts WHERE account_code = '6800'), true, true, 'operating', 'office_overhead_absorbed',
       'Office, rent, admin and office salaries charged to each project by its share of direct cost (592).'
 WHERE NOT EXISTS (SELECT 1 FROM chart_of_accounts WHERE system_key = 'office_overhead_absorbed');
UPDATE chart_of_accounts SET account_name = 'Workshop overhead carried by projects',
       description = 'Workshop supplies, upkeep, PPE and workshop salaries charged to each project by worker-days (592).'
 WHERE system_key = 'overhead_absorbed';

DO $$
DECLARE v_src text;
BEGIN
  SELECT pg_get_functiondef('allocate_overhead(integer,integer)'::regprocedure) INTO v_src;
  v_src := replace(v_src, 'jsonb_agg(ledger_line(v_abs, amt, ''Office & admin overhead, by direct cost''',
                          'jsonb_agg(ledger_line(coa_id(''office_overhead_absorbed''), amt, ''Office & admin overhead, by direct cost''');
  v_src := replace(v_src, 'WHERE (x->>''account'')::uuid = v_abs ORDER BY',
                          'WHERE (x->>''account'')::uuid IN (v_abs, coa_id(''office_overhead_absorbed'')) ORDER BY');
  v_src := replace(v_src, 'NOT IN (''overhead_absorbed'', ''overhead_recharged'')',
                          'NOT IN (''overhead_absorbed'', ''overhead_recharged'', ''office_overhead_absorbed'')');
  IF v_src NOT LIKE '%office_overhead_absorbed%' THEN RAISE EXCEPTION 'allocate_overhead patch did not apply'; END IF;
  EXECUTE v_src;
END $$;

CREATE OR REPLACE VIEW v_project_overhead WITH (security_invoker = true) AS
SELECT je.entry_date, l.project_id, btrim(p.project_name) AS project_name,
       CASE c.system_key WHEN 'overhead_absorbed' THEN 'workshop' ELSE 'office' END AS pool,
       sum(l.debit - l.credit) AS amount
  FROM journal_lines l
  JOIN journal_entries je ON je.id = l.journal_entry_id AND je.source_table = 'overhead_allocation'
  JOIN chart_of_accounts c ON c.id = l.account_id AND c.system_key IN ('overhead_absorbed', 'office_overhead_absorbed')
  JOIN projects p ON p.id = l.project_id
 GROUP BY 1, 2, 3, 4;
GRANT SELECT ON v_project_overhead TO authenticated;

SELECT rebuild_cost_allocation();
