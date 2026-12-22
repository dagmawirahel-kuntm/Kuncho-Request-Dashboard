import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useSearchParams, Link } from 'react-router-dom'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useScrollMemory } from '@/hooks/useScrollMemory'
import type { ColumnDef } from '@tanstack/react-table'
import { supabase } from '@/lib/supabase'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { DataTable, type QuickFilter } from '@/components/shared/DataTable'
import { StatusBadge } from '@/components/shared/StatusBadge'
import { formatCurrency, formatCurrencyCompact, formatDate, formatDateGC } from '@/lib/utils'
import { Segmented } from '@/components/shared/Segmented'
import { taxPeriod, useTaxPeriods, type TaxPeriod } from '@/hooks/useTaxPeriod'
import type { Expense, ExpenseType, ExpensePaymentState } from '@/types/database'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { useFiscalYear } from '@/contexts/FiscalYearContext'
import { LOCK_HOW, useExpenseBankLockIndex } from '@/lib/expenseBankLocks'
import { Pencil, Trash2, ChevronRight, CalendarDays, List, Lock } from 'lucide-react'

// Every expense of the year in one table: searched, filtered, grouped, and
// month by month. Opened from Payment Requests (Everyone's, as a table).

const TYPE_CLS: Record<ExpenseType, string> = {
  general:        'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
  purchase_order: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  vrf:            'bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300',
  cpo_bond:       'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
  fuel:           'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  subcontract:    'bg-cyan-100 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300',
  maintenance:    'bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300',
  property_rent:  'bg-lime-100 text-lime-700 dark:bg-lime-900/30 dark:text-lime-300',
  labor_payment:  'bg-teal-100 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300',
  transportation: 'bg-sky-100 text-sky-700 dark:bg-sky-900/30 dark:text-sky-300',
}
const TYPE_LABEL: Record<ExpenseType, string> = {
  general: 'General', purchase_order: 'Purchase Order', vrf: 'VRF', cpo_bond: 'CPO Bond', fuel: 'Fuel',
  subcontract: 'Subcontract', maintenance: 'Maintenance', property_rent: 'Property Rent', labor_payment: 'Labor Payment',
  transportation: 'Transportation',
}

// The states money actually moves through. 'void' is deliberately absent from
// the filter list — nothing is in it, and offering a filter that always
// returns nothing is worse than not offering it.
const PAYMENT_STATE_LABEL: Record<Exclude<ExpensePaymentState, 'void'>, string> = {
  unpaid:          'Unpaid',
  approved_to_pay: 'Approved to pay',
  sent:            'Sent',
  advance:         'Advance',
  paid:            'Paid',
}
const PAYMENT_STATE_CLS: Record<Exclude<ExpensePaymentState, 'void'>, string> = {
  unpaid:          'bg-slate-100 text-slate-600 dark:bg-slate-700 dark:text-slate-300',
  approved_to_pay: 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300',
  sent:            'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300',
  advance:         'bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300',
  paid:            'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-300',
}

// The expense columns this page reads — not all 106. `select *` with every
// embed sent ~2.6 MB per load, and the page loads expenses twice; these
// columns are ~0.6 MB. A field the page starts to read must be added here.
const EXPENSE_COLS = 'id, expense_code, item_service_description, amount_etb, payment_status, date, expense_type, '
  + 'project_name, vendors_name, purchaser_user_id, created_at, account_id, vendor_receipt_facilitation_id, transfer_id, '
  + 'approval_status, fiscal_period_id, payment_state, vrf_id, is_archived, spot_paid_account_id'

interface Named { vendors?: { vendor_name: string | null } | null; projects?: { project_name: string | null } | null }
const vendorOf = (e: Expense) => (e as Expense & Named).vendors?.vendor_name ?? e.vendors_name ?? '—'
const projectOf = (e: Expense) => (e as Expense & Named).projects?.project_name ?? '—'

