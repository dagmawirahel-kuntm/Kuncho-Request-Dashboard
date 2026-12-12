import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { FileSpreadsheet, Printer } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatDate } from '@/lib/utils'
import { printHtml } from '@/lib/documents/issue'
import { birr, type ProjectOverview } from '@/lib/projectOverview'
import {
  SPEND_KINDS, exportProjectCost, loadProjectCost, projectCostReportHtml, spendKind, spendState, useProjectSpending, type SpendRow,
} from '@/lib/projectCost'
import { ProjectLedgerCard } from '@/components/projects/ProjectLedgerCard'
import { totalsByCategory, useCategorySplit } from '@/lib/expenseSplit'
import { AwaitingDeliveryCard } from '@/components/projects/AwaitingDeliveryCard'

export type SpendFilter = 'all' | 'to_approve' | 'to_pay' | 'paid'
const FILTERS: [SpendFilter, string][] = [['all', 'All'], ['to_approve', 'Waiting approval'], ['to_pay', 'Approved, to pay'], ['paid', 'Paid']]
const matches = (r: SpendRow, f: SpendFilter) =>
  f === 'all' ? true
    : f === 'to_approve' ? r.approval_status === 'pending'
    : f === 'to_pay' ? r.approval_status !== 'pending' && (r.payment_state === 'approved_to_pay' || r.payment_state === 'sent')
    : r.payment_state === 'paid' || r.payment_state === 'advance'
const TONE = { amber: 'text-amber-700 dark:text-amber-400', blue: 'text-blue-700 dark:text-blue-300', green: 'text-emerald-700 dark:text-emerald-400', slate: 'text-slate-600 dark:text-slate-300' }
const SHOWN = 25

/**
 * Every birr out on a project (594): export and print first, the totals by
 * kind, every expense with where it stands, then the same cost as booked in
 * the ledger, and the budget when there is one.
 */
