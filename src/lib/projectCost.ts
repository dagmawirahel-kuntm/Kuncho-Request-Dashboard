import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { downloadXlsxSheets, fileDate } from '@/lib/xlsxExport'
import { documentBaseCss, renderLetterhead, renderHeading, renderFooter, esc, docMoney, docDate } from '@/lib/documentTheme'
import type { LedgerRow } from '@/components/reports/LedgerTree'
import type { LedgerDocRow } from '@/components/projects/LedgerAccountDetailModal'
import { STATUS_META, type ProjectOverview } from '@/lib/projectOverview'
import { totalsByCategory, type SplitRow } from '@/lib/expenseSplit'

// A project's cost, two ways (594): every expense as recorded, with where it
// stands, and the P&L as booked in the ledger (526). The Spending tab shows
// both; Export writes both to one workbook; Print makes a cost report.

export interface SpendRow {
  id: string
  expense_code: string | null
  date: string | null
  item_service_description: string | null
  vendors_name: string | null
  amount_etb: number
  approval_status: string
  payment_state: string | null
  paid_to_date_etb: number | null
  subcontractor_engagement_id: string | null
  categories: { category_name: string } | null
}

export type SpendKind = 'Materials & purchases' | 'Labour' | 'Transport' | 'Subcontractors' | 'Not sorted'
export const SPEND_KINDS: SpendKind[] = ['Materials & purchases', 'Labour', 'Transport', 'Subcontractors', 'Not sorted']

export function spendKind(r: SpendRow): SpendKind {
  if (r.subcontractor_engagement_id) return 'Subcontractors'
  const c = (r.categories?.category_name ?? '').trim().toLowerCase()
  if (!c) return 'Not sorted'
  if (c.startsWith('labo')) return 'Labour'
  if (c.startsWith('transport') || c === 'fuel') return 'Transport'
  if (c.startsWith('sub con')) return 'Subcontractors'
  return 'Materials & purchases'
}

export function spendState(r: SpendRow): { label: string; tone: 'amber' | 'blue' | 'green' | 'slate' } {
  if (r.approval_status === 'pending') return { label: 'Waiting approval', tone: 'amber' }
  switch (r.payment_state) {
    case 'paid': return { label: 'Paid', tone: 'green' }
    case 'advance': return { label: 'Part paid', tone: 'blue' }
    case 'sent': return { label: 'With the cashier', tone: 'blue' }
    case 'approved_to_pay': return { label: 'Approved · to pay', tone: 'blue' }
    default: return { label: 'Approved', tone: 'slate' }
  }
}

async function loadSpending(projectId: string) {
  const { data, error } = await supabase.from('expenses')
    .select('id, expense_code, date, item_service_description, vendors_name, amount_etb, approval_status, payment_state, paid_to_date_etb, subcontractor_engagement_id, categories(category_name)')
    .eq('project_id', projectId).neq('approval_status', 'rejected').or('is_archived.is.null,is_archived.eq.false')
    .order('date', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false })
  if (error) throw error
  return ((data ?? []) as unknown as SpendRow[])
    .filter(r => r.payment_state !== 'void')
    .map(r => ({ ...r, amount_etb: Number(r.amount_etb ?? 0), paid_to_date_etb: r.paid_to_date_etb == null ? null : Number(r.paid_to_date_etb) }))
}

export function useProjectSpending(projectId: string | undefined) {
  return useQuery({
    queryKey: ['project-spending', projectId],
    enabled: !!projectId,
    queryFn: () => loadSpending(projectId!),
  })
}

type PlRow = LedgerRow & { nature: string }
interface MonthRow { month: string; invoiced: number; cost: number }

export async function loadProjectCost(projectId: string) {
  const [pl, months, detail, spending, split] = await Promise.all([
    supabase.rpc('project_pl_ledger', { p_project: projectId }),
    supabase.rpc('project_pl_by_month', { p_project: projectId }),
    supabase.rpc('project_pl_account_detail', { p_project: projectId }),
    loadSpending(projectId),
    supabase.from('v_expense_category_split').select('*').eq('project_id', projectId),
  ])
  if (split.error) throw split.error
  if (pl.error) throw pl.error
  if (months.error) throw months.error
  if (detail.error) throw detail.error
  const rows = ((pl.data ?? []) as PlRow[]).map(r => ({ ...r, amount: Number(r.amount) }))
  return {
    rows,
    months: ((months.data ?? []) as MonthRow[]).map(m => ({ ...m, invoiced: Number(m.invoiced), cost: Number(m.cost) })),
    docs: (detail.data ?? []) as LedgerDocRow[],
    spending,
    // Mixed expenses shared out to their own categories (598).
    byCategory: totalsByCategory(((split.data ?? []) as SplitRow[]).map(r => ({ ...r, amount: Number(r.amount) }))),
  }
}
export type ProjectCost = Awaited<ReturnType<typeof loadProjectCost>>