// The cuts the Records tab can be analysed by. One selector drives both the
// summary panel and the table's own grouping, so the totals above and the
// rows below are always the same cut of the same data.
const RECORD_DIMENSIONS = {
  date:    { label: 'Date',    groupBy: { columnId: 'date' },                          key: (e: Expense) => (e.date ? String(e.date).slice(0, 10) : '—') },
  project: { label: 'Project', groupBy: { columnId: 'project', kind: 'text' as const }, key: projectOf },
  vendor:  { label: 'Vendor',  groupBy: { columnId: 'vendor', kind: 'text' as const },  key: vendorOf },
  type:    { label: 'Type',    groupBy: { columnId: 'expense_type', kind: 'text' as const }, key: (e: Expense) => TYPE_LABEL[(e.expense_type ?? 'general') as ExpenseType] ?? 'General' },
} as const
type RecordDim = keyof typeof RECORD_DIMENSIONS

/** Totals for the selected cut, so the tab answers "how much, by what" without
 *  anyone exporting to a spreadsheet to find out.
 *
 *  `rows` are the ones the table is actually showing, filters and search
 *  applied — a panel that ignored them would quietly contradict the list
 *  directly beneath it. `totalCount` is the unfiltered size, only so the
 *  header can say when the view is narrowed. */
