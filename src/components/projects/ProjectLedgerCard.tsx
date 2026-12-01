// The project's own P&L from the ledger (526): revenue invoiced to it and
// cost booked to it, under the account headings with subtotals — the same
// table as Reports → P&L, for one project. Clicking an account lists the
// purchases and items booked to it (552). Two charts sit above the table
// (cost by group, invoiced and cost by month), and Export writes the whole
// P&L with its purchases and items to one Excel workbook.
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { BookOpen } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatCurrency, formatCurrencyCompact } from '@/lib/utils'
import { downloadXlsxSheets, fileDate } from '@/lib/xlsxExport'
import { ExportButton } from '@/components/shared/ExportButton'
import { LedgerTree, type LedgerRow } from '@/components/reports/LedgerTree'
import { LedgerAccountDetailModal, type LedgerDocRow } from './LedgerAccountDetailModal'

type PlRow = LedgerRow & { nature: string }
interface MonthRow { month: string; invoiced: number; cost: number }

const GROUPS_SHOWN = 7
const monthLabel = (iso: string) => new Date(iso).toLocaleDateString('en-GB', { month: 'short', year: '2-digit' })
// The group a line belongs to: its nearest heading (Construction materials,
// Labour, Transport…), the level the table opens to.
const groupOf = (r: LedgerRow) => r.path?.[r.path.length - 1]?.name ?? r.account_name
const pathText = (r: LedgerRow) => (r.path ?? []).map(h => h.name).join(' › ')