export function ProjectSpendingTab({ o, moneyIn, filter, onFilter, budget }: {
  o: ProjectOverview
  moneyIn: boolean
  filter: SpendFilter
  onFilter: (f: SpendFilter) => void
  /** The budget panel (set, vary, compare), rendered by the page. */
  budget: React.ReactNode
}) {
  const id = o.project_id
  const { toast } = useToast()
  const { data: rows = [], isLoading } = useProjectSpending(id)
  const [all, setAll] = useState(false)
  const [busy, setBusy] = useState<null | 'xlsx' | 'print'>(null)
  const [allCats, setAllCats] = useState(false)
  const { data: split = [] } = useCategorySplit({ projectId: id })
  const byCategory = useMemo(() => totalsByCategory(split), [split])
  const catTotal = byCategory.reduce((t, c) => t + c.amount, 0)
  const mixedCount = new Set(split.filter(r => r.was_mixed && r.source !== 'mixed').map(r => r.expense_id)).size

  // The same query (and cache) as the ledger card below.
  const { data: ledger = [] } = useQuery({
    queryKey: ['project-pl-ledger', id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('project_pl_ledger', { p_project: id })
      if (error) throw error
      return (data ?? []) as { account_code: string; nature: string; amount: number; path: { code: string; name: string }[] | null }[]
    },
  })
  const booked = ledger.filter(r => r.nature === 'Expense').reduce((s, r) => s + Number(r.amount), 0)
  const overhead = ledger.filter(r => r.nature === 'Expense' && (r.path ?? []).some(h => /overhead/i.test(h.name))).reduce((s, r) => s + Number(r.amount), 0)
  const notBooked = o.spent - (booked - overhead)

  const kinds = useMemo(() => SPEND_KINDS.map(k => {
    const list = rows.filter(r => spendKind(r) === k)
    return { k, n: list.length, amount: list.reduce((s, r) => s + r.amount_etb, 0) }
  }).filter(x => x.n > 0), [rows])
  const counts = useMemo(() => Object.fromEntries(FILTERS.map(([f]) => [f, rows.filter(r => matches(r, f)).length])) as Record<SpendFilter, number>, [rows])
  const list = rows.filter(r => matches(r, filter))
  const shown = all ? list : list.slice(0, SHOWN)
  const total = list.reduce((s, r) => s + r.amount_etb, 0)

  async function doExport() {
    setBusy('xlsx')
    try { await exportProjectCost(id, o.project_name) } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(null) }
  }
  async function doPrint() {
    setBusy('print')
    try { printHtml(projectCostReportHtml(o, await loadProjectCost(id), moneyIn), `${o.project_name} cost report`) } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(null) }
  }

  const btn = 'inline-flex min-h-[40px] items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold disabled:opacity-60'
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-white px-4 py-3 shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <div className="min-w-0">
          <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Export cost</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">One Excel workbook: P&amp;L from the ledger · every expense and where it stands · by category · purchases · items · by month</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button onClick={doExport} disabled={!!busy} className={`${btn} bg-brand text-brand-foreground hover:bg-brand/90`}>
            <FileSpreadsheet className="h-4 w-4" /> {busy === 'xlsx' ? 'Preparing…' : 'Export to Excel'}
          </button>
          <button onClick={doPrint} disabled={!!busy} className={`${btn} border text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700`}>
            <Printer className="h-4 w-4" /> {busy === 'print' ? 'Preparing…' : 'Print cost report'}
          </button>
        </div>
      </div>

      {kinds.length > 0 && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {kinds.map(k => (
            <div key={k.k} className="rounded-xl border bg-white px-4 py-3 shadow-sm dark:border-slate-700 dark:bg-slate-800">
              <p className="text-xs text-slate-500 dark:text-slate-400">{k.k}</p>
              <p className="text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">{birr(k.amount)}</p>
              <p className="text-xs text-slate-500 dark:text-slate-400">{k.n} expense{k.n === 1 ? '' : 's'}</p>
            </div>
          ))}
        </div>
      )}

      {byCategory.length > 0 && (
        <section className="rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <header className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">By category</h2>
            {mixedCount > 0 && <span className="text-xs text-slate-500 dark:text-slate-400">{mixedCount} mixed purchase{mixedCount === 1 ? '' : 's'} shared out to their own categories</span>}
          </header>
          <ul className="grid gap-x-6 gap-y-2 md:grid-cols-2">
            {(allCats ? byCategory : byCategory.slice(0, 8)).map(c => {
              const pct = catTotal ? (c.amount / catTotal) * 100 : 0
              const odd = c.name === 'Not sorted yet' || c.name === 'Multiple' || c.name === 'Uncategorized'
              return (
                <li key={c.name} className="text-sm">
                  <div className="flex justify-between gap-3">
                    <span className={odd ? 'font-medium text-amber-700 dark:text-amber-400' : 'text-slate-700 dark:text-slate-200'}>{c.name}</span>
                    <span className="tabular-nums text-slate-800 dark:text-slate-100">{birr(c.amount)} <span className="text-xs text-slate-400">{pct.toFixed(0)}%</span></span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
                    <div className={`h-full rounded-full ${odd ? 'bg-amber-400' : 'bg-brand'}`} style={{ width: `${Math.max(pct, 1)}%` }} />
                  </div>
                </li>
              )
            })}
          </ul>
          {byCategory.length > 8 && (
            <button onClick={() => setAllCats(v => !v)} className="mt-2 text-xs font-medium text-brand hover:underline">{allCats ? 'Fewer' : `All ${byCategory.length} categories`}</button>
          )}
        </section>
      )}

      <section className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
        <header className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3 dark:border-slate-700">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Every birr out</h2>
          <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
            {FILTERS.map(([f, label]) => (
              <button key={f} onClick={() => onFilter(f)} aria-pressed={filter === f}
                className={`rounded-full px-3 py-1 text-xs font-medium ${filter === f ? 'bg-brand text-brand-foreground' : 'border text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700'}`}>
                {label} <span className="opacity-70">{counts[f] ?? 0}</span>
              </button>
            ))}
          </div>
        </header>
        {isLoading ? <p className="px-4 py-4 text-sm text-slate-400">Loading…</p>
          : list.length === 0 ? <p className="px-4 py-4 text-sm text-slate-500">{filter === 'all' ? 'No expenses on this project yet.' : 'None.'}</p>
          : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <tr className="border-b dark:border-slate-700"><th className="px-4 py-2">Date</th><th className="px-2 py-2">What</th><th className="px-2 py-2">Kind</th><th className="px-2 py-2">Where it stands</th><th className="px-4 py-2 text-right">Amount</th></tr>
                </thead>
                <tbody className="divide-y dark:divide-slate-700/60">
                  {shown.map(r => {
                    const st = spendState(r)
                    return (
                      <tr key={r.id} className="hover:bg-slate-50 dark:hover:bg-slate-700/30">
                        <td className="whitespace-nowrap px-4 py-2 text-slate-500">{r.date ? formatDate(r.date).split(' · ')[0] : '—'}</td>
                        <td className="px-2 py-2">
                          <Link to={`/expenses/${r.id}`} className="text-slate-800 hover:text-brand hover:underline dark:text-slate-100">{r.item_service_description?.trim() || r.expense_code || 'Expense'}</Link>
                          {r.vendors_name && <span className="text-xs text-slate-500"> · {r.vendors_name}</span>}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-slate-600 dark:text-slate-300">{spendKind(r)}</td>
                        <td className={`whitespace-nowrap px-2 py-2 text-xs font-semibold ${TONE[st.tone]}`}>{st.label}</td>
                        <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{birr(r.amount_etb)}</td>
                      </tr>
                    )
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 border-slate-800 font-semibold dark:border-slate-300">
                    <td className="px-4 py-2" colSpan={4}>{filter === 'all' ? 'Total spent' : 'Total shown'} · {list.length} expense{list.length === 1 ? '' : 's'}</td>
                    <td className="px-4 py-2 text-right tabular-nums">{birr(total)}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
        {list.length > SHOWN && (
          <button onClick={() => setAll(v => !v)} className="w-full border-t px-4 py-2 text-xs font-medium text-brand hover:bg-slate-50 dark:border-slate-700 dark:hover:bg-slate-700/30">
            {all ? 'Show fewer' : `Show all ${list.length}`}
          </button>
        )}
      </section>

      {(booked > 0 || o.spent > 0) && (
        <p className="rounded-xl border bg-slate-50 px-4 py-3 text-xs text-slate-600 dark:border-slate-700 dark:bg-slate-900/30 dark:text-slate-300">
          <b>Recorded vs booked:</b> {birr(o.spent)} recorded above, {birr(booked)} booked in the ledger below.
          {notBooked > 1 && <> {birr(notBooked)} of the expenses aren't in the books yet (waiting approval, payment or delivery).</>}
          {notBooked < -1 && <> The ledger holds {birr(-notBooked)} more than the expenses (stock issued, payroll or journals booked to the job).</>}
          {overhead > 0 && <> {birr(overhead)} of office overhead is booked to the job.</>}
        </p>
      )}

      <ProjectLedgerCard projectId={id} projectName={o.project_name} />
      {budget}
      <AwaitingDeliveryCard projectId={id} />
    </div>
  )
}