const pathText = (r: LedgerRow) => (r.path ?? []).map(h => h.name).join(' › ')
const safeName = (s: string) => s.trim().replace(/[\\/:*?"<>|]/g, ' ')

/** One workbook: the P&L, every expense with its state, purchases, items, months. */
export async function exportProjectCost(projectId: string, projectName: string) {
  const c = await loadProjectCost(projectId)
  const revenue = c.rows.filter(r => r.nature === 'Revenue')
  const cost = c.rows.filter(r => r.nature === 'Expense')
  const rev = revenue.reduce((s, r) => s + r.amount, 0)
  const spent = cost.reduce((s, r) => s + r.amount, 0)
  const margin = rev - spent
  const items = c.docs.flatMap(d => (d.items ?? []).map(it => ({ ...it, doc: d })))
  const sorted = [...revenue, ...cost].sort((a, b) => a.account_code.localeCompare(b.account_code, undefined, { numeric: true }))
  type Item = (typeof items)[number]
  await downloadXlsxSheets(`${safeName(projectName || 'Project')} cost ${fileDate()}`, [
    {
      name: 'P&L',
      rows: [
        ...sorted,
        { account_code: '', account_name: 'Invoiced', path: null, amount: rev, nature: 'Total' },
        { account_code: '', account_name: 'Cost booked', path: null, amount: spent, nature: 'Total' },
        { account_code: '', account_name: margin < 0 ? 'Loss' : 'Margin', path: null, amount: margin, nature: 'Total' },
      ],
      columns: [
        { header: 'Section', value: (r: PlRow) => (r.nature === 'Revenue' ? 'Revenue' : r.nature === 'Expense' ? 'Cost' : 'Total'), width: 10 },
        { header: 'Group', value: (r: PlRow) => pathText(r), width: 48 },
        { header: 'Account code', value: (r: PlRow) => r.account_code, width: 12 },
        { header: 'Account', value: (r: PlRow) => r.account_name, width: 32 },
        { header: 'Amount (ETB)', value: (r: PlRow) => Number(r.amount), kind: 'money', width: 16 },
        { header: '% of cost', value: (r: PlRow) => (r.nature === 'Expense' && spent ? Math.round((Number(r.amount) / spent) * 1000) / 10 : null), kind: 'number', width: 10 },
      ],
    },
    {
      name: 'Spending',
      rows: c.spending,
      columns: [
        { header: 'Date', value: (r: SpendRow) => r.date, kind: 'date', width: 13 },
        { header: 'Code', value: (r: SpendRow) => r.expense_code, width: 14 },
        { header: 'What', value: (r: SpendRow) => r.item_service_description, width: 44 },
        { header: 'Vendor', value: (r: SpendRow) => r.vendors_name, width: 26 },
        { header: 'Kind', value: (r: SpendRow) => spendKind(r), width: 20 },
        { header: 'Category', value: (r: SpendRow) => r.categories?.category_name ?? null, width: 20 },
        { header: 'Where it stands', value: (r: SpendRow) => spendState(r).label, width: 18 },
        { header: 'Amount (ETB)', value: (r: SpendRow) => r.amount_etb, kind: 'money', width: 16 },
        { header: 'Paid so far (ETB)', value: (r: SpendRow) => (r.payment_state === 'paid' ? r.amount_etb : r.paid_to_date_etb ?? 0), kind: 'money', width: 16 },
      ],
    },
    {
      name: 'By category',
      rows: c.byCategory,
      columns: [
        { header: 'Category', value: (r: { name: string; amount: number }) => r.name, width: 32 },
        { header: 'Amount (ETB)', value: (r: { name: string; amount: number }) => r.amount, kind: 'money', width: 16 },
        { header: '% of spent', value: (r: { name: string; amount: number }) => (c.spending.length ? Math.round((r.amount / c.spending.reduce((t, x) => t + x.amount_etb, 0)) * 1000) / 10 : null), kind: 'number', width: 11 },
      ],
    },
    {
      name: 'Purchases',
      rows: c.docs,
      columns: [
        { header: 'Account code', value: (d: LedgerDocRow) => d.account_code, width: 12 },
        { header: 'Account', value: (d: LedgerDocRow) => d.account_name, width: 28 },
        { header: 'Date', value: (d: LedgerDocRow) => d.doc_date, kind: 'date', width: 13 },
        { header: 'Kind', value: (d: LedgerDocRow) => d.kind, width: 18 },
        { header: 'Reference', value: (d: LedgerDocRow) => d.reference, width: 22 },
        { header: 'PO', value: (d: LedgerDocRow) => d.po_code, width: 14 },
        { header: 'Vendor or client', value: (d: LedgerDocRow) => d.party, width: 28 },
        { header: 'Description', value: (d: LedgerDocRow) => d.description, width: 48 },
        { header: 'Amount (ETB)', value: (d: LedgerDocRow) => Number(d.amount), kind: 'money', width: 16 },
      ],
    },
    {
      name: 'Items',
      rows: items,
      columns: [
        { header: 'Account code', value: (i: Item) => i.doc.account_code, width: 12 },
        { header: 'Account', value: (i: Item) => i.doc.account_name, width: 28 },
        { header: 'Date', value: (i: Item) => i.doc.doc_date, kind: 'date', width: 13 },
        { header: 'Reference', value: (i: Item) => i.doc.reference, width: 22 },
        { header: 'PO', value: (i: Item) => i.doc.po_code, width: 14 },
        { header: 'Vendor', value: (i: Item) => i.doc.party, width: 28 },
        { header: 'Item', value: (i: Item) => i.name, width: 36 },
        { header: 'Quantity', value: (i: Item) => i.qty, kind: 'money', width: 11 },
        { header: 'Unit', value: (i: Item) => i.unit, width: 8 },
        { header: 'Unit cost (ETB)', value: (i: Item) => i.unit_cost, kind: 'money', width: 15 },
        { header: 'Amount (ETB)', value: (i: Item) => i.amount, kind: 'money', width: 16 },
      ],
    },
    {
      name: 'By month',
      rows: c.months,
      columns: [
        { header: 'Month', value: (m: MonthRow) => m.month, kind: 'date', width: 13 },
        { header: 'Invoiced (ETB)', value: (m: MonthRow) => m.invoiced, kind: 'money', width: 16 },
        { header: 'Cost booked (ETB)', value: (m: MonthRow) => m.cost, kind: 'money', width: 18 },
        { header: 'Margin (ETB)', value: (m: MonthRow) => m.invoiced - m.cost, kind: 'money', width: 16 },
      ],
    },
  ])
}

/** Every project on the list, one row each, as on the screen. */
export async function exportProjectsCost(rows: ProjectOverview[], moneyIn: boolean) {
  await downloadXlsxSheets(`Projects cost ${fileDate()}`, [{
    name: 'Projects',
    rows,
    columns: [
      { header: 'Project', value: (p: ProjectOverview) => p.project_name, width: 36 },
      { header: 'Client', value: (p: ProjectOverview) => p.client_name, width: 28 },
      { header: 'Project manager', value: (p: ProjectOverview) => p.pm_name, width: 22 },
      { header: 'Department', value: (p: ProjectOverview) => p.department?.trim() ?? null, width: 14 },
      { header: 'Status', value: (p: ProjectOverview) => STATUS_META[p.status].label, width: 13 },
      { header: 'Value (ETB)', value: (p: ProjectOverview) => p.value, kind: 'money', width: 16 },
      { header: 'Value from', value: (p: ProjectOverview) => p.value_source, width: 11 },
      { header: 'Budget (ETB)', value: (p: ProjectOverview) => p.budget_total, kind: 'money', width: 16 },
      { header: 'Spent (ETB)', value: (p: ProjectOverview) => p.spent, kind: 'money', width: 16 },
      { header: 'Paid out (ETB)', value: (p: ProjectOverview) => p.paid, kind: 'money', width: 16 },
      { header: 'Approved, not paid (ETB)', value: (p: ProjectOverview) => p.to_pay_amount, kind: 'money', width: 18 },
      { header: 'Waiting approval (ETB)', value: (p: ProjectOverview) => p.to_approve_amount, kind: 'money', width: 18 },
      ...(moneyIn ? [
        { header: 'Billed (ETB)', value: (p: ProjectOverview) => p.billed, kind: 'money' as const, width: 16 },
        { header: 'Received (ETB)', value: (p: ProjectOverview) => p.received, kind: 'money' as const, width: 16 },
      ] : []),
      { header: 'Handover', value: (p: ProjectOverview) => p.handover_date, kind: 'date', width: 13 },
      { header: 'Last activity', value: (p: ProjectOverview) => p.last_activity_at, kind: 'date', width: 13 },
    ],
  }])
}

/** A printable cost report: the money, the P&L as booked and every expense. */
export function projectCostReportHtml(p: ProjectOverview, c: ProjectCost, moneyIn: boolean): string {
  const today = new Date().toISOString().slice(0, 10)
  const cost = c.rows.filter(r => r.nature === 'Expense')
  const rev = c.rows.filter(r => r.nature === 'Revenue').reduce((s, r) => s + r.amount, 0)
  const booked = cost.reduce((s, r) => s + r.amount, 0)
  const m = (n: number | null | undefined) => docMoney(n ?? 0, '')
  const kinds = SPEND_KINDS.map(k => ({ k, v: c.spending.filter(r => spendKind(r) === k).reduce((s, r) => s + r.amount_etb, 0) })).filter(x => x.v)
  const box = (label: string, value: string, sub = '') =>
    `<td style="padding:8px 10px;border:1px solid #e5dfcf;vertical-align:top"><div style="font-size:8pt;color:#6b6656">${esc(label)}</div><div style="font-size:12pt;font-weight:700">${value}</div>${sub ? `<div style="font-size:8pt;color:#6b6656">${esc(sub)}</div>` : ''}</td>`
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"><title>${esc(p.project_name)} - cost report</title>
<style>${documentBaseCss}@page{margin:12mm 12mm 15mm}body{font-size:9.5pt;line-height:1.45}
table.t{width:100%;border-collapse:collapse;font-size:8.8pt}table.t th{text-align:left;font-size:7.6pt;text-transform:uppercase;letter-spacing:.05em;color:#5b5545;border-bottom:1.5px solid #17150F;padding:5px 6px}
table.t td{border-bottom:1px solid #ebe5d4;padding:5px 6px;vertical-align:top}table.t .r{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}table.t tfoot td{font-weight:700;border-top:1.5px solid #17150F}</style></head><body>
${renderLetterhead({ docTitle: 'PROJECT COST REPORT', docTitleAm: 'የፕሮጀክት ወጪ ሪፖርት', meta: [['Date', esc(docDate(today))], ['Status', esc(STATUS_META[p.status].label)]], gradient: 'laborPayment', date: today })}
<h2 style="font-size:14pt;margin:6px 0 2px">${esc(p.project_name)}</h2>
<p style="margin:0 0 10px;color:#5b5545">${esc([p.client_name, p.pm_name ? `PM ${p.pm_name}` : null, p.location_name].filter(Boolean).join(' · '))}</p>
<table style="width:100%;border-collapse:collapse;margin-bottom:12px"><tr>
${box('Value', p.value != null ? m(p.value) : '—', p.value_source ? `from the ${p.value_source}` : 'none on record')}
${box('Spent', m(p.spent), `${c.spending.length} expenses`)}
${box('Paid out', m(p.paid), p.to_pay_amount ? `${m(p.to_pay_amount)} approved, not paid` : '')}
${moneyIn ? box('Billed', m(p.billed)) + box('Received', m(p.received)) : ''}
${box('Cost booked', m(booked), 'in the ledger')}
</tr></table>
${kinds.length ? `${renderHeading('Spending by kind')}<table class="t"><tbody>${kinds.map(x => `<tr><td>${esc(x.k)}</td><td class="r">${m(x.v)}</td></tr>`).join('')}</tbody></table>` : ''}
${c.byCategory.length ? `${renderHeading('Spending by category')}<table class="t"><tbody>${c.byCategory.map(x => `<tr><td>${esc(x.name)}</td><td class="r">${m(x.amount)}</td></tr>`).join('')}</tbody></table>
<p style="font-size:8pt;color:#6b6656">Mixed purchases are shared out to their own categories by their lines.</p>` : ''}
${renderHeading('In the books (ledger)')}
<table class="t"><thead><tr><th>Account</th><th>Group</th><th class="r">Amount (ETB)</th></tr></thead><tbody>
${moneyIn ? `<tr><td><b>Invoiced</b></td><td>Revenue</td><td class="r">${m(rev)}</td></tr>` : ''}
${cost.map(r => `<tr><td>${esc(r.account_code)} · ${esc(r.account_name)}</td><td>${esc(pathText(r))}</td><td class="r">${m(r.amount)}</td></tr>`).join('')}
</tbody><tfoot><tr><td>Cost booked</td><td></td><td class="r">${m(booked)}</td></tr>
${moneyIn ? `<tr><td>${rev - booked < 0 ? 'Loss so far' : 'Margin so far'}</td><td></td><td class="r">${m(rev - booked)}</td></tr>` : ''}</tfoot></table>
${renderHeading('Every expense')}
<table class="t"><thead><tr><th>Date</th><th>What</th><th>Kind</th><th>Where it stands</th><th class="r">Amount (ETB)</th></tr></thead><tbody>
${c.spending.map(r => `<tr><td style="white-space:nowrap">${esc(r.date ? docDate(r.date).split(' · ')[0] : '')}</td><td>${esc(r.item_service_description ?? r.expense_code ?? '')}${r.vendors_name ? ` <span style="color:#6b6656">· ${esc(r.vendors_name)}</span>` : ''}</td><td>${esc(spendKind(r))}</td><td>${esc(spendState(r).label)}</td><td class="r">${m(r.amount_etb)}</td></tr>`).join('')}
</tbody><tfoot><tr><td></td><td>Total</td><td></td><td></td><td class="r">${m(p.spent)}</td></tr></tfoot></table>
${renderFooter(p.project_name, undefined, today)}
</body></html>`
}