export function ProjectLedgerCard({ projectId, projectName }: { projectId: string; projectName?: string }) {
  const [openAccount, setOpenAccount] = useState<LedgerRow | null>(null)

  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['project-pl-ledger', projectId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('project_pl_ledger', { p_project: projectId })
      if (error) throw error
      return (data ?? []) as PlRow[]
    },
  })

  const { data: months = [] } = useQuery({
    queryKey: ['project-pl-by-month', projectId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('project_pl_by_month', { p_project: projectId })
      if (error) throw error
      return ((data ?? []) as MonthRow[]).map(m => ({ ...m, invoiced: Number(m.invoiced), cost: Number(m.cost) }))
    },
  })

  const revenue = useMemo(() => rows.filter(r => r.nature === 'Revenue'), [rows])
  const cost = useMemo(() => rows.filter(r => r.nature === 'Expense'), [rows])
  const rev = revenue.reduce((s, r) => s + Number(r.amount), 0)
  const spent = cost.reduce((s, r) => s + Number(r.amount), 0)
  const margin = rev - spent

  const groups = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of cost) m.set(groupOf(r), (m.get(groupOf(r)) ?? 0) + Number(r.amount))
    const sorted = [...m.entries()].map(([label, value]) => ({ label, value })).sort((a, b) => b.value - a.value)
    if (sorted.length <= GROUPS_SHOWN + 1) return sorted
    const rest = sorted.slice(GROUPS_SHOWN).reduce((s, g) => s + g.value, 0)
    return [...sorted.slice(0, GROUPS_SHOWN), { label: `${sorted.length - GROUPS_SHOWN} other groups`, value: rest }]
  }, [cost])
  const maxGroup = Math.max(1, ...groups.map(g => g.value))
  const chartMonths = months.map(m => ({ ...m, label: monthLabel(m.month) }))

  async function exportWorkbook() {
    const { data, error } = await supabase.rpc('project_pl_account_detail', { p_project: projectId })
    if (error) throw error
    const docs = (data ?? []) as LedgerDocRow[]
    const items = docs.flatMap(d => (d.items ?? []).map(it => ({ ...it, doc: d })))
    const sorted = [...revenue, ...cost].sort((a, b) =>
      a.account_code.localeCompare(b.account_code, undefined, { numeric: true }))
    const name = (projectName ?? 'Project').trim().replace(/[\\/:*?"<>|]/g, ' ')

    await downloadXlsxSheets(`${name} P&L ${fileDate()}`, [
      {
        name: 'P&L',
        rows: [
          ...sorted,
          { account_code: '', account_name: 'Invoiced', path: null, amount: rev, nature: 'Total' },
          { account_code: '', account_name: 'Cost booked', path: null, amount: spent, nature: 'Total' },
          { account_code: '', account_name: margin < 0 ? 'Loss' : 'Margin', path: null, amount: margin, nature: 'Total' },
        ] as PlRow[],
        columns: [
          { header: 'Section', value: (r: PlRow) => r.nature === 'Revenue' ? 'Revenue' : r.nature === 'Expense' ? 'Cost' : 'Total', width: 10 },
          { header: 'Group', value: (r: PlRow) => pathText(r), width: 48 },
          { header: 'Account code', value: (r: PlRow) => r.account_code, width: 12 },
          { header: 'Account', value: (r: PlRow) => r.account_name, width: 32 },
          { header: 'Amount (ETB)', value: (r: PlRow) => Number(r.amount), kind: 'money', width: 16 },
          { header: '% of cost', value: (r: PlRow) => r.nature === 'Expense' && spent ? Math.round((Number(r.amount) / spent) * 1000) / 10 : null, kind: 'number', width: 10 },
        ],
      },
      {
        name: 'Purchases',
        rows: docs,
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
          { header: 'Account code', value: (i: (typeof items)[number]) => i.doc.account_code, width: 12 },
          { header: 'Account', value: (i: (typeof items)[number]) => i.doc.account_name, width: 28 },
          { header: 'Date', value: (i: (typeof items)[number]) => i.doc.doc_date, kind: 'date', width: 13 },
          { header: 'Reference', value: (i: (typeof items)[number]) => i.doc.reference, width: 22 },
          { header: 'PO', value: (i: (typeof items)[number]) => i.doc.po_code, width: 14 },
          { header: 'Vendor', value: (i: (typeof items)[number]) => i.doc.party, width: 28 },
          { header: 'Item', value: (i: (typeof items)[number]) => i.name, width: 36 },
          { header: 'Quantity', value: (i: (typeof items)[number]) => i.qty, kind: 'money', width: 11 },
          { header: 'Unit', value: (i: (typeof items)[number]) => i.unit, width: 8 },
          { header: 'Unit cost (ETB)', value: (i: (typeof items)[number]) => i.unit_cost, kind: 'money', width: 15 },
          { header: 'Amount (ETB)', value: (i: (typeof items)[number]) => i.amount, kind: 'money', width: 16 },
        ],
      },
      {
        name: 'By month',
        rows: months,
        columns: [
          { header: 'Month', value: (m: MonthRow) => m.month, kind: 'date', width: 13 },
          { header: 'Invoiced (ETB)', value: (m: MonthRow) => m.invoiced, kind: 'money', width: 16 },
          { header: 'Cost booked (ETB)', value: (m: MonthRow) => m.cost, kind: 'money', width: 18 },
          { header: 'Margin (ETB)', value: (m: MonthRow) => m.invoiced - m.cost, kind: 'money', width: 16 },
        ],
      },
    ])
  }

  if (isLoading || rows.length === 0) return null

  return (
    <div className="rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3 dark:border-slate-700">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-300">
          <BookOpen className="h-4 w-4 text-brand" /> Profit and loss from the ledger
        </h3>
        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Invoiced {formatCurrency(rev)} · cost booked {formatCurrency(spent)} ·{' '}
            <span className={margin < 0 ? 'font-medium text-red-600 dark:text-red-400' : 'font-medium text-emerald-600 dark:text-emerald-400'}>
              {margin < 0 ? 'loss' : 'margin'} {formatCurrency(Math.abs(margin))}{rev > 0 ? ` (${((margin / rev) * 100).toFixed(1)}%)` : ''}
            </span>
          </span>
          <ExportButton onExport={exportWorkbook} label="Excel" title="The P&L, every purchase and item behind it, and the months, in one workbook" />
        </div>
      </div>

      {spent > 0 && (
        <div className="grid gap-4 border-b px-5 py-4 dark:border-slate-700 md:grid-cols-2">
          <div>
            <p className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-300">Where the cost went</p>
            <ul className="space-y-2">
              {groups.map(g => (
                <li key={g.label}>
                  <div className="mb-0.5 flex items-baseline justify-between gap-2 text-xs">
                    <span className="truncate text-slate-600 dark:text-slate-300">{g.label}</span>
                    <span className="shrink-0 tabular-nums text-slate-500 dark:text-slate-400">
                      {formatCurrencyCompact(g.value)} · {((g.value / spent) * 100).toFixed(0)}%
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-700">
                    <div className="h-2 rounded-full bg-brand" style={{ width: `${(g.value / maxGroup) * 100}%` }} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold text-slate-600 dark:text-slate-300">Invoiced and cost booked by month</p>
            {chartMonths.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">No months yet</p>
            ) : (
              <div className="h-52" role="img"
                aria-label={chartMonths.map(m => `${m.label}: invoiced ${formatCurrency(m.invoiced)}, cost ${formatCurrency(m.cost)}`).join('; ')}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={chartMonths} margin={{ top: 4, right: 4, left: 0, bottom: 0 }} barGap={2}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" strokeOpacity={0.25} vertical={false} />
                    <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 11, fill: '#94a3b8' }} axisLine={false} tickLine={false} width={48}
                      tickFormatter={v => formatCurrencyCompact(Number(v)).replace('ETB', '').trim()} />
                    <Tooltip formatter={(v, n) => [formatCurrency(Number(v)), String(n ?? '')]} cursor={{ fill: 'rgba(148,163,184,0.12)' }}
                      contentStyle={{ fontSize: 12, borderRadius: 8, border: '1px solid #e2e8f0' }} />
                    <Legend wrapperStyle={{ fontSize: 11 }} iconType="circle" iconSize={8} />
                    <Bar dataKey="invoiced" name="Invoiced" fill="#059669" radius={[3, 3, 0, 0]} />
                    <Bar dataKey="cost" name="Cost booked" fill="#d97706" radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </div>
      )}

      {revenue.length > 0 && <LedgerTree rows={revenue} openDepth={1} onAccountClick={setOpenAccount} />}
      <div className={revenue.length > 0 ? 'border-t dark:border-slate-700' : ''}>
        <LedgerTree rows={cost} openDepth={2} shareOf={spent} emptyText="No cost booked yet" onAccountClick={setOpenAccount} />
      </div>
      <p className="border-t px-5 py-2 text-[11px] text-slate-400 dark:border-slate-700">
        Click a heading to open it, or an account to see the purchases and items booked to it; % is of the project’s cost. Goods count when received on a GRN; anything paid and not yet delivered is under Awaiting delivery above.
      </p>
      {openAccount?.account_id && (
        <LedgerAccountDetailModal
          projectId={projectId}
          account={{ account_id: openAccount.account_id, account_code: openAccount.account_code, account_name: openAccount.account_name, amount: Number(openAccount.amount) }}
          onClose={() => setOpenAccount(null)}
        />
      )}
    </div>
  )
}
