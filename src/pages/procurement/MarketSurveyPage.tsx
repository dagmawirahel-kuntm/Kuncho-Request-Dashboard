import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Search, Save, Store, LayoutList, ChevronDown, ChevronRight, Trash2, CheckCircle2, ClipboardCheck, History, Sparkles } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { useMyStaffId } from '@/hooks/useMyStaff'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { useLatestPrices } from '@/hooks/useMarketPrices'
import { useVariantsForItems } from '@/hooks/useItemVariants'
import {
  useSurveys, useOpenSurvey, useSurveyItems, useSurveyQuotes, useLogSurveyPrice, useInvalidateSurveyData, useSurveyBasket,
  useSurveyVendorSummary, useSurveyVendorFit,
  type SurveyItemRow, type SurveyQuote, type SurveyVendorSummary, type SurveyVendorFitRow,
} from '@/hooks/useMarketLab'
import { formatCurrency, formatDate } from '@/lib/utils'

const PROCUREMENT_ROLES = ['admin', 'executive', 'procurement_officer']
/** An item counts as surveyed once this many different vendors have priced it. */
const SURVEY_VENDORS_TARGET = 3

type Mode = 'overview' | 'visit'
type Filter = 'all' | 'needed' | 'done' | 'mine'

const monthLabel = (m: string) => new Date(`${m.slice(0, 7)}-01T00:00:00`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
const inputCls = 'w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100'

/**
 * The monthly price survey: a fixed list of the items we buy most, priced
 * by at least three vendors each month. Gives the index a steady base that
 * doesn't depend on what happened to be bought.
 */
export default function MarketSurveyPage() {
  const { role } = useAuth()
  const canEdit = PROCUREMENT_ROLES.includes(role ?? '')
  const { data: surveys = [], isLoading: loadingSurveys } = useSurveys()
  const [pickedId, setPickedId] = useState<string | null>(null)
  const survey = surveys.find(s => s.id === pickedId) ?? surveys[0]
  const open = useOpenSurvey()
  const { toast } = useToast()
  // Phones land in shop-visit mode: that's what a phone is used for here.
  const [mode, setMode] = useState<Mode>(() => (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches && canEdit ? 'visit' : 'overview'))
  const [today] = useState(() => new Date().toISOString().slice(0, 10))
  const thisMonth = today.slice(0, 7)
  const hasThisMonth = surveys.some(s => s.month.slice(0, 7) === thisMonth)

  const { data: items = [], isLoading: loadingItems } = useSurveyItems(survey?.id)
  const { data: quotes = [] } = useSurveyQuotes(survey?.id)
  const { data: vendors = [] } = useQuery({
    queryKey: ['active-vendors'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vendors').select('id, vendor_name').eq('active', true).order('vendor_name')
      if (error) throw error
      return (data ?? []) as { id: string; vendor_name: string }[]
    },
  })
  const vendorName = useMemo(() => new Map(vendors.map(v => [v.id, v.vendor_name])), [vendors])

  const done = items.filter(i => i.vendors >= SURVEY_VENDORS_TARGET).length
  const daysLeft = survey ? Math.round((new Date(survey.closes_on).getTime() - new Date(today).getTime()) / 86400000) : 0
  const isCurrent = survey?.month.slice(0, 7) === thisMonth
  const askedVendors = new Set(quotes.map(q => q.source_vendor_id).filter(Boolean)).size

  return (
    <div className="max-w-6xl space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link to="/procurement/market-trends" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand">
            <ArrowLeft className="h-3.5 w-3.5" /> Market Trends
          </Link>
          <h1 className="mt-1 flex items-center gap-2 text-2xl font-bold text-slate-800 dark:text-slate-100">
            <ClipboardCheck className="h-6 w-6 text-brand" /> Price survey{survey ? ` · ${monthLabel(survey.month)}` : ''}
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-slate-400">
            Each month, the items we buy most get priced by at least {SURVEY_VENDORS_TARGET} vendors — whether we bought them or not. That keeps the price index steady.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {surveys.length > 1 && (
            <select value={survey?.id ?? ''} onChange={e => setPickedId(e.target.value)} aria-label="Month"
              className="rounded-md border px-2 py-1.5 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
              {surveys.map(s => <option key={s.id} value={s.id}>{monthLabel(s.month)}</option>)}
            </select>
          )}
          {canEdit && survey && (
            <div className="inline-flex rounded-md border p-0.5 text-xs dark:border-slate-600" role="group" aria-label="View">
              {([['overview', 'Overview', LayoutList], ['visit', 'Shop visit', Store]] as const).map(([id, label, Icon]) => (
                <button key={id} type="button" onClick={() => setMode(id)} aria-pressed={mode === id}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 ${mode === id ? 'bg-brand text-white' : 'text-slate-600 dark:text-slate-300'}`}>
                  <Icon className="h-3.5 w-3.5" /> {label}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {canEdit && !loadingSurveys && !hasThisMonth && (
        <div className="flex flex-col gap-2 rounded-xl border border-brand/30 bg-brand/5 px-4 py-3 text-sm sm:flex-row sm:items-center">
          <p className="flex-1 text-slate-700 dark:text-slate-200">This month's survey isn't open yet. It opens on the 1st by itself; you can open it now.</p>
          <button type="button" disabled={open.isPending}
            onClick={() => open.mutate(undefined, { onSuccess: () => { setPickedId(null); toast('Survey opened', 'success') }, onError: e => toast((e as Error).message, 'error') })}
            className="rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50">
            {open.isPending ? 'Opening…' : "Open this month's survey"}
          </button>
        </div>
      )}

      {loadingSurveys ? (
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">{[0, 1, 2, 3].map(i => <div key={i} className="h-20 rounded-xl shimmer" />)}</div>
      ) : !survey ? (
        <p className="rounded-xl border border-dashed px-4 py-10 text-center text-sm text-slate-500 dark:border-slate-700">No survey yet.</p>
      ) : (
        <>
          <div className={`grid-cols-2 gap-2 lg:grid-cols-4 ${mode === 'visit' && canEdit ? 'hidden sm:grid' : 'grid'}`}>
            <Card label="Items done" value={`${done} of ${items.length}`} sub={`${SURVEY_VENDORS_TARGET}+ vendors each`}>
              <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
                <div className="h-full rounded-full bg-brand" style={{ width: `${items.length ? (done / items.length) * 100 : 0}%` }} />
              </div>
            </Card>
            <Card label="Prices logged" value={String(quotes.length)} sub={`${items.filter(i => i.quotes > 0).length} items have at least one`} />
            <Card label="Vendors asked" value={String(askedVendors)} sub="different vendors this month" />
            <Card label={isCurrent ? 'Closes' : 'Closed'} value={formatDate(survey.closes_on)}
              sub={isCurrent ? (daysLeft > 0 ? `${daysLeft} day${daysLeft === 1 ? '' : 's'} left` : daysLeft === 0 ? 'today' : 'late — still open for prices') : 'past month'}
              tone={isCurrent && daysLeft <= 3 && done < items.length ? 'amber' : undefined} />
          </div>

          {loadingItems ? (
            <div className="space-y-2">{[0, 1, 2, 3].map(i => <div key={i} className="h-12 rounded-xl shimmer" />)}</div>
          ) : mode === 'visit' && canEdit ? (
            <ShopVisit surveyId={survey.id} items={items} quotes={quotes} />
          ) : (
            <Overview items={items} quotes={quotes} vendorName={vendorName} canEdit={canEdit} />
          )}
        </>
      )}
    </div>
  )
}

function Card({ label, value, sub, tone, children }: { label: string; value: string; sub: string; tone?: 'amber'; children?: React.ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border bg-white px-3 py-2.5 shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <p className="text-xs text-slate-500 dark:text-slate-400">{label}</p>
      <p className={`mt-0.5 text-lg font-bold tabular-nums ${tone === 'amber' ? 'text-amber-600 dark:text-amber-400' : 'text-slate-800 dark:text-slate-100'}`}>{value}</p>
      <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">{sub}</p>
      {children}
    </div>
  )
}

function VendorDots({ n }: { n: number }) {
  return (
    <span className="inline-flex items-center gap-1" aria-label={`${n} of ${SURVEY_VENDORS_TARGET} vendors`}>
      {Array.from({ length: SURVEY_VENDORS_TARGET }, (_, i) => (
        <span key={i} className={`h-2 w-2 rounded-full ${i < n ? 'bg-brand' : 'bg-slate-200 dark:bg-slate-600'}`} />
      ))}
      {n > SURVEY_VENDORS_TARGET && <span className="text-[10px] text-slate-500">+{n - SURVEY_VENDORS_TARGET}</span>}
    </span>
  )
}

// ── Overview: the whole list, owners, and every quote per item ────────────
function Overview({ items, quotes, vendorName, canEdit }: {
  items: SurveyItemRow[]; quotes: SurveyQuote[]; vendorName: Map<string, string>; canEdit: boolean
}) {
  const { toast } = useToast()
  const { data: me } = useMyStaffId()
  const basket = useSurveyBasket()
  const { data: latest = [] } = useLatestPrices()
  const [filter, setFilter] = useState<Filter>('all')
  const [q, setQ] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)

  const { data: owners = [] } = useQuery({
    queryKey: ['price-check-owners'],
    staleTime: 600_000,
    enabled: canEdit,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('price_check_owner_options')
      if (error) throw error
      return ((data ?? []) as { staff_id: string; employee_name: string }[]).map(r => ({ id: r.staff_id, employee_name: r.employee_name }))
    },
  })
  const ownerOptions = useMemo(() => {
    const list = [...owners]
    if (me && !list.some(o => o.id === me.id)) list.push({ id: me.id, employee_name: me.employee_name })
    return list
  }, [owners, me])
  const ownerName = useMemo(() => new Map(ownerOptions.map(o => [o.id, o.employee_name])), [ownerOptions])

  const quotesBy = useMemo(() => {
    const m = new Map<string, SurveyQuote[]>()
    for (const x of quotes) m.set(x.stock_item_id, [...(m.get(x.stock_item_id) ?? []), x])
    return m
  }, [quotes])

  const inBasket = useMemo(() => new Set(items.map(i => i.stock_item_id)), [items])
  const addOptions = useMemo(() => latest.filter(r => !inBasket.has(r.stock_item_id))
    .map(r => ({ id: r.stock_item_id, label: r.item_name, sub: `${r.item_code} · ${r.unit}` })), [latest, inBasket])

  const ql = q.trim().toLowerCase()
  const shown = items.filter(i =>
    (filter === 'all' || (filter === 'done' ? i.vendors >= SURVEY_VENDORS_TARGET : filter === 'needed' ? i.vendors < SURVEY_VENDORS_TARGET : i.assigned_to_staff_id === me?.id))
    && (!ql || i.item_name.toLowerCase().includes(ql) || (i.item_code ?? '').toLowerCase().includes(ql)))
    .sort((a, b) => a.vendors - b.vendors || a.item_name.localeCompare(b.item_name))

  const counts: Record<Filter, number> = {
    all: items.length,
    needed: items.filter(i => i.vendors < SURVEY_VENDORS_TARGET).length,
    done: items.filter(i => i.vendors >= SURVEY_VENDORS_TARGET).length,
    mine: items.filter(i => i.assigned_to_staff_id === me?.id).length,
  }
  const run = (p: Promise<unknown>, ok?: string) => p.then(() => ok && toast(ok, 'success')).catch(e => toast((e as Error).message, 'error'))

  return (
    <div className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-col gap-2 p-3 lg:flex-row lg:items-center">
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Show">
          {([['all', 'All'], ['needed', 'Still needed'], ['done', 'Done'], ['mine', 'Mine']] as const).map(([id, label]) => (
            <button key={id} type="button" onClick={() => setFilter(id)} aria-pressed={filter === id}
              className={`rounded-full border px-3 py-1 text-xs ${filter === id ? 'border-brand bg-brand text-white' : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}>
              {label} <span className="opacity-70">{counts[id]}</span>
            </button>
          ))}
        </div>
        <div className="relative flex-1 lg:max-w-xs lg:ml-auto">
          <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
          <input value={q} onChange={e => setQ(e.target.value)} placeholder="Find an item…" className={`${inputCls} py-1.5 pl-8`} />
        </div>
        {canEdit && (
          <div className="lg:w-64">
            <SearchableSelect value={null} options={addOptions} placeholder="+ Add an item to the survey"
              onChange={id => { if (id) run(basket.add.mutateAsync(id), 'Added — it stays on the list every month') }} />
          </div>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="border-t px-4 py-10 text-center text-sm text-slate-400 dark:border-slate-700">
          {filter === 'mine' ? 'Nothing is assigned to you.' : filter === 'needed' ? 'Every item has its prices. Well done.' : 'Nothing matches.'}
        </p>
      ) : (
        <div className="overflow-x-auto border-t dark:border-slate-700">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Item</th>
                <th className="px-2 py-2 text-left font-medium">Vendors</th>
                <th className="px-2 py-2 text-right font-medium">Lowest this month</th>
                <th className="px-2 py-2 text-right font-medium">We last paid</th>
                <th className="px-2 py-2 text-right font-medium">Lowest vs paid</th>
                <th className="px-2 py-2 text-left font-medium">Who gets the prices</th>
                {canEdit && <th className="w-8" />}
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700">
              {shown.map(i => {
                const isOpen = openId === i.stock_item_id
                const gap = i.lowest != null && i.last_paid ? (i.lowest - i.last_paid) / i.last_paid * 100 : null
                const list = quotesBy.get(i.stock_item_id) ?? []
                return (
                  <SurveyRow key={i.stock_item_id} open={isOpen} cols={canEdit ? 7 : 6}
                    onToggle={() => setOpenId(isOpen ? null : i.stock_item_id)}
                    cells={<>
                      <td className="px-4 py-2">
                        <span className="flex items-center gap-1.5">
                          {isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />}
                          <span className="min-w-0">
                            <span className="block max-w-[280px] truncate font-medium text-slate-700 dark:text-slate-200">{i.item_name}</span>
                            <span className="text-[11px] text-slate-400">{i.item_code ? `${i.item_code} · ` : ''}per {i.unit}</span>
                          </span>
                        </span>
                      </td>
                      <td className="px-2 py-2">
                        <span className="flex items-center gap-2">
                          <VendorDots n={i.vendors} />
                          {i.vendors >= SURVEY_VENDORS_TARGET && <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" aria-label="Done" />}
                        </span>
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums">
                        {i.lowest == null ? <span className="text-slate-300 dark:text-slate-600">—</span> : (
                          <>
                            <span className="font-semibold text-slate-800 dark:text-slate-100">{formatCurrency(i.lowest)}</span>
                            {i.lowest_vendor_id && <span className="block max-w-[150px] truncate text-[10px] text-slate-400">{vendorName.get(i.lowest_vendor_id) ?? ''}</span>}
                          </>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums text-slate-600 dark:text-slate-300">
                        {i.last_paid == null ? '—' : <>{formatCurrency(i.last_paid)}{i.last_paid_at && <span className="block text-[10px] text-slate-400">{formatDate(i.last_paid_at)}</span>}</>}
                      </td>
                      <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums">
                        {gap == null ? <span className="text-slate-300 dark:text-slate-600">—</span>
                          : Math.abs(gap) < 1 ? <span className="text-slate-500">same</span>
                          : <span className={gap < 0 ? 'font-semibold text-emerald-700 dark:text-emerald-400' : 'font-semibold text-red-600 dark:text-red-400'}>{gap > 0 ? '+' : '−'}{Math.abs(gap).toFixed(0)}%</span>}
                      </td>
                      <td className="px-2 py-2" onClick={e => e.stopPropagation()}>
                        {canEdit ? (
                          <select value={i.assigned_to_staff_id ?? ''} aria-label={`Who gets prices for ${i.item_name}`}
                            onChange={e => run(basket.assign.mutateAsync({ stockItemId: i.stock_item_id, staffId: e.target.value || null }))}
                            className="max-w-[170px] rounded-md border px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                            <option value="">Anyone</option>
                            {ownerOptions.map(o => <option key={o.id} value={o.id}>{o.employee_name}{o.id === me?.id ? ' (me)' : ''}</option>)}
                          </select>
                        ) : <span className="text-xs text-slate-500">{i.assigned_to_staff_id ? ownerName.get(i.assigned_to_staff_id) ?? 'Assigned' : 'Anyone'}</span>}
                      </td>
                      {canEdit && (
                        <td className="pr-3" onClick={e => e.stopPropagation()}>
                          <button type="button" aria-label={`Take ${i.item_name} off the survey`} title="Take off the survey (from next month too)"
                            onClick={() => { if (confirm(`Take “${i.item_name}” off the survey? Prices already logged stay.`)) run(basket.remove.mutateAsync(i.stock_item_id), 'Taken off the survey') }}
                            className="rounded p-1 text-slate-300 hover:text-red-500 dark:text-slate-500"><Trash2 className="h-3.5 w-3.5" /></button>
                        </td>
                      )}
                    </>}
                    detail={list.length === 0
                      ? <p className="text-xs text-slate-500">No prices yet this month.{canEdit ? ' Use Shop visit, or Log quotes, to add them.' : ''}</p>
                      : (
                        <ul className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
                          {list.map(x => (
                            <li key={x.id} className="flex items-center justify-between gap-2 rounded-md border bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800">
                              <span className="min-w-0">
                                <span className="block truncate font-medium text-slate-700 dark:text-slate-200">{x.source_vendor_id ? vendorName.get(x.source_vendor_id) ?? 'Vendor' : 'No vendor'}</span>
                                <span className="text-[10px] text-slate-400">{formatDate(x.sourced_at)}{x.source_reference ? ` · ${x.source_reference}` : ''}</span>
                              </span>
                              <span className="shrink-0 font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(x.unit_price)}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                  />
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="border-t px-4 py-2 text-[11px] text-slate-400 dark:border-slate-700">Survey prices also feed Market Trends and close open price checks.</p>
    </div>
  )
}

function SurveyRow({ open, onToggle, cells, detail, cols }: { open: boolean; onToggle: () => void; cells: React.ReactNode; detail: React.ReactNode; cols: number }) {
  return (
    <>
      <tr onClick={onToggle} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40" aria-expanded={open}>{cells}</tr>
      {open && <tr className="bg-slate-50/70 dark:bg-slate-900/30"><td colSpan={cols} className="px-4 py-3">{detail}</td></tr>}
    </>
  )
}

// ── Shop visit: pick a shop, see what it can be asked about ───────────────
interface Entry { price: string; variantId: string | null }

/** Rank shops by what they can price of what is still needed: items they sold us count double. */
const shopScore = (v: SurveyVendorSummary) => v.sold * 2 + v.likely

function shopLine(v: SurveyVendorSummary) {
  const parts = []
  if (v.sold) parts.push(`sold us ${v.sold} of these`)
  if (v.likely) parts.push(`${v.sold ? '' : 'likely has '}${v.likely}${v.sold ? ' more likely' : ''}`)
  if (!parts.length) parts.push(v.quoted ? 'nothing more needed' : 'no history with us')
  return parts.join(' · ')
}

function ShopVisit({ surveyId, items, quotes }: { surveyId: string; items: SurveyItemRow[]; quotes: SurveyQuote[] }) {
  const { toast } = useToast()
  const log = useLogSurveyPrice()
  const refresh = useInvalidateSurveyData()
  const [vendorId, setVendorId] = useState<string | null>(null)
  const [reference, setReference] = useState('Shop visit')
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [showDone, setShowDone] = useState(false)
  const [showOther, setShowOther] = useState(false)
  const [saving, setSaving] = useState(false)

  const { data: shops = [], isLoading: loadingShops } = useSurveyVendorSummary(surveyId)
  const ranked = useMemo(() => [...shops].sort((a, b) => shopScore(b) - shopScore(a) || a.vendor_name.localeCompare(b.vendor_name)), [shops])
  const best = ranked.filter(v => shopScore(v) > 0).slice(0, 6)
  const shop = shops.find(v => v.vendor_id === vendorId)
  const shopOptions = ranked.map(v => ({ id: v.vendor_id, label: v.vendor_name, sub: [v.category, shopLine(v)].filter(Boolean).join(' · ') }))

  const { data: fitRows = [], isLoading: loadingFit } = useSurveyVendorFit(vendorId)
  const fitOf = useMemo(() => new Map(fitRows.map(r => [r.stock_item_id, r])), [fitRows])
  const quotedByVendor = useMemo(() => new Set(quotes.filter(x => x.source_vendor_id === vendorId).map(x => x.stock_item_id)), [quotes, vendorId])

  const open = items.filter(i => !quotedByVendor.has(i.stock_item_id))
  const doneCount = open.filter(i => i.vendors >= SURVEY_VENDORS_TARGET).length
  const candidates = open.filter(i => showDone || i.vendors < SURVEY_VENDORS_TARGET)
  const fitIs = (i: SurveyItemRow, ...f: string[]) => f.includes(fitOf.get(i.stock_item_id)?.fit ?? 'none')
  const sold = candidates.filter(i => fitIs(i, 'sold'))
  const likely = candidates.filter(i => fitIs(i, 'trade', 'similar'))
  const other = candidates.filter(i => fitIs(i, 'none'))
  const noHistory = !loadingFit && fitRows.length > 0 && fitRows.every(r => r.fit === 'none')
  const shown = [...sold, ...likely, ...(showOther || noHistory ? other : [])]
  const { data: variantsMap } = useVariantsForItems(shown.map(r => r.stock_item_id))

  const filled = Object.entries(entries).filter(([, e]) => Number(e.price) > 0)
  const missingVariant = filled.filter(([id, e]) => (variantsMap?.get(id)?.length ?? 0) > 0 && !e.variantId)
  const setEntry = (id: string, patch: Partial<Entry>) =>
    setEntries(es => ({ ...es, [id]: { ...(es[id] ?? { price: '', variantId: null }), ...patch } }))
  const pick = (id: string | null) => { setVendorId(id); setEntries({}); setShowOther(false) }

  async function save() {
    if (!vendorId) { toast('Pick the shop first', 'error'); return }
    if (missingVariant.length) { toast(`Pick which product for ${missingVariant.length} item${missingVariant.length > 1 ? 's' : ''}`, 'error'); return }
    setSaving(true)
    const saved: string[] = []
    const failed: string[] = []
    for (const [id, e] of filled) {
      try {
        await log.mutateAsync({ surveyId, stockItemId: id, price: Number(e.price), vendorId, variantId: e.variantId, reference })
        saved.push(id)
      } catch (err) {
        failed.push(`${items.find(i => i.stock_item_id === id)?.item_name ?? 'item'}: ${(err as Error).message}`)
      }
    }
    refresh()
    setEntries(es => Object.fromEntries(Object.entries(es).filter(([id]) => !saved.includes(id))))
    setSaving(false)
    if (saved.length) toast(`${saved.length} price${saved.length > 1 ? 's' : ''} saved`, 'success')
    if (failed.length) toast(`Not saved — ${failed.join('; ')}`, 'error')
  }

  const card = (i: SurveyItemRow) => (
    <ItemCard key={i.stock_item_id} item={i} fit={fitOf.get(i.stock_item_id)} entry={entries[i.stock_item_id]}
      variants={variantsMap?.get(i.stock_item_id) ?? []} onChange={patch => setEntry(i.stock_item_id, patch)} />
  )

  return (
    <div className="mx-auto max-w-2xl space-y-3">
      <div className="grid gap-3 rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800 sm:grid-cols-2">
        <div>
          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Which shop? *</label>
          <SearchableSelect value={vendorId} onChange={pick} options={shopOptions} placeholder="Pick the vendor" />
          {shop && <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{shop.category ?? 'No trade set'} · {shopLine(shop)}</p>}
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Reference</label>
          <input value={reference} onChange={e => setReference(e.target.value)} className={`${inputCls} mt-1`} />
        </div>
      </div>

      {!vendorId ? (
        <div className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
          <p className="text-sm font-medium text-slate-700 dark:text-slate-200">Best shops for what's still needed</p>
          <p className="mb-3 text-xs text-slate-500 dark:text-slate-400">From what each shop has sold us, and what shops in the same trade sell.</p>
          {loadingShops ? <div className="space-y-2">{[0, 1, 2].map(i => <div key={i} className="h-12 rounded-lg shimmer" />)}</div>
            : best.length === 0 ? <p className="text-sm text-slate-500">No shop matches what's still needed. Pick one above to see the full list.</p>
            : (
              <ul className="space-y-1.5">
                {best.map(v => (
                  <li key={v.vendor_id}>
                    <button type="button" onClick={() => pick(v.vendor_id)}
                      className="flex w-full items-center gap-3 rounded-lg border px-3 py-2 text-left hover:border-brand hover:bg-brand/5 dark:border-slate-700">
                      <Store className="h-4 w-4 shrink-0 text-slate-400" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-800 dark:text-slate-100">{v.vendor_name}</span>
                        <span className="block truncate text-[11px] text-slate-500 dark:text-slate-400">{v.category ?? 'No trade set'}</span>
                      </span>
                      <span className="shrink-0 text-right text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                        <b className="text-sm text-slate-800 dark:text-slate-100">{v.sold + v.likely}</b> items
                        <span className="block text-slate-400">{v.sold ? `${v.sold} sold before` : 'likely'}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      ) : loadingFit ? (
        <div className="space-y-2">{[0, 1, 2].map(i => <div key={i} className="h-20 rounded-xl shimmer" />)}</div>
      ) : (
        <>
          {doneCount > 0 && (
            <label className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} />
              Also ask about the {doneCount} item{doneCount === 1 ? '' : 's'} that already have {SURVEY_VENDORS_TARGET} prices
            </label>
          )}

          {noHistory ? (
            <Group title="Still needed" note="We have no history with this shop, and its trade hasn't sold us these items. Ask about any they carry." items={other}>{card}</Group>
          ) : (
            <>
              {sold.length > 0 && <Group icon={<History className="h-4 w-4" />} title="They've sold us these" note="Ask for today's price — their last one is shown." items={sold}>{card}</Group>}
              {likely.length > 0 && <Group icon={<Sparkles className="h-4 w-4" />} title="Likely in stock" note="Shops like this one sell these." items={likely}>{card}</Group>}
              {sold.length + likely.length === 0 && (
                <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-slate-500 dark:border-slate-700">
                  Nothing still needed is something this shop usually sells.
                </p>
              )}
              {other.length > 0 && (
                showOther
                  ? <Group title="Not their usual line" note="Nothing suggests they carry these — ask only if you see them." items={other}>{card}</Group>
                  : (
                    <button type="button" onClick={() => setShowOther(true)}
                      className="w-full rounded-xl border border-dashed px-4 py-3 text-sm text-slate-500 hover:border-brand hover:text-brand dark:border-slate-700">
                      Show {other.length} other item{other.length === 1 ? '' : 's'} — not their usual line
                    </button>
                  )
              )}
            </>
          )}

          <div className="sticky bottom-0 z-20 -mx-1 rounded-t-xl border bg-white/95 px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)] backdrop-blur dark:border-slate-700 dark:bg-slate-900/95">
            <div className="flex items-center gap-3">
              <p className="flex-1 text-sm text-slate-600 dark:text-slate-300">
                {filled.length ? `${filled.length} price${filled.length > 1 ? 's' : ''} to save` : 'Type the prices they give'}
                {missingVariant.length > 0 && <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">· {missingVariant.length} need a product</span>}
              </p>
              <button type="button" onClick={save} disabled={saving || !filled.length}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
                {saving ? 'Saving…' : <><Save className="h-4 w-4" /> Save</>}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function Group({ icon, title, note, items, children }: {
  icon?: React.ReactNode; title: string; note: string; items: SurveyItemRow[]; children: (i: SurveyItemRow) => React.ReactNode
}) {
  return (
    <section className="space-y-2">
      <div>
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200">
          {icon}{title} <span className="font-normal text-slate-400">{items.length}</span>
        </h3>
        <p className="text-[11px] text-slate-500 dark:text-slate-400">{note}</p>
      </div>
      <ul className="space-y-2">{items.map(children)}</ul>
    </section>
  )
}

function fitText(f: SurveyVendorFitRow | undefined) {
  if (!f) return null
  if (f.fit === 'sold' && f.last_price != null)
    return `They charged ${formatCurrency(f.last_price)}${f.last_unit ? ` / ${f.last_unit}` : ''}${f.last_at ? ` · ${new Date(f.last_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}` : ''}${(f.times ?? 0) > 1 ? ` · ${f.times} prices` : ''}`
  if (f.fit === 'trade') return `${f.reason} shops sell this`
  if (f.fit === 'similar') return `${f.reason} shops that sell what they sell carry this`
  return null
}

function ItemCard({ item: i, fit, entry: e, variants, onChange }: {
  item: SurveyItemRow; fit: SurveyVendorFitRow | undefined; entry: Entry | undefined
  variants: { id: string; label: string }[]; onChange: (patch: Partial<Entry>) => void
}) {
  const n = Number(e?.price)
  const theirs = fit?.fit === 'sold' ? fit.last_price : null
  const ref = theirs ?? i.last_paid ?? i.lowest
  const change = n > 0 && ref ? (n - ref) / ref : null
  const why = fitText(fit)
  return (
    <li className={`rounded-xl border bg-white p-3 dark:bg-slate-800 ${n > 0 ? 'border-brand/50' : 'dark:border-slate-700'}`}>
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-slate-800 dark:text-slate-100">{i.item_name}</p>
          {why && <p className={`text-[11px] ${fit?.fit === 'sold' ? 'font-medium text-slate-700 dark:text-slate-200' : 'text-slate-500 dark:text-slate-400'}`}>{why}</p>}
          <p className="mt-0.5 flex flex-wrap items-center gap-x-1.5 text-[11px] text-slate-500 dark:text-slate-400">
            <VendorDots n={i.vendors} />
            <span>per {i.unit}</span>
            {i.last_paid != null && <span>· we paid {formatCurrency(i.last_paid)}</span>}
            {i.lowest != null && <span>· lowest so far {formatCurrency(i.lowest)}</span>}
          </p>
        </div>
        <div className="w-28 shrink-0">
          <input inputMode="decimal" value={e?.price ?? ''} placeholder="Price"
            onChange={ev => onChange({ price: ev.target.value.replace(/[^\d.]/g, '') })}
            aria-label={`Price for ${i.item_name}`} className={`${inputCls} text-right tabular-nums`} />
          {change != null && (
            <p className={`mt-0.5 text-right text-[10px] tabular-nums ${Math.abs(change) >= 0.5 ? 'font-medium text-red-600' : 'text-slate-500'}`}>
              {change >= 0 ? '+' : ''}{Math.round(change * 100)}% vs {theirs != null ? 'their last' : i.last_paid != null ? 'paid' : 'lowest'}
            </p>
          )}
        </div>
      </div>
      {n > 0 && variants.length > 0 && (
        <select value={e?.variantId ?? ''} onChange={ev => onChange({ variantId: ev.target.value || null })}
          className={`${inputCls} mt-2 text-xs ${!e?.variantId ? 'border-amber-400' : ''}`}>
          <option value="">— Which product is it? —</option>
          {variants.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
        </select>
      )}
    </li>
  )
}