function RecordsSummary({ rows, totalCount, dim, onDim }: {
  rows: Expense[]
  totalCount: number
  dim: RecordDim
  onDim: (d: RecordDim) => void
}) {
  const isFiltered = rows.length !== totalCount
  // Rows with no date carry no fiscal period, so they sit outside the year
  // this list is scoped to. They are shown rather than hidden, and counted
  // here so the scope line stays true instead of claiming they are the year.
  const unassigned = rows.filter(r => !r.fiscal_period_id).length
  const buckets = useMemo(() => {
    const key = RECORD_DIMENSIONS[dim].key
    const map = new Map<string, { count: number; total: number }>()
    for (const r of rows) {
      const k = key(r) || '—'
      const b = map.get(k) ?? { count: 0, total: 0 }
      b.count++; b.total += Number(r.amount_etb ?? 0)
      map.set(k, b)
    }
    return Array.from(map, ([label, v]) => ({ label, ...v })).sort((a, b) => b.total - a.total)
  }, [rows, dim])

  const grand = useMemo(() => buckets.reduce((s, b) => s + b.total, 0), [buckets])
  const top = buckets.slice(0, 8)
  const rest = buckets.slice(8)
  const restTotal = rest.reduce((s, b) => s + b.total, 0)

  return (
    <div className="rounded-xl border bg-white dark:bg-slate-800 dark:border-slate-700 overflow-hidden">
      <div className="flex items-center justify-between gap-3 flex-wrap px-4 py-3 border-b dark:border-slate-700">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-slate-500 dark:text-slate-400">Totals by</span>
          <div className="flex items-center gap-1">
            {(Object.keys(RECORD_DIMENSIONS) as RecordDim[]).map(d => (
              <button key={d} onClick={() => onDim(d)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  d === dim
                    ? 'bg-brand text-white'
                    : 'text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700'
                }`}>
                {RECORD_DIMENSIONS[d].label}
              </button>
            ))}
          </div>
        </div>
        <div className="text-right">
          <p className="text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(grand)}</p>
          <p className="text-[11px] text-slate-400">
            {rows.length} record{rows.length === 1 ? '' : 's'}
            {isFiltered ? ` · filtered from ${totalCount}` : ' · this fiscal year'}
            {unassigned > 0 ? ` · incl. ${unassigned} undated` : ''}
          </p>
        </div>
      </div>

      {buckets.length === 0 ? (
        <p className="px-4 py-6 text-center text-sm text-slate-400">Nothing to total.</p>
      ) : (
        <div className="divide-y dark:divide-slate-700">
          {top.map(b => (
            <div key={b.label} className="flex items-center gap-3 px-4 py-2">
              <span className={`min-w-0 flex-1 truncate text-sm ${b.label === '—' ? 'italic text-slate-400' : 'text-slate-700 dark:text-slate-200'}`}>
                {/* An unassigned bucket is a finding, not a rendering gap —
                    72% of spend by value currently carries no project — so it
                    says what it is rather than showing a bare dash. */}
                {b.label === '—'
                  ? `No ${RECORD_DIMENSIONS[dim].label.toLowerCase()}`
                  : dim === 'date' ? formatDate(b.label) : b.label}
              </span>
              {/* Share of the total, so a long list still reads at a glance. */}
              <span className="hidden sm:block h-1.5 w-24 shrink-0 rounded-full bg-slate-100 dark:bg-slate-700 overflow-hidden">
                <span className="block h-full rounded-full bg-brand" style={{ width: `${grand > 0 ? Math.max(2, (b.total / grand) * 100) : 0}%` }} />
              </span>
              <span className="w-14 shrink-0 text-right text-[11px] tabular-nums text-slate-400">{b.count}</span>
              <span className="w-32 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">
                {formatCurrency(b.total)}
              </span>
            </div>
          ))}
          {rest.length > 0 && (
            <div className="flex items-center gap-3 px-4 py-2 bg-slate-50 dark:bg-slate-900/30">
              <span className="min-w-0 flex-1 truncate text-sm text-slate-500 dark:text-slate-400">
                {rest.length} more {RECORD_DIMENSIONS[dim].label.toLowerCase()}{rest.length === 1 ? '' : 's'}
              </span>
              <span className="w-32 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-500 dark:text-slate-400">
                {formatCurrency(restTotal)}
              </span>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ── Month by month (Records tab) ─────────────────────────────────────────────

// Where each record's money stands, as segments of its month's bar.
const MONTH_SEGMENTS: { key: string; label: string; states: ExpensePaymentState[]; cls: string }[] = [
  { key: 'paid',  label: 'Paid',               states: ['paid'],                       cls: 'bg-emerald-500' },
  { key: 'sent',  label: 'Sent or advance',    states: ['sent', 'advance'],            cls: 'bg-amber-400' },
  { key: 'open',  label: 'Not paid yet',       states: ['unpaid', 'approved_to_pay'],  cls: 'bg-slate-300 dark:bg-slate-500' },
]

interface MonthRow {
  key: string
  period: TaxPeriod | null
  from: string | null
  to: string | null
  count: number
  total: number
  seg: Record<string, number>
  types: { label: string; total: number }[]
  state: 'past' | 'current' | 'upcoming'
}

/**
 * The fiscal year month by month, in the Ethiopian months finance closes and
 * files in (Pagume goes with Nehase or Meskerem as the year decides, as on
 * Tax Filings and Month-end). Each month: how many records, how much, how
 * much of it is paid, sent or still to pay, its biggest kinds of spend and
 * how it moved from the month before. Built from the rows the table below
 * shows, so its search and filters apply here too. A month opens its
 * records in the table.
 */
function MonthlyOverview({ rows, totalCount, months, fyLabel, onPick }: {
  rows: MonthRow[]
  totalCount: number
  months: number
  fyLabel: string | null
  onPick: (key: string) => void
}) {
  const shown = rows.reduce((s, r) => s + r.count, 0)
  const grand = rows.reduce((s, r) => s + r.total, 0)
  const open = rows.reduce((s, r) => s + (r.seg.open ?? 0), 0)
  const max = Math.max(1, ...rows.map(r => r.total))
  const active = rows.filter(r => r.count > 0 && r.period)
  const avg = active.length ? active.reduce((s, r) => s + r.total, 0) / active.length : 0
  const biggest = active.length ? active.reduce((a, b) => (b.total > a.total ? b : a)) : null
  // Months still to come with nothing in them fold into one line.
  const ahead = rows.filter(r => r.state === 'upcoming' && r.count === 0)
  const visible = rows.filter(r => !ahead.includes(r))

  return (
    <div className="overflow-hidden rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b px-4 py-3 dark:border-slate-700">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">
            <CalendarDays className="h-4 w-4 text-brand" /> Month by month{fyLabel ? ` · ${fyLabel}` : ''}
          </h2>
          <p className="mt-0.5 text-[11px] text-slate-400">
            Ethiopian months, as finance closes and files them · {shown} record{shown === 1 ? '' : 's'}
            {shown !== totalCount ? ` · filtered from ${totalCount}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap gap-x-5 gap-y-1 text-right">
          <div><p className="text-[10px] uppercase tracking-wide text-slate-400">Total</p><p className="text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(grand)}</p></div>
          <div><p className="text-[10px] uppercase tracking-wide text-slate-400">Average month</p><p className="text-sm font-semibold tabular-nums text-slate-700 dark:text-slate-200">{formatCurrency(avg)}</p></div>
          {biggest?.period && <div><p className="text-[10px] uppercase tracking-wide text-slate-400">Biggest</p><p className="text-sm font-semibold text-slate-700 dark:text-slate-200">{biggest.period.label}</p></div>}
          <div><p className="text-[10px] uppercase tracking-wide text-slate-400">Not paid yet</p><p className={`text-sm font-semibold tabular-nums ${open ? 'text-amber-600 dark:text-amber-400' : 'text-slate-700 dark:text-slate-200'}`}>{formatCurrency(open)}</p></div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3 border-b px-4 py-1.5 text-[11px] text-slate-500 dark:border-slate-700 dark:text-slate-400">
        {MONTH_SEGMENTS.map(s => <span key={s.key} className="inline-flex items-center gap-1"><span className={`h-2 w-2 rounded-sm ${s.cls}`} />{s.label}</span>)}
        <span className="ml-auto hidden sm:inline">Click a month to see its records</span>
      </div>

      {months === 0 ? <p className="px-4 py-6 text-center text-sm text-slate-400">Nothing to show.</p> : (
        <div className="divide-y dark:divide-slate-700/60">
          {visible.map((r, i) => {
            const prev = i > 0 ? visible[i - 1] : null
            // A month still running is not compared with a whole one.
            const change = prev && prev.period && r.period && prev.total > 0 && r.state === 'past' ? (r.total - prev.total) / prev.total : null
            const empty = r.count === 0
            return (
              <button key={r.key} type="button" disabled={empty} onClick={() => onPick(r.key)}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-left transition-colors enabled:hover:bg-slate-50 dark:enabled:hover:bg-slate-700/30 ${r.state === 'upcoming' ? 'opacity-50' : ''}`}>
                <span className="w-32 shrink-0 sm:w-44">
                  <span className="flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-100">
                    {r.period?.label ?? 'No date'}
                    {r.state === 'current' && <span className="rounded bg-brand/10 px-1 text-[10px] font-semibold text-brand">in progress</span>}
                  </span>
                  {r.from && r.to && <span className="block text-[11px] text-slate-400">{formatDateGC(r.from).replace(/ \d{4}$/, '')} – {formatDateGC(r.to)}</span>}
                </span>
                <span className="hidden min-w-0 flex-1 sm:block">
                  <span className="flex h-3 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700" style={{ width: `${Math.max(empty ? 0 : 3, (r.total / max) * 100)}%` }}
                    title={MONTH_SEGMENTS.map(s => `${s.label}: ${formatCurrency(r.seg[s.key] ?? 0)}`).join('\n')}>
                    {MONTH_SEGMENTS.map(s => (r.seg[s.key] ?? 0) > 0 && (
                      <span key={s.key} className={s.cls} style={{ width: `${((r.seg[s.key] ?? 0) / (r.total || 1)) * 100}%` }} />
                    ))}
                  </span>
                  {r.types.length > 0 && (
                    <span className="mt-0.5 block truncate text-[11px] text-slate-400">
                      {r.types.slice(0, 3).map(t => `${t.label} ${Math.round((t.total / (r.total || 1)) * 100)}%`).join(' · ')}
                    </span>
                  )}
                </span>
                <span className="hidden w-16 shrink-0 text-right text-[11px] tabular-nums text-slate-400 sm:block">{empty ? '—' : `${r.count} rec.`}</span>
                <span className="min-w-0 flex-1 text-right sm:w-36 sm:flex-none">
                  <span className="block text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{empty ? '—' : formatCurrency(r.total)}</span>
                  {(r.seg.open ?? 0) > 0 && <span className="block text-[11px] tabular-nums text-amber-600 dark:text-amber-400">{formatCurrencyCompact(r.seg.open)} not paid</span>}
                  {!empty && <span className="block text-[11px] text-slate-400 sm:hidden">{r.count} record{r.count === 1 ? '' : 's'}</span>}
                </span>
                <span className={`hidden w-14 shrink-0 text-right text-[11px] font-medium tabular-nums md:block ${change == null ? 'text-slate-300 dark:text-slate-600' : change > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}
                  title="Compared with the month before">
                  {change == null ? '' : `${change > 0 ? '▲' : '▼'} ${Math.abs(Math.round(change * 100))}%`}
                </span>
                <ChevronRight className={`h-4 w-4 shrink-0 ${empty ? 'text-transparent' : 'text-slate-300 dark:text-slate-600'}`} />
              </button>
            )
          })}
          {ahead.length > 0 && (
            <p className="px-4 py-2.5 text-xs text-slate-400">
              {ahead.length === 1 ? ahead[0].period?.label : `${ahead[0].period?.label} – ${ahead[ahead.length - 1].period?.label}`}: still to come, nothing recorded yet
            </p>
          )}
        </div>
      )}
    </div>
  )
}

// ── Table quickFilters (Records tab) ─────────────────────────────────────────

const tableQuickFilters: QuickFilter[] = [
  {
    columnId: 'expense_type',
    // Every type, not the five this listed: labor_payment alone is 57 rows
    // that could not be filtered to at all, and fuel, subcontract,
    // maintenance and property_rent were equally unreachable.
    label: 'Type',
    options: (Object.keys(TYPE_LABEL) as ExpenseType[]).map(t => ({ label: TYPE_LABEL[t], value: t })),
  },
  {
    // payment_status is a boolean that is only true for 'paid', so filtering
    // on it put 158 rows and 19.2M ETB into one "Pending" bucket — money
    // already sent looked identical to money nothing had happened to.
    columnId: 'payment_state',
    label: 'Payment',
    options: (Object.keys(PAYMENT_STATE_LABEL) as (keyof typeof PAYMENT_STATE_LABEL)[])
      .map(s => ({ label: PAYMENT_STATE_LABEL[s], value: s })),
  },
  {
    columnId: 'approval_status',
    label: 'Approval',
    options: [
      { label: 'Pending', value: 'pending' },
      { label: 'Manager Approved', value: 'manager_approved' },
      { label: 'Finance Approved', value: 'finance_approved' },
      { label: 'Rejected', value: 'rejected' },
    ],
  },
]

export function ExpenseRecords() {
  const [searchParams] = useSearchParams()
  const { toast } = useToast()
  const qc = useQueryClient()
  const { role } = useAuth()
  const [recordDim, setRecordDim] = useState<RecordDim>('date')
  // The Records tab as one list, or month by month. Remembered per browser.
  const [recordsView, setRecordsView] = useState<'list' | 'month'>(() => {
    try { return localStorage.getItem('expenses-records-view') === 'month' ? 'month' : 'list' } catch { return 'list' }
  })
  useEffect(() => { try { localStorage.setItem('expenses-records-view', recordsView) } catch { /* private mode */ } }, [recordsView])
  const { periodOf, rangeOf } = useTaxPeriods()
  // What the Records table is actually showing after its own search and
  // filters. Null until the table first reports, so the panel falls back to
  // the full set rather than flashing an empty total on mount.
  const [filteredRecords, setFilteredRecords] = useState<Expense[] | null>(null)
  // Pinned once per mount: ages are quoted in whole days, and reading the
  // clock during render would make them shift on unrelated re-renders.
  const [now] = useState(() => Date.now())

  const { fiscalPeriodId, periods: fiscalPeriods } = useFiscalYear()
  const { data: allExpenses = [], isLoading: allLoading } = useQuery({
    queryKey: ['expenses-all', fiscalPeriodId],
    queryFn: async () => {
      const page = (from: number, to: number) => {
        let q = supabase
          .from('expenses')
          // Only the vendor and project names are shown. Re-adding another
          // embed: expenses has two keys to accounts and to
          // vendor_receipt_facilitation, so name the key (accounts:account_id)
          // or PostgREST rejects the request as ambiguous (PGRST201).
          .select(`${EXPENSE_COLS}, vendors(vendor_name), projects(project_name)`)
          .eq('is_archived', false)
        // An expense with no date has no fiscal period (trg_set_fiscal_period),
        // and filtering on the period alone once hid a finance-approved, unpaid
        // fuel expense here. Those rows are included with the selected year and
        // flagged in the summary.
        if (fiscalPeriodId) q = q.or(`fiscal_period_id.eq.${fiscalPeriodId},fiscal_period_id.is.null`)
        return q.order('created_at', { ascending: false }).order('id').range(from, to)
      }
      // Past 1,000 rows the API cuts the list short without saying so.
      return await fetchAllRows(page as never) as Expense[] // only EXPENSE_COLS are present
    },
  })
  // Which expenses the bank statement locks, and by which line (501).
  const { data: bankLocks } = useExpenseBankLockIndex((role === 'admin' || role === 'finance' || role === 'executive'))

  // The records table's columns are memoised once, so the role is read
  // through a ref rather than captured from the first render.
  const roleRef = useRef(role)
  useEffect(() => { roleRef.current = role }, [role])

  async function handleDelete(id: string) {
    // Admins delete through delete_expense (migration 403): it takes any
    // payment back out of the books, voids payment requests and keeps a
    // copy with the reason. Everyone else can only remove their own draft.
    if (roleRef.current === 'admin') {
      const reason = window.prompt('Delete this expense? Say why — the reason is kept with the record.')
      if (!reason?.trim()) return
      const { data, error } = await supabase.rpc('delete_expense', { p_expense_id: id, p_reason: reason.trim() })
      if (error) { toast(error.message, 'error'); return }
      qc.invalidateQueries({ queryKey: ['expenses'] })
      qc.invalidateQueries({ queryKey: ['expenses-all'] })
      toast((data as { deleted: boolean }).deleted ? 'Expense deleted' : 'Expense voided and archived — other records still refer to it', 'success')
      return
    }
    if (!window.confirm('Delete this expense?')) return
    const { error } = await supabase.from('expenses').delete().eq('id', id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['expenses'] })
    qc.invalidateQueries({ queryKey: ['expenses-all'] })
    toast('Expense deleted', 'success')
  }

  // ── Records tab columns ───────────────────────────────────────────────────

  const tableColumns: ColumnDef<Expense>[] = useMemo(() => [
    { accessorKey: 'expense_code', header: 'ID', cell: ({ getValue }) => <span className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">{(getValue() as string) ?? '—'}</span> },
    { accessorKey: 'item_service_description', header: 'Description', cell: ({ getValue }) => <span className="max-w-xs truncate block">{(getValue() as string) ?? '—'}</span> },
    { accessorKey: 'expense_type', header: 'Type', filterFn: 'equals', cell: ({ getValue }) => {
      const t = (getValue() as ExpenseType) ?? 'general'
      return <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${TYPE_CLS[t]}`}>{TYPE_LABEL[t]}</span>
    }},
    { accessorKey: 'amount_etb', header: 'Amount', cell: ({ getValue }) => <span className="tabular-nums font-semibold">{formatCurrency(getValue() as number)}</span> },
    { accessorKey: 'date', header: 'Date', cell: ({ getValue }) => formatDate(getValue() as string) },
    // accessorFn rather than a cell-only column: without a value the table
    // cannot group or sort by these, and grouping by vendor/project is half
    // the point of the Records tab.
    { id: 'vendor', header: 'Vendor', accessorFn: (r: Expense) => vendorOf(r), cell: ({ getValue }) => (getValue() as string) },
    { id: 'project', header: 'Project', accessorFn: (r: Expense) => projectOf(r), cell: ({ getValue }) => (getValue() as string) },
    // The Ethiopian (tax) month, keyed "2019-02" so it sorts in time order.
    { id: 'month', header: 'Month', accessorFn: (r: Expense) => periodOf(r.date)?.key ?? '', cell: ({ getValue }) => {
      const k = getValue() as string
      if (!k) return '—'
      const [y, m] = k.split('-').map(Number)
      return taxPeriod(y, m).label
    }},
    { accessorKey: 'approval_status', header: 'Approval', filterFn: 'equals', cell: ({ getValue }) => <StatusBadge status={(getValue() as string) ?? 'pending'} /> },
    { accessorKey: 'payment_state', header: 'Payment', filterFn: 'equals', cell: ({ getValue, row }) => {
      const s = getValue() as keyof typeof PAYMENT_STATE_LABEL
      const label = PAYMENT_STATE_LABEL[s]
      if (!label) return <span className="text-slate-400">—</span>
      // Locked by the bank: the statement line that confirms it, on hover.
      const lock = bankLocks?.get(row.original.id)
      return (
        <span className="inline-flex items-center gap-1">
          <span className={`inline-block rounded-full px-2 py-0.5 text-[11px] font-semibold ${PAYMENT_STATE_CLS[s]}`}>{label}</span>
          {lock && (
            <span title={`Locked by the bank: ${lock.account_name} · ${formatDate(lock.value_date)} · ${formatCurrency(Number(lock.amount))}${lock.reference ? ` · ${lock.reference}` : ''} · ${LOCK_HOW[lock.how]}${lock.n > 1 ? ` (${lock.n} lines)` : ''}. Open the expense to see the line.`}
              aria-label="Locked by the bank" className="text-amber-600 dark:text-amber-400">
              <Lock className="h-3.5 w-3.5" />
            </span>
          )}
        </span>
      )
    }},
    { id: 'actions', header: '', cell: ({ row }) => (
      <div className="flex items-center gap-1">
        <Link to={`/expenses/${row.original.id}/edit`} className="rounded p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-700 hover:text-slate-700"><Pencil className="h-3.5 w-3.5" /></Link>
        <button onClick={() => handleDelete(row.original.id)} className="rounded p-1 text-slate-400 hover:bg-red-50 dark:hover:bg-red-900/20 hover:text-red-600"><Trash2 className="h-3.5 w-3.5" /></button>
      </div>
    )},
  // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [periodOf, bankLocks])

  // ── Records tab, month by month ───────────────────────────────────────────

  const selectedFy = fiscalPeriodId ? fiscalPeriods.find(p => p.id === fiscalPeriodId) ?? null : null
  const monthRows: MonthRow[] = useMemo(() => {
    const rows = filteredRecords ?? allExpenses
    const today = periodOf(new Date(now).toISOString().slice(0, 10))
    // The year's twelve tax months, Hamle to Sene; for "all years", the
    // months that have records.
    const keys: string[] = []
    const start = selectedFy ? periodOf(selectedFy.start_date) : null
    if (start) {
      let { year, month } = start
      for (let i = 0; i < 12; i++) {
        keys.push(taxPeriod(year, month).key)
        if (month === 12) { month = 1; year++ } else month++
      }
    }
    const byKey = new Map<string, MonthRow>()
    const blank = (key: string): MonthRow => {
      const period = key === '—' ? null : taxPeriod(Number(key.slice(0, 4)), Number(key.slice(5)))
      const range = period ? rangeOf(period.year, period.month) : null
      return {
        key, period, from: range?.from ?? null, to: range?.to ?? null, count: 0, total: 0, seg: {}, types: [],
        state: !period || !today ? 'past' : key < today.key ? 'past' : key === today.key ? 'current' : 'upcoming',
      }
    }
    for (const k of keys) byKey.set(k, blank(k))
    const types = new Map<string, Map<string, number>>()
    for (const e of rows) {
      const k = periodOf(e.date)?.key ?? '—'
      const r = byKey.get(k) ?? blank(k)
      byKey.set(k, r)
      const amt = Number(e.amount_etb ?? 0)
      r.count++; r.total += amt
      const seg = MONTH_SEGMENTS.find(x => x.states.includes((e.payment_state ?? 'unpaid') as ExpensePaymentState))?.key ?? 'open'
      r.seg[seg] = (r.seg[seg] ?? 0) + amt
      const t = TYPE_LABEL[(e.expense_type ?? 'general') as ExpenseType] ?? 'General'
      const tm = types.get(k) ?? new Map<string, number>()
      tm.set(t, (tm.get(t) ?? 0) + amt); types.set(k, tm)
    }
    for (const [k, tm] of types) {
      const r = byKey.get(k)!
      r.types = Array.from(tm, ([label, total]) => ({ label, total })).sort((a, b) => b.total - a.total)
    }
    return Array.from(byKey.values())
      .filter(r => r.key !== '—' || r.count > 0)
      .sort((a, b) => (a.key === '—' ? 1 : b.key === '—' ? -1 : a.key.localeCompare(b.key)))
  }, [filteredRecords, allExpenses, periodOf, rangeOf, selectedFy, now])

  // In month view the table is sectioned by the same months, newest first,
  // each with its subtotal.
  const monthGroupBy = useMemo(() => ({
    columnId: 'month',
    kind: 'text' as const,
    desc: true,
    label: (key: string) => {
      if (key === '—') return 'No date'
      const [y, m] = key.split('-').map(Number)
      const r = rangeOf(y, m)
      return `${taxPeriod(y, m).label} · ${formatDateGC(r.from)} – ${formatDateGC(r.to)}`
    },
    summary: (rows: Expense[]) => formatCurrency(rows.reduce((t, e) => t + Number(e.amount_etb ?? 0), 0)),
  }), [rangeOf])

  function pickMonth(key: string) {
    document.getElementById(`dt-group-${key}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  useScrollMemory('expenses:records', !allLoading)

  if (allLoading) return <div className="py-12 text-center text-sm text-slate-400">Loading…</div>
  return (
    <div className="space-y-4">
      <Segmented value={recordsView} onChange={setRecordsView} size="sm" ariaLabel="How to show the records"
        options={[{ value: 'list', label: 'List', icon: List }, { value: 'month', label: 'By month', icon: CalendarDays }]} />
      {recordsView === 'month' ? (
        <MonthlyOverview rows={monthRows} totalCount={allExpenses.length} months={monthRows.length}
          fyLabel={selectedFy?.label ?? null} onPick={pickMonth} />
      ) : (
        <RecordsSummary
          rows={filteredRecords ?? allExpenses}
          totalCount={allExpenses.length}
          dim={recordDim}
          onDim={setRecordDim}
        />
      )}
      <DataTable
        columns={tableColumns}
        data={allExpenses}
        searchPlaceholder="Search expenses…"
        persistKey="expenses-records"
        initialGlobalFilter={searchParams.get('q') ?? undefined}
        tableName="expenses"
        queryKeys={['expenses-all']}
        quickFilters={tableQuickFilters}
        expandable={{ summaryColumnIds: ['expense_code', 'expense_type', 'amount_etb', 'date', 'approval_status', 'payment_state'] }}
        groupBy={recordsView === 'month' ? monthGroupBy : RECORD_DIMENSIONS[recordDim].groupBy}
        onFilteredRowsChange={setFilteredRecords}
      />
    </div>
  )
}
