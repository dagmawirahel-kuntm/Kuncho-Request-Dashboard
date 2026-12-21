import { useQuery, useQueryClient } from '@tanstack/react-query'
import { fetchPoDetail, prefetchPo } from '@/lib/poDetail'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useEffect, useMemo, useState } from 'react'
import { supabase } from '@/lib/supabase'
import { fetchAllRows } from '@/lib/fetchAllRows'
import { formatCurrency, formatDate } from '@/lib/utils'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { Pill } from '@/components/record/Record'
import { PO_STATUS, priceOverEstimate } from '@/lib/purchasing'
import { priceVerdict, usePriceCompare } from '@/lib/poPriceCheck'
import type { SourcingBundle, SourcingBundleStatus } from '@/types/database'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { Plus, Pencil, Trash2, Truck, Search, TrendingUp, ArrowRight, PackageCheck, ClipboardCheck } from 'lucide-react'
import { canSeePoVatGoal, usePoVatGoal, usePoVatToggle } from '@/lib/poVatGoal'
import { PoVatChip, PoVatSummary, PoVatToggle } from '@/components/purchasing/PoVatGoal'
import { useTaxImpact } from '@/lib/taxImpact'
import { TaxTag } from '@/components/tax/TaxTag'

type BundleRow = SourcingBundle & {
  vendors: { vendor_name: string } | null
  expenses: { payment_state: string | null } | null
}

type ItemRow = {
  bundle_id: string
  unit_price_actual: number | null
  quantity_actual: number | null
  variant_id: string | null
  order_items: { unit_price_est: number | null; stock_item_id: string | null; unit: string | null; order_id: string; orders: { request_code: string | null } | null } | null
}

type Problem = { kind: 'late' | 'stuck' | 'dear'; text: string; since: string }

type Enriched = BundleRow & {
  _vendor: string
  _lines: number
  _requests: string[]
  _overEstimate: number
  _dear: number
  _dearExtra: number
  _problem: Problem | null
}

type Filter = SourcingBundleStatus | 'all' | 'open' | 'action' | 'late' | 'stuck' | 'dear'
const FILTERS: { label: string; value: Filter }[] = [
  { label: 'Needs action',     value: 'action' },
  { label: 'Overdue',          value: 'late' },
  { label: 'Stuck',            value: 'stuck' },
  { label: 'Dear lines',       value: 'dear' },
  { label: 'Open',             value: 'open' },
  { label: 'Drafting',         value: 'drafting' },
  { label: 'Awaiting finance', value: 'submitted' },
  { label: 'Approved',         value: 'approved' },
  { label: 'Ordered',          value: 'ordered' },
  { label: 'Received',         value: 'fulfilled' },
  { label: 'Cancelled',        value: 'cancelled' },
  { label: 'All',              value: 'all' },
]
const OPEN = new Set<SourcingBundleStatus>(['drafting', 'submitted', 'approved', 'ordered'])
/** An order waiting this many days at one step before it is ordered is stuck. */
const STUCK_DAYS = 14
const DAY = 86_400_000

const paidWords = (ps: string | null | undefined) => ps === 'advance' ? 'paid in advance' : ps === 'paid' ? 'paid' : ps === 'sent' ? 'sent to the bank' : ps === 'approved_to_pay' ? 'approved to pay' : null

// Purchase orders ("sourcing bundles" in the database): one vendor, one
// order, gathered from the lines of one or more purchase requests. An inbox:
// what needs doing first, oldest first, and the chosen order beside the list
// on a wide screen so many can be worked through without opening each one.
export default function PurchaseOrdersPage() {
  const { toast } = useToast()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { role } = useAuth()
  // Same rule as the PO page: admin or an executive, and only while drafting.
  const canDelete = (b: BundleRow) => (role === 'admin' || role === 'executive') && b.status === 'drafting'

  const [params, setParams] = useSearchParams()
  const [search, setSearch] = useState('')
  const filter = (FILTERS.some(f => f.value === params.get('show')) ? params.get('show') : 'action') as Filter
  const setFilter = (f: Filter) => setParams(p => { const n = new URLSearchParams(p); n.set('show', f); n.delete('po'); return n }, { replace: true })
  const selectedId = params.get('po')
  const select = (id: string) => setParams(p => { const n = new URLSearchParams(p); n.set('po', id); return n }, { replace: true })
  const [vendor, setVendor] = useState<string | null>(null)

  // Admin toggle: what each PO could do for the month's saved VAT goal.
  const vatAllowed = canSeePoVatGoal(role)
  const [vatOn, setVatOn] = usePoVatToggle()
  const [vatPeriod, setVatPeriod] = useState<{ y: number; m: number } | null>(null)
  const showVat = vatAllowed && vatOn
  const { data: vatGoal, isFetching: vatLoading } = usePoVatGoal(showVat, vatPeriod)
  const vatById = useMemo(() => new Map((vatGoal?.pos ?? []).map(p => [p.id, p])), [vatGoal])
  // The PO wears the same T-tag as the expense raised from it (migration 423).
  const { data: impact, byPo: impactByPo } = useTaxImpact()
  const { data: priceRows } = usePriceCompare()

  const { data: bundles = [], isLoading } = useQuery({
    queryKey: ['sourcing-bundles'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('sourcing_bundles')
        .select('*, vendors(vendor_name), expenses!sourcing_bundles_expense_id_fkey(payment_state)')
        .order('created_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as unknown as BundleRow[]
    },
  })

  // Each line with the request it came from and that request's estimate, for
  // the "from PR-…" line, the estimate check and the price check.
  const { data: itemRows = [] } = useQuery({
    queryKey: ['bundle-item-summary'],
    queryFn: async () => {
      const data = await fetchAllRows((from, to) => supabase
        .from('sourcing_bundle_items')
        .select('bundle_id, unit_price_actual, quantity_actual, variant_id, order_items(unit_price_est, stock_item_id, unit, order_id, orders(request_code))')
        .order('id').range(from, to))
      return data as unknown as ItemRow[]
    },
  })

  const [today] = useState(() => new Date().toISOString().slice(0, 10))
  const enriched: Enriched[] = useMemo(() => {
    const vendorOf = new Map(bundles.map(b => [b.id, b.vendor_id]))
    const map: Record<string, { lines: number; requests: Set<string>; over: number; dear: number; extra: number }> = {}
    for (const it of itemRows) {
      const m = (map[it.bundle_id] ??= { lines: 0, requests: new Set(), over: 0, dear: 0, extra: 0 })
      m.lines++
      const code = it.order_items?.orders?.request_code
      if (code) m.requests.add(code)
      if (priceOverEstimate(it.order_items?.unit_price_est, it.unit_price_actual) != null) m.over++
      const v = priceVerdict({ stock_item_id: it.order_items?.stock_item_id, variant_id: it.variant_id, unit: it.order_items?.unit, price: it.unit_price_actual, qty: it.quantity_actual },
        vendorOf.get(it.bundle_id), priceRows)
      if (v?.kind === 'dear') { m.dear++; m.extra += v.extra }
    }
    const t = new Date(`${today}T00:00:00`).getTime()
    const ago = (d: string | null | undefined) => d ? Math.floor((t - new Date(`${d.slice(0, 10)}T00:00:00`).getTime()) / DAY) : 0
    return bundles.map(b => {
      const m = map[b.id]
      const paidW = paidWords(b.expenses?.payment_state)
      let problem: Problem | null = null
      if (b.status === 'ordered' && b.expected_delivery_date && b.expected_delivery_date < today) {
        const d = ago(b.expected_delivery_date)
        problem = { kind: 'late', since: b.expected_delivery_date, text: `${d} day${d === 1 ? '' : 's'} late${paidW ? ` · ${paidW}` : ''}` }
      } else {
        const at = b.status === 'drafting' ? b.updated_at : b.status === 'submitted' ? b.submitted_at ?? b.updated_at : b.status === 'approved' ? b.approved_at ?? b.updated_at : null
        if (at && ago(at) >= STUCK_DAYS) problem = {
          kind: 'stuck', since: at,
          text: b.status === 'drafting' ? `Draft since ${formatDate(at)}` : b.status === 'submitted' ? `With finance since ${formatDate(at)}` : `Approved ${formatDate(at)}, not ordered`,
        }
        else if (m?.dear && OPEN.has(b.status)) problem = { kind: 'dear', since: b.created_at, text: `${m.dear} line${m.dear === 1 ? '' : 's'} above the best price · ${formatCurrency(Math.round(m.extra))} more` }
      }
      return {
        ...b,
        _vendor: b.vendors?.vendor_name ?? b.vendor_name ?? '',
        _lines: m?.lines ?? 0,
        _requests: [...(m?.requests ?? [])].sort(),
        _overEstimate: m?.over ?? 0,
        _dear: m?.dear ?? 0,
        _dearExtra: m?.extra ?? 0,
        _problem: problem,
      }
    })
  }, [bundles, itemRows, priceRows, today])

  const vendorOptions = useMemo(() => {
    const names = [...new Set(enriched.map(b => b._vendor).filter(Boolean))].sort((a, b) => a.localeCompare(b))
    return names.map(n => ({ id: n, label: n, sub: `${enriched.filter(b => b._vendor === n).length} POs` }))
  }, [enriched])

  const isIn = (b: Enriched, f: Filter) => f === 'all' ? true : f === 'open' ? OPEN.has(b.status)
    : f === 'action' ? b._problem?.kind === 'late' || b._problem?.kind === 'stuck'
      : f === 'late' ? b._problem?.kind === 'late' : f === 'stuck' ? b._problem?.kind === 'stuck'
        : f === 'dear' ? b._dear > 0 && OPEN.has(b.status) : b.status === f

  const counts = useMemo(() => Object.fromEntries(FILTERS.map(f => [f.value, enriched.filter(b => isIn(b, f.value)).length])), [enriched])

  const filtered = useMemo(() => {
    let list = enriched.filter(b => isIn(b, filter))
    if (vendor) list = list.filter(b => b._vendor === vendor)
    const q = search.trim().toLowerCase()
    if (q) list = list.filter(b =>
      b.bundle_code.toLowerCase().includes(q) ||
      b._vendor.toLowerCase().includes(q) ||
      (b.notes ?? '').toLowerCase().includes(q) ||
      b._requests.some(r => r.toLowerCase().includes(q)))
    // Problems: the oldest first, stuck before late. Everything else: the newest first.
    const problems = filter === 'action' || filter === 'late' || filter === 'stuck'
    return problems
      ? [...list].sort((a, b) => (a._problem?.kind === b._problem?.kind ? 0 : a._problem?.kind === 'stuck' ? -1 : 1) || (a._problem?.since ?? '').localeCompare(b._problem?.since ?? ''))
      : list
  }, [enriched, filter, vendor, search])

  const sumOf = (f: Filter) => enriched.filter(b => isIn(b, f)).reduce((s, b) => s + Number(b.total_value ?? 0), 0)
  const current = filtered.find(b => b.id === selectedId) ?? filtered[0] ?? null

  // Up and down move through the list on a wide screen; Enter opens the order.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null
      if (e.metaKey || e.ctrlKey || e.altKey || (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName)))) return
      if (!current || window.innerWidth < 1024) return
      const i = filtered.findIndex(b => b.id === current.id)
      if (e.key === 'ArrowDown' && i < filtered.length - 1) { e.preventDefault(); select(filtered[i + 1].id) }
      else if (e.key === 'ArrowUp' && i > 0) { e.preventDefault(); select(filtered[i - 1].id) }
      else if (e.key === 'Enter') navigate(`/sourcing/${current.id}`)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  async function handleDelete(e: React.MouseEvent, id: string) {
    e.stopPropagation()
    if (!window.confirm('Delete this purchase order? This cannot be undone.')) return
    const { error } = await supabase.from('sourcing_bundles').delete().eq('id', id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['sourcing-bundles'] })
    toast('Purchase order deleted', 'success')
  }

  // A tap on a phone opens the order; on a wide screen it shows it beside the list.
  const open = (b: Enriched) => {
    if (window.innerWidth >= 1024) select(b.id)
    else navigate(`/sourcing/${b.id}`)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Purchase orders</h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {counts.late > 0 && <><b className="text-red-600 dark:text-red-400">{counts.late} overdue</b> ({formatCurrency(sumOf('late'))}) · </>}
            {counts.stuck > 0 && <><b className="text-amber-600 dark:text-amber-400">{counts.stuck} stuck</b> ({formatCurrency(sumOf('stuck'))}) · </>}
            {counts.open} open
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {vatAllowed && <PoVatToggle on={vatOn} onChange={setVatOn} />}
          <Link to="/sourcing/new"
            className="flex items-center gap-1.5 rounded-md bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand/90">
            <Plus className="h-4 w-4" /> New purchase order
          </Link>
        </div>
      </div>

      {showVat && <PoVatSummary data={vatGoal} loading={vatLoading} onPick={setVatPeriod} />}

      <div className="flex flex-wrap items-start gap-4">
        <section className="min-w-0 flex-[1_1_380px] overflow-hidden rounded-xl border bg-white shadow-sm lg:max-w-xl dark:border-slate-700 dark:bg-slate-800">
          <div className="space-y-2.5 border-b p-3 dark:border-slate-700">
            <div className="flex flex-col gap-2 sm:flex-row">
              <label className="relative flex-1">
                <span className="sr-only">Search purchase orders</span>
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input type="text" placeholder="PO, vendor or request code…" value={search} onChange={e => setSearch(e.target.value)}
                  className="w-full rounded-lg border bg-slate-50 py-2 pl-9 pr-3 text-base outline-none focus:ring-2 focus:ring-brand sm:text-sm dark:border-slate-600 dark:bg-slate-900/40" />
              </label>
              <SearchableSelect value={vendor} onChange={setVendor} options={vendorOptions} placeholder="Any vendor" className="sm:w-48" />
            </div>
            <div className="flex gap-1.5 overflow-x-auto pb-0.5 [scrollbar-width:none]">
              {FILTERS.map(f => (
                <button key={f.value} onClick={() => setFilter(f.value)}
                  className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                    filter === f.value
                      ? 'bg-brand text-white'
                      : 'border bg-white text-slate-600 hover:border-brand dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
                  }`}>
                  {f.label}
                  {(counts[f.value] ?? 0) > 0 && <span className={`rounded-full px-1.5 text-[10px] ${filter === f.value ? 'bg-white/20' : 'bg-slate-100 dark:bg-slate-700'}`}>{counts[f.value]}</span>}
                </button>
              ))}
            </div>
          </div>

          {isLoading ? (
            <p className="py-16 text-center text-sm text-slate-400">Loading…</p>
          ) : filtered.length === 0 ? (
            <div className="py-14 text-center">
              <Truck className="mx-auto mb-3 h-8 w-8 text-slate-300 dark:text-slate-600" />
              <p className="text-sm text-slate-500">{!enriched.length ? 'No purchase orders yet.' : filter === 'action' ? 'Nothing overdue or stuck.' : 'No purchase orders match.'}</p>
              {!enriched.length && (
                <Link to="/sourcing/new" className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-brand hover:underline">
                  <Plus className="h-3.5 w-3.5" /> Create the first one
                </Link>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-slate-100 lg:max-h-[calc(100vh-14rem)] lg:overflow-y-auto dark:divide-slate-700/60">
              {filtered.map(b => {
                const st = PO_STATUS[b.status]
                const on = current?.id === b.id
                const edge = b._problem?.kind === 'late' ? 'border-l-red-500' : b._problem?.kind === 'stuck' ? 'border-l-amber-500' : b._problem?.kind === 'dear' ? 'border-l-amber-300' : 'border-l-transparent'
                return (
                  <li key={b.id}>
                    <div role="button" tabIndex={0} onClick={() => open(b)} onKeyDown={e => { if (e.key === 'Enter') navigate(`/sourcing/${b.id}`) }}
                      onPointerEnter={() => prefetchPo(qc, b.id)} onTouchStart={() => prefetchPo(qc, b.id)}
                      className={`group flex cursor-pointer gap-3 border-l-[3px] px-3.5 py-3 transition-colors ${edge} ${on ? 'lg:bg-slate-100 dark:lg:bg-slate-700/50' : 'hover:bg-slate-50 dark:hover:bg-slate-700/30'}`}>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-slate-800 dark:text-slate-100">{b._vendor || 'No vendor yet'}</span>
                          <span className="shrink-0 text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{Number(b.total_value) > 0 ? formatCurrency(Number(b.total_value)) : '—'}</span>
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
                          <TaxTag item={impactByPo.get(b.id)} periodLabel={impact?.period.label} />
                          <span className="font-mono font-semibold text-brand">{b.bundle_code}</span>
                          <span>· {b._lines} line{b._lines === 1 ? '' : 's'}</span>
                          {b._requests.length > 0 && <span className="truncate">· {b._requests.slice(0, 2).join(', ')}{b._requests.length > 2 ? ` +${b._requests.length - 2}` : ''}</span>}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          {b._problem
                            ? <span className={`text-xs font-semibold ${b._problem.kind === 'late' ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}`}>{b._problem.text}</span>
                            : <Pill tone={st.tone}>{st.label}</Pill>}
                          {b._overEstimate > 0 && OPEN.has(b.status) && (
                            <Pill tone="amber" icon={TrendingUp} title="Priced 15% or more above the request's estimate">{b._overEstimate} over estimate</Pill>
                          )}
                        </div>
                        {showVat && vatGoal && vatById.has(b.id) && (
                          <div className="mt-1"><PoVatChip e={vatById.get(b.id)} period={vatGoal.period} /></div>
                        )}
                      </div>
                      <div className="flex shrink-0 flex-col items-end gap-0.5" onClick={e => e.stopPropagation()}>
                        {b.status === 'drafting' && (
                          <Link to={`/sourcing/${b.id}/edit`} title="Edit" aria-label="Edit"
                            className="rounded p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-700">
                            <Pencil className="h-3.5 w-3.5" />
                          </Link>
                        )}
                        {canDelete(b) && (
                          <button onClick={e => handleDelete(e, b.id)} title="Delete" aria-label="Delete"
                            className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {filtered.length > 0 && (
            <p className="border-t px-3.5 py-2 text-xs text-slate-500 dark:border-slate-700">
              {filtered.length} order{filtered.length === 1 ? '' : 's'}{filter === 'action' || filter === 'late' || filter === 'stuck' ? ', the oldest first' : ''}
              <span className="hidden lg:inline"> · ↑ ↓ to move, Enter to open</span>
            </p>
          )}
        </section>

        <div className="hidden min-w-0 flex-[999_1_520px] lg:block">
          {current ? <OrderPreview b={current} role={role} /> : (
            <div className="rounded-xl border-2 border-dashed p-10 text-center text-sm text-slate-400 dark:border-slate-700">Pick an order to see it here.</div>
          )}
        </div>
      </div>
    </div>
  )
}

/** The chosen order beside the list: what it is, what's wrong, its lines with the price check, and the way in. */
function OrderPreview({ b, role }: { b: Enriched; role: string | null }) {
  const { data: d } = useQuery({ queryKey: ['sourcing-bundle-detail', b.id], queryFn: () => fetchPoDetail(b.id), staleTime: 30_000 })
  const { data: priceRows } = usePriceCompare()
  const items = [...((d?.sourcing_bundle_items ?? []) as { id: string; sort_order: number; quantity_actual: number | null; unit_price_actual: number | null; variant_id?: string | null; order_items: { item_name: string; unit: string | null; stock_item_id: string | null; orders: { projects: { project_name: string } | null } | null } | null }[])]
    .sort((x, y) => x.sort_order - y.sort_order)
  const projects = [...new Set(items.map(i => i.order_items?.orders?.projects?.project_name?.trim()).filter(Boolean))] as string[]
  const st = PO_STATUS[b.status]
  const paidW = paidWords(b.expenses?.payment_state)
  const collector = ['admin', 'procurement_officer', 'stock_manager', 'logistics_officer'].includes(role ?? '')
  const receiver = ['admin', 'stock_manager', 'logistics_officer'].includes(role ?? '')
  const vendorDelivers = (b as { delivery_mode?: string | null }).delivery_mode === 'vendor_delivers'
  const btn = 'inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium'

  return (
    <section className="sticky top-0 overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <div className="border-b px-5 py-4 dark:border-slate-700">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 flex-1 truncate text-lg font-bold text-slate-800 dark:text-slate-100">{b.bundle_code} · {b._vendor || 'No vendor yet'}</h2>
          {b._problem
            ? <Pill tone={b._problem.kind === 'late' ? 'red' : 'amber'}>{b._problem.kind === 'late' ? b._problem.text.split(' · ')[0] : b._problem.kind === 'stuck' ? 'Stuck' : 'Dear lines'}</Pill>
            : <Pill tone={st.tone}>{st.label}</Pill>}
        </div>
        <p className="mt-0.5 text-sm text-slate-500">
          {projects.length ? `${projects.slice(0, 2).join(', ')}${projects.length > 2 ? ` +${projects.length - 2}` : ''} · ` : ''}
          {formatCurrency(Number(b.total_value ?? 0))}{paidW ? ` · ${paidW}` : ''}
          {b.expected_delivery_date && OPEN.has(b.status) ? ` · due ${formatDate(b.expected_delivery_date)}` : ''}
        </p>
        {b._problem && <p className={`mt-2 text-sm font-medium ${b._problem.kind === 'late' ? 'text-red-600 dark:text-red-400' : 'text-amber-700 dark:text-amber-300'}`}>
          {b._problem.kind === 'late' ? (b.expenses?.payment_state === 'advance' || b.expenses?.payment_state === 'paid'
            ? 'Paid, nothing recorded as received. If it came, record it; if not, chase the supplier.' : 'Nothing recorded as received. If it came, record it; if not, chase the supplier.')
            : b._problem.kind === 'stuck' ? `${b._problem.text}. Move it on, or cancel it if it is no longer needed.` : b._problem.text}
        </p>}
        <div className="mt-3 flex flex-wrap gap-2">
          <Link to={`/sourcing/${b.id}`} className={`${btn} bg-brand text-white hover:bg-brand/90`}>Open the order <ArrowRight className="h-4 w-4" /></Link>
          {b.status === 'ordered' && collector && !vendorDelivers && (
            <Link to={`/sourcing/${b.id}/collected`} className={`${btn} border text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200`}><PackageCheck className="h-4 w-4" /> Mark collected</Link>
          )}
          {b.status === 'ordered' && receiver && vendorDelivers && (
            <Link to={`/sourcing/${b.id}/grn/new`} className={`${btn} border text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200`}><ClipboardCheck className="h-4 w-4" /> Record what came</Link>
          )}
          {b.status === 'drafting' && (
            <Link to={`/sourcing/${b.id}/edit`} className={`${btn} border text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200`}><Pencil className="h-4 w-4" /> Edit</Link>
          )}
        </div>
      </div>
      {!d ? <p className="p-6 text-center text-sm text-slate-400">Loading…</p> : (
        <ul className="divide-y dark:divide-slate-700">
          {items.map(it => {
            const v = priceVerdict({ stock_item_id: it.order_items?.stock_item_id, variant_id: it.variant_id ?? null, unit: it.order_items?.unit, price: it.unit_price_actual, qty: it.quantity_actual }, b.vendor_id, priceRows)
            const total = Number(it.quantity_actual ?? 0) * Number(it.unit_price_actual ?? 0)
            return (
              <li key={it.id} className="flex items-center gap-3 px-5 py-3">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{it.order_items?.item_name ?? '—'}</p>
                  <p className="text-xs text-slate-500">{Number(it.quantity_actual ?? 0).toLocaleString()} {it.order_items?.unit ?? ''} × {it.unit_price_actual != null ? formatCurrency(it.unit_price_actual) : '—'}</p>
                </div>
                {v?.kind === 'best' && <Pill tone="green">Best price</Pill>}
                {v?.kind === 'dear' && <Pill tone="amber" title={`${v.vendor} sold it at ${formatCurrency(v.best)}${v.at ? ` on ${formatDate(v.at)}` : ''}`}>{v.pct}% above best</Pill>}
                <span className="w-28 shrink-0 text-right text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{total > 0 ? formatCurrency(total) : '—'}</span>
              </li>
            )
          })}
        </ul>
      )}
      {b._dear > 0 && (
        <p className="border-t bg-amber-50 px-5 py-2.5 text-xs text-amber-800 dark:border-slate-700 dark:bg-amber-900/10 dark:text-amber-300">
          {formatCurrency(Math.round(b._dearExtra))} more than the best prices paid lately for {b._dear === 1 ? 'this line' : `these ${b._dear} lines`}.
        </p>
      )}
    </section>
  )
}
