import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useLatestPrices, useFreeTextPrices, useItemSpend, useFreshnessConfig, useOrderLineChecks, usePriceJumps, sourceLabel, FRESHNESS_CLASS, FRESHNESS_LABEL, VOLATILITY_SOURCE_LABEL, type LatestPriceRow, type FreeTextPriceRow, type Freshness, type Volatility, type VendorCompareRow } from '@/hooks/useMarketPrices'
import { formatCurrency, formatCurrencyCompact } from '@/lib/utils'
import { LogVerifiedPriceModal } from '@/components/shared/LogVerifiedPriceModal'
import { RequestPriceCheckModal } from '@/components/shared/RequestPriceCheckModal'
import { RecordTabs, Stat } from '@/components/record/Record'
import { ChangeBadge, FreshnessPill, PriceRange } from '@/components/market/MarketBits'
import { PriceDetailDrawer, type PriceTarget } from '@/components/market/PriceDetailDrawer'
import { useAllFamilyPrices, type FamilyPriceRow } from '@/lib/stockFamilies'
import { VendorCompareTab } from '@/components/market/VendorCompareTab'
import { PriceIndexTab } from '@/components/market/PriceIndexTab'
import { DataChecksTab } from '@/components/market/DataChecksTab'
import { useSurveys, useSurveyItems } from '@/hooks/useMarketLab'
import { TrendingUp, TrendingDown, Search, Download, Copy, ArrowRight, Info, Boxes, Star, ClipboardPen, ClipboardCheck, Building2, FileBarChart } from 'lucide-react'

const PROCUREMENT_ROLES = ['admin', 'executive', 'procurement_officer']
/** Who can open stock pages (the stock route guard). */
const STOCK_ROLES = ['admin', 'executive', 'stock_manager', 'procurement_officer']

type Tab = 'stock' | 'vendors' | 'index' | 'checks' | 'free'
type Coverage = 'priced' | 'unpriced' | 'all'
type Sort = 'days_desc' | 'recent' | 'name' | 'price_desc' | 'rise' | 'drop' | 'bought' | 'spent'

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

/**
 * Market Trends: what Kuncho pays for materials. Every approved purchase
 * order adds its prices (migration 367), procurement adds verified quotes,
 * and the proforma's price guide and the catalog's costs read from here.
 */
export default function MarketTrendsPage() {
  const { role } = useAuth()
  const isProcurement = PROCUREMENT_ROLES.includes(role ?? '')
  const canOpenStock = STOCK_ROLES.includes(role ?? '')
  const { data: prices = [], isLoading } = useLatestPrices()
  const { data: freeRows = [], isLoading: freeLoading } = useFreeTextPrices()
  const { data: familyRows = [] } = useAllFamilyPrices()
  const familyOf = useMemo(() => new Map(familyRows.map(r => [r.stock_item_id, r])), [familyRows])
  const { data: spendRows = [] } = useItemSpend()
  const spendOf = useMemo(() => new Map(spendRows.map(r => [r.stock_item_id, r])), [spendRows])
  const { data: lineChecks = [] } = useOrderLineChecks()
  const { data: jumps = [] } = usePriceJumps()
  const checksCount = lineChecks.length + jumps.length
  const { data: surveys = [] } = useSurveys()
  const { data: surveyItems = [] } = useSurveyItems(surveys[0]?.id)
  const surveyPct = surveyItems.length ? Math.round((surveyItems.filter(i => i.vendors >= 3).length / surveyItems.length) * 100) : null
  const { data: freshCfg = [] } = useFreshnessConfig()
  const volHelp = (v: Volatility) => {
    const c = freshCfg.find(x => x.volatility === v)
    return `${VOL_HELP[v]}${c ? ` Fresh for ${c.fresh_days_max} days, outdated after ${c.stale_days_max}.` : ''}`
  }

  const [tab, setTab] = useState<Tab>('stock')
  const [q, setQ] = useState('')
  const [coverage, setCoverage] = useState<Coverage>('priced')
  const [category, setCategory] = useState('')
  const [freshFilter, setFreshFilter] = useState<Set<Freshness>>(new Set())
  const [volFilter, setVolFilter] = useState<Set<Volatility>>(new Set())
  const [openReqOnly, setOpenReqOnly] = useState(false)
  const [keyOnly, setKeyOnly] = useState(false)
  const [sort, setSort] = useState<Sort>('recent')
  const [target, setTarget] = useState<PriceTarget | null>(null)
  const [logFor, setLogFor] = useState<null | { id: string; item_name: string; unit: string } | 'any'>(null)
  const [reqFor, setReqFor] = useState<null | { id: string; item_name: string } | 'any'>(null)
  const [now] = useState(() => Date.now())

  const { data: openRequests = [] } = useQuery({
    queryKey: ['market-check-requests-open-item-ids'],
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('market_price_check_requests').select('stock_item_id').eq('status', 'open')
      if (error) throw error
      return (data ?? []).map(r => r.stock_item_id as string | null).filter(Boolean) as string[]
    },
  })
  const openItemIds = useMemo(() => new Set(openRequests), [openRequests])

  const categories = useMemo(() => [...new Set(prices.map(p => p.main_category).filter(Boolean) as string[])].sort(), [prices])

  const stats = useMemo(() => {
    const priced = prices.filter(p => p.display_price != null)
    const count = (f: Freshness) => priced.filter(p => p.freshness === f).length
    const monthAgo = now - 30 * 86_400_000
    // The same thing kept as several stock items splits its price history.
    const groups = new Map<string, number>()
    for (const p of prices) { const k = norm(p.item_name); if (k) groups.set(k, (groups.get(k) ?? 0) + 1) }
    const dupItems = [...groups.values()].filter(n => n > 1).reduce((s, n) => s + n, 0)
    const movers = priced.filter(p => moveOf(p) != null)
    const key = prices.filter(p => spendOf.get(p.stock_item_id)?.is_key)
    return {
      keyTotal: key.length,
      keyFresh: key.filter(p => p.display_price != null && p.freshness === 'fresh').length,
      keyOld: key.filter(p => p.display_price != null && (p.freshness === 'stale' || p.freshness === 'outdated')).length,
      total: prices.length, priced: priced.length,
      fresh: count('fresh'), aging: count('aging') + count('stale'), outdated: count('outdated'),
      unpriced: prices.length - priced.length,
      boughtMonth: priced.filter(p => p.last_bought_at && new Date(p.last_bought_at).getTime() >= monthAgo).length,
      dupItems,
      toSort: prices.reduce((n, p) => n + (p.untagged_prices_180d || 0) + (p.latest_is_outlier ? 1 : 0), 0),
      rises: movers.filter(p => moveOf(p)! > 0).sort((a, b) => moveOf(b)! - moveOf(a)!).slice(0, 5),
      drops: movers.filter(p => moveOf(p)! < 0).sort((a, b) => moveOf(a)! - moveOf(b)!).slice(0, 5),
    }
  }, [prices, now, spendOf])

  const filtered = useMemo(() => {
    const ql = q.trim().toLowerCase()
    const arr = prices.filter(p => {
      if (coverage === 'priced' && p.display_price == null) return false
      if (coverage === 'unpriced' && p.display_price != null) return false
      if (category && p.main_category !== category) return false
      if (freshFilter.size > 0 && !(p.display_price != null && freshFilter.has(p.freshness))) return false
      if (volFilter.size > 0 && !volFilter.has(p.volatility)) return false
      if (openReqOnly && !openItemIds.has(p.stock_item_id)) return false
      if (keyOnly && !spendOf.get(p.stock_item_id)?.is_key) return false
      if (ql && !`${familyOf.get(p.stock_item_id)?.family_name ?? ''} ${p.item_name} ${p.amharic_name ?? ''} ${p.item_code} ${p.sub_category_name ?? ''} ${p.display_vendor_name ?? ''}`.toLowerCase().includes(ql)) return false
      return true
    })
    const t = (s: string | null) => (s ? new Date(s).getTime() : 0)
    arr.sort((a, b) => {
      switch (sort) {
        case 'name': return a.item_name.localeCompare(b.item_name)
        case 'recent': return t(b.display_price_sourced_at) - t(a.display_price_sourced_at)
        case 'price_desc': return (b.display_price ?? 0) - (a.display_price ?? 0)
        case 'rise': return (moveOf(b) ?? -Infinity) - (moveOf(a) ?? -Infinity)
        case 'drop': return (moveOf(a) ?? Infinity) - (moveOf(b) ?? Infinity)
        case 'bought': return b.buys_180d - a.buys_180d
        case 'spent': return (spendOf.get(b.stock_item_id)?.spend_180d ?? 0) - (spendOf.get(a.stock_item_id)?.spend_180d ?? 0)
        default: return (b.days_since_display_price ?? -1) - (a.days_since_display_price ?? -1)
      }
    })
    return arr
  }, [prices, coverage, category, freshFilter, volFilter, openReqOnly, keyOnly, q, sort, openItemIds, familyOf, spendOf])

  const freeFiltered = useMemo(() => {
    const ql = q.trim().toLowerCase()
    return freeRows.filter(r =>
      (freshFilter.size === 0 || freshFilter.has(r.freshness))
      && (!ql || `${r.name} ${r.sub_category_name ?? ''} ${r.vendor_name ?? ''} ${r.brand ?? ''}`.toLowerCase().includes(ql)))
  }, [freeRows, q, freshFilter])

  function exportCsv() {
    const rows: string[][] = tab !== 'free'
      ? [['Item', 'Code', 'Category', 'Unit', 'Latest price', 'Date', 'Days old', 'Freshness', 'Source', 'Vendor', 'Previous price', 'Change %', 'Low 6mo', 'High 6mo', 'Times bought 6mo', 'Spent 6mo', 'Key item', 'Volatility', 'Volatility from'],
        ...filtered.map(p => [p.item_name, p.item_code, p.main_category ?? '', p.unit, String(p.display_price ?? ''), p.display_price_sourced_at?.slice(0, 10) ?? '',
          String(p.days_since_display_price ?? ''), p.display_price != null ? p.freshness : 'no price', sourceLabel(p.display_price_source), p.display_vendor_name ?? '',
          String(p.previous_price ?? ''), String(p.change_vs_previous_pct ?? ''), String(p.min_180d ?? ''), String(p.max_180d ?? ''), String(p.buys_180d),
          String(spendOf.get(p.stock_item_id)?.spend_180d ?? ''), spendOf.get(p.stock_item_id)?.is_key ? 'yes' : '', p.volatility, VOLATILITY_SOURCE_LABEL[p.volatility_source] ?? ''])]
      : [['Name', 'Kind', 'Unit', 'Latest price', 'Date', 'Days old', 'Vendor', 'Low', 'High', 'Times bought'],
        ...freeFiltered.map(r => [r.name, r.is_sub_category_survey ? 'Category survey' : 'Not in stock list', r.unit, String(r.latest_price), r.sourced_at.slice(0, 10),
          String(r.days_old), r.vendor_name ?? '', String(r.min_price), String(r.max_price), String(r.buys)])]
    const csv = rows.map(r => r.map(c => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url; a.download = `market-prices-${tab}-${new Date().toISOString().slice(0, 10)}.csv`
    a.click(); URL.revokeObjectURL(url)
  }

  const openStock = (p: LatestPriceRow) => setTarget({
    kind: 'stock', stockItemId: p.stock_item_id, name: p.item_name, unit: p.unit,
    sub: [p.item_code, p.sub_category_name].filter(Boolean).join(' · '),
    freshness: p.display_price != null ? p.freshness : undefined, volatility: p.volatility,
    volatilityFrom: VOLATILITY_SOURCE_LABEL[p.volatility_source] ?? null,
  })
  const openFree = (r: FreeTextPriceRow) => setTarget({
    kind: 'free', anchorKey: r.anchor_key, name: r.name, unit: r.unit,
    sub: [r.is_sub_category_survey ? 'category survey' : r.sub_category_name, r.brand, r.specification].filter(Boolean).join(' · '), freshness: r.freshness,
  })
  const openVariant = (r: FamilyPriceRow) => {
    const p = prices.find(x => x.stock_item_id === r.stock_item_id)
    if (p) openStock(p)
    else setTarget({ kind: 'stock', stockItemId: r.stock_item_id, name: r.item_name, unit: r.unit, sub: r.item_code })
  }
  const openCompare = (r: VendorCompareRow) => {
    const p = prices.find(x => x.stock_item_id === r.stock_item_id)
    if (p) openStock(p)
    else setTarget({ kind: 'stock', stockItemId: r.stock_item_id, name: r.item_name, unit: r.unit ?? '', sub: r.item_code ?? '' })
  }
  const selectedStock = target?.kind === 'stock' ? prices.find(p => p.stock_item_id === target.stockItemId) : undefined

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-800 dark:text-slate-100">
            <TrendingUp className="h-6 w-6 text-brand" /> Market Trends
          </h1>
          <p className="mt-1 max-w-2xl text-sm text-slate-500 dark:text-slate-400">
            What we pay for materials. Every approved purchase order adds its prices, and procurement adds verified quotes. Proformas and catalog costs are priced from here.
            A price is only compared with earlier prices of the same variant, and one far from the usual is held back until it's checked.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link to="/procurement/market-survey" className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
            <ClipboardCheck className="h-3.5 w-3.5" /> Price survey{surveyPct != null ? ` · ${surveyPct}% done` : ''}
          </Link>
          <Link to="/procurement/project-exposure" className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
            <Building2 className="h-3.5 w-3.5" /> Project exposure
          </Link>
          <Link to="/procurement/market-report" className="inline-flex items-center gap-1 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
            <FileBarChart className="h-3.5 w-3.5" /> Monthly report
          </Link>
          {isProcurement && (
            <Link to="/procurement/item-variants" className="rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
              Item variants{stats.toSort > 0 ? ` · ${stats.toSort} to sort` : ''}
            </Link>
          )}
          {isProcurement && (
            <Link to="/procurement/quick-quotes" className="inline-flex items-center gap-1 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand/90">
              <ClipboardPen className="h-3.5 w-3.5" /> Log quotes
            </Link>
          )}
          {isProcurement && (
            <button onClick={() => setLogFor('any')} className="rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">Log one price</button>
          )}
          <button onClick={() => setReqFor('any')} className="rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">Ask for a price check</button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {isLoading ? (
          <>
            <StatPlaceholder label="Key items fresh" />
            <StatPlaceholder label="Stock items priced" />
            <StatPlaceholder label="Fresh" />
            <StatPlaceholder label="Getting old" />
            <StatPlaceholder label="No price yet" />
          </>
        ) : (
          <>
            <StatButton onClick={() => { setTab('stock'); setCoverage('all'); setKeyOnly(true); setFreshFilter(new Set()); setSort('spent') }}>
              <Stat label="Key items fresh" value={stats.keyTotal ? `${stats.keyFresh} of ${stats.keyTotal}` : '—'}
                tone={stats.keyTotal && stats.keyOld > stats.keyTotal / 3 ? 'amber' : stats.keyTotal ? 'green' : undefined}
                title="Key items: the ones that make up 80% of what we spent in 6 months, or that we bought 3 or more times"
                sub={stats.keyTotal ? `${stats.keyOld} stale or outdated` : 'no purchases in 6 months'} />
            </StatButton>
            <StatButton onClick={() => { setTab('stock'); setCoverage('priced'); setKeyOnly(false); setFreshFilter(new Set()) }}>
              <Stat label="Stock items priced" value={`${stats.priced} of ${stats.total}`} sub={`${Math.round((stats.priced / Math.max(stats.total, 1)) * 100)}% have a price`} />
            </StatButton>
            <StatButton onClick={() => { setTab('stock'); setCoverage('priced'); setFreshFilter(new Set(['fresh'])) }}>
              <Stat label="Fresh" value={stats.fresh} tone="green" sub="safe to quote from" />
            </StatButton>
            <StatButton onClick={() => { setTab('stock'); setCoverage('priced'); setFreshFilter(new Set(['aging', 'stale', 'outdated'])) }}>
              <Stat label="Getting old" value={stats.aging + stats.outdated} tone={stats.aging + stats.outdated ? 'amber' : undefined}
                sub={stats.outdated ? `${stats.outdated} outdated · check first` : 'check before quoting'} />
            </StatButton>
            <StatButton onClick={() => { setTab('stock'); setCoverage('unpriced'); setFreshFilter(new Set()) }}>
              <Stat label="No price yet" value={stats.unpriced} tone={stats.unpriced ? 'red' : undefined} sub="never bought or quoted" />
            </StatButton>
          </>
        )}
        {freeLoading ? <StatPlaceholder label="Not in the stock list" /> : (
          <StatButton onClick={() => { setTab('free'); setFreshFilter(new Set()) }}>
            <Stat label="Not in the stock list" value={freeRows.length} sub="bought under a typed name" />
          </StatButton>
        )}
      </div>

      {stats.dupItems > 0 && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-800/50 dark:bg-amber-900/15 dark:text-amber-200 sm:flex-row sm:items-center">
          <p className="min-w-0 flex-1">
            <Copy className="mr-1.5 inline h-4 w-4 align-[-3px]" />
            <b>{stats.dupItems} stock items</b> share a name with another one, so each purchase starts a new price history instead of adding to one. Merging them turns single prices into trends.
          </p>
          {canOpenStock && (
            <Link to="/stock/duplicates" className="inline-flex shrink-0 items-center justify-center gap-1 rounded-md bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-700">
              Merge duplicates <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2" role="status" aria-label="Loading price changes">
          <MoversPlaceholder title="Went up" icon={<TrendingUp className="h-4 w-4 text-red-500" />} />
          <MoversPlaceholder title="Came down" icon={<TrendingDown className="h-4 w-4 text-emerald-500" />} />
        </div>
      ) : (stats.rises.length > 0 || stats.drops.length > 0) ? (
        <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
          <MoversCard title="Went up" icon={<TrendingUp className="h-4 w-4 text-red-500" />} rows={stats.rises} onOpen={openStock} />
          <MoversCard title="Came down" icon={<TrendingDown className="h-4 w-4 text-emerald-500" />} rows={stats.drops} onOpen={openStock} />
        </div>
      ) : stats.priced > 0 && (
        <p className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <Info className="h-3.5 w-3.5 shrink-0" /> No price changes to show yet: each item has one price so far. Rises and drops appear here once an item is bought or quoted again.
        </p>
      )}

      <div className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
        <div className="border-b px-4 dark:border-slate-700">
          <RecordTabs<Tab> active={tab} onChange={setTab} tabs={[
            { id: 'stock', label: 'Stock items', count: isLoading ? undefined : filtered.length },
            { id: 'vendors', label: 'Vendors' },
            { id: 'index', label: 'Price index' },
            { id: 'checks', label: 'To check', count: checksCount },
            { id: 'free', label: 'Not in the stock list', count: freeLoading ? undefined : freeFiltered.length },
          ]} />
        </div>

        {(tab === 'stock' || tab === 'free' || tab === 'vendors') && (
        <div className="space-y-3 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[12rem] max-w-md flex-1">
              <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder={tab === 'stock' ? 'Item, code, category or vendor…' : 'Name, category or vendor…'}
                className="w-full rounded-md border py-1.5 pl-8 pr-3 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100" />
            </div>
            {tab === 'stock' && (
              <>
                <div className="inline-flex rounded-md border p-0.5 text-xs dark:border-slate-600" role="group" aria-label="Which items">
                  {([['priced', 'Priced'], ['unpriced', 'No price yet'], ['all', 'All']] as [Coverage, string][]).map(([c, label]) => (
                    <button key={c} onClick={() => setCoverage(c)} aria-pressed={coverage === c}
                      className={`rounded px-2.5 py-1 font-medium ${coverage === c ? 'bg-brand text-white' : 'text-slate-600 hover:bg-slate-50 dark:text-slate-300 dark:hover:bg-slate-700'}`}>{label}</button>
                  ))}
                </div>
                {categories.length > 1 && (
                  <select value={category} onChange={e => setCategory(e.target.value)} aria-label="Category"
                    className="rounded-md border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                    <option value="">All categories</option>
                    {categories.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                )}
                <select value={sort} onChange={e => setSort(e.target.value as Sort)} aria-label="Sort"
                  className="rounded-md border px-2 py-1.5 text-sm dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
                  <option value="recent">Newest price first</option>
                  <option value="days_desc">Oldest price first</option>
                  <option value="spent">Most spent</option>
                  <option value="bought">Bought most often</option>
                  <option value="rise">Biggest rise</option>
                  <option value="drop">Biggest drop</option>
                  <option value="price_desc">Highest price</option>
                  <option value="name">Name</option>
                </select>
              </>
            )}
            {tab !== 'vendors' && <button onClick={exportCsv} className="ml-auto flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
              <Download className="h-3.5 w-3.5" /> Export
            </button>}
          </div>
          {tab !== 'vendors' && <div className="flex flex-wrap gap-1.5">
            {(['fresh', 'aging', 'stale', 'outdated'] as Freshness[]).map(f => (
              <Chip key={f} label={FRESHNESS_LABEL[f]} active={freshFilter.has(f)} onClick={() => setFreshFilter(toggleSet(freshFilter, f))} tone={f} />
            ))}
            {tab === 'stock' && (
              <>
                <span className="mx-1 h-6 w-px bg-slate-200 dark:bg-slate-700" />
                <Chip label={`Key items${stats.keyTotal ? ` (${stats.keyTotal})` : ''}`} active={keyOnly} onClick={() => setKeyOnly(v => !v)}
                  title="The items that make up 80% of what we spent in 6 months, or that we bought 3 or more times" />
                <span className="mx-1 h-6 w-px bg-slate-200 dark:bg-slate-700" />
                {(['volatile', 'moderate', 'stable'] as Volatility[]).map(v => (
                  <Chip key={v} label={v} active={volFilter.has(v)} onClick={() => setVolFilter(toggleSet(volFilter, v))}
                    title={volHelp(v)} />
                ))}
                <span className="mx-1 h-6 w-px bg-slate-200 dark:bg-slate-700" />
                <Chip label={`Check requested${openItemIds.size ? ` (${openItemIds.size})` : ''}`} active={openReqOnly} onClick={() => setOpenReqOnly(v => !v)} />
              </>
            )}
          </div>}
        </div>
        )}

        {tab === 'stock' ? (
          isLoading ? <TablePlaceholder cols={7} />
            : filtered.length === 0 ? <p className="py-12 text-center text-sm text-slate-400">No items match.</p>
            : (
              <div className="overflow-x-auto border-t dark:border-slate-700">
                <table className="w-full min-w-[860px] text-sm">
                  <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
                    <tr>
                      <th className="px-4 py-2 text-left font-medium">Item</th>
                      <th className="px-2 py-2 text-right font-medium">Latest price</th>
                      <th className="px-2 py-2 text-left font-medium">Change</th>
                      <th className="px-2 py-2 text-left font-medium">6-month range</th>
                      <th className="px-2 py-2 text-right font-medium" title="Purchase orders in the last 6 months, and what they cost">Bought · spent</th>
                      <th className="px-2 py-2 text-left font-medium">From</th>
                      <th className="px-2 py-2 text-left font-medium">Age</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y dark:divide-slate-700">
                    {filtered.map(p => (
                      <tr key={p.stock_item_id} onClick={() => openStock(p)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40">
                        <td className="px-4 py-2">
                          <div className="max-w-[280px] truncate font-medium text-slate-700 dark:text-slate-200">
                            {spendOf.get(p.stock_item_id)?.is_key && <Star className="mr-1 inline h-3 w-3 fill-amber-400 align-[-1px] text-amber-400" aria-label="Key item" />}
                            {p.item_name}
                            {openItemIds.has(p.stock_item_id) && <span className="ml-1.5 inline-block h-1.5 w-1.5 rounded-full bg-amber-500 align-middle" title="Price check requested" />}
                          </div>
                          <div className="max-w-[280px] truncate text-[11px] text-slate-400">{[p.item_code, p.sub_category_name ?? p.main_category].filter(Boolean).join(' · ')}</div>
                          {familyOf.get(p.stock_item_id) && (() => {
                            const f = familyOf.get(p.stock_item_id)!
                            return (
                              <div className="flex max-w-[280px] items-center gap-1 truncate text-[11px] text-violet-600 dark:text-violet-400" title="Linked as a version of one product — compare it with its siblings, not as a rise">
                                <Boxes className="h-3 w-3 shrink-0" />
                                <span className="truncate">{f.variant_label ? `${f.variant_label} · ` : ''}{f.family_name}{f.family_size > 1 ? ` · ${f.family_size} versions` : ''}</span>
                              </div>
                            )
                          })()}
                          {p.variant_count > 0 && (
                            <div className="max-w-[280px] truncate text-[11px] text-violet-600 dark:text-violet-400">
                              {p.latest_variant_label ?? 'no variant'} · {p.variant_count} variant{p.variant_count === 1 ? '' : 's'}
                              {p.untagged_prices_180d > 0 && <span className="text-amber-600 dark:text-amber-400"> · {p.untagged_prices_180d} to sort</span>}
                            </div>
                          )}
                        </td>
                        <td className="whitespace-nowrap px-2 py-2 text-right">
                          {p.display_price != null ? (
                            <>
                              <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(p.display_price)}</span>
                              <span className="block text-[10px] text-slate-400">per {p.unit}</span>
                              {p.latest_price_per_base != null && p.base_unit && p.base_unit !== p.unit && (
                                <span className="block text-[10px] text-slate-400">{formatCurrency(p.latest_price_per_base)} / {p.base_unit}</span>
                              )}
                            </>
                          ) : <span className="text-xs text-slate-300 dark:text-slate-600">no price</span>}
                        </td>
                        <td className="px-2 py-2">
                          {p.latest_is_outlier || p.latest_is_jump
                            ? <span className="rounded-full bg-red-50 px-2 py-0.5 text-[10px] font-semibold text-red-600 dark:bg-red-900/20 dark:text-red-400" title={p.latest_is_jump ? `More than 50% off the price before (${formatCurrency(p.previous_price)}) — check it under To check before trusting it` : "Far from this item's usual price — check it in Item Variants before trusting it"}>check price</span>
                            : <ChangeBadge pct={moveOf(p)} title={p.previous_price != null ? `Previous ${formatCurrency(p.previous_price)}${p.latest_variant_label ? ` (${p.latest_variant_label})` : ''}` : undefined} />}
                        </td>
                        <td className="px-2 py-2"><PriceRange min={p.min_180d} max={p.max_180d} latest={p.display_price} /></td>
                        <td className="px-2 py-2 text-right text-xs tabular-nums text-slate-600 dark:text-slate-300">
                          {p.buys_180d || '—'}
                          {spendOf.get(p.stock_item_id) && <span className="block text-[10px] text-slate-400">{formatCurrencyCompact(spendOf.get(p.stock_item_id)!.spend_180d)}</span>}
                        </td>
                        <td className="px-2 py-2">
                          <div className="max-w-[180px] truncate text-xs text-slate-600 dark:text-slate-300">{p.display_vendor_name ?? '—'}</div>
                          <div className="text-[10px] text-slate-400">{p.display_price != null ? sourceLabel(p.display_price_source) : ''}</div>
                        </td>
                        <td className="px-2 py-2">{p.display_price != null ? <FreshnessPill freshness={p.freshness} days={p.days_since_display_price} /> : null}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
        ) : tab === 'vendors' ? (
          <VendorCompareTab q={q} onOpen={openCompare} />
        ) : tab === 'index' ? (
          <PriceIndexTab canEdit={isProcurement} canEditFx={isProcurement || role === 'finance'} />
        ) : tab === 'checks' ? (
          <DataChecksTab canEdit={isProcurement} />
        ) : (
          freeLoading ? <TablePlaceholder cols={7} />
            : freeFiltered.length === 0 ? <p className="py-12 text-center text-sm text-slate-400">Nothing here.</p>
            : (
              <>
                <p className="border-t px-4 py-2 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
                  Bought or quoted under a typed name rather than a stock item. They still count in the proforma's price guide{canOpenStock ? <> — <Link to="/stock/pending-setup" className="text-brand hover:underline">set the regular ones up as stock items</Link> to track them properly</> : ''}.
                </p>
                <div className="overflow-x-auto border-t dark:border-slate-700">
                  <table className="w-full min-w-[760px] text-sm">
                    <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
                      <tr>
                        <th className="px-4 py-2 text-left font-medium">Name</th>
                        <th className="px-2 py-2 text-right font-medium">Latest price</th>
                        <th className="px-2 py-2 text-left font-medium">Change</th>
                        <th className="px-2 py-2 text-left font-medium">Range</th>
                        <th className="px-2 py-2 text-right font-medium">Prices</th>
                        <th className="px-2 py-2 text-left font-medium">From</th>
                        <th className="px-2 py-2 text-left font-medium">Age</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y dark:divide-slate-700">
                      {freeFiltered.map(r => (
                        <tr key={`${r.anchor_key}|${r.unit}`} onClick={() => openFree(r)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40">
                          <td className="px-4 py-2">
                            <div className="max-w-[280px] truncate font-medium text-slate-700 dark:text-slate-200">{r.name}</div>
                            <div className="max-w-[280px] truncate text-[11px] text-slate-400">
                              {[r.is_sub_category_survey ? 'category survey' : r.sub_category_name, r.brand, r.specification].filter(Boolean).join(' · ') || 'typed name'}
                            </div>
                          </td>
                          <td className="whitespace-nowrap px-2 py-2 text-right">
                            <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(r.latest_price, r.currency || 'ETB')}</span>
                            <span className="block text-[10px] text-slate-400">per {r.unit}</span>
                          </td>
                          <td className="px-2 py-2"><ChangeBadge pct={r.change_vs_previous_pct} /></td>
                          <td className="px-2 py-2"><PriceRange min={r.min_price} max={r.max_price} latest={r.latest_price} /></td>
                          <td className="px-2 py-2 text-right text-xs tabular-nums text-slate-600 dark:text-slate-300">{r.prices}</td>
                          <td className="px-2 py-2">
                            <div className="max-w-[180px] truncate text-xs text-slate-600 dark:text-slate-300">{r.vendor_name ?? '—'}</div>
                            <div className="text-[10px] text-slate-400">{sourceLabel(r.source)}</div>
                          </td>
                          <td className="px-2 py-2"><FreshnessPill freshness={r.freshness} days={r.days_old} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )
        )}
      </div>

      {target && (
        <PriceDetailDrawer target={target} onClose={() => setTarget(null)} canOpenStock={canOpenStock}
          canMovePrices={canOpenStock} onOpenVariant={openVariant}
          actions={target.kind === 'stock' ? (
            <>
              {isProcurement && (
                <button onClick={() => setLogFor({ id: target.stockItemId, item_name: target.name, unit: target.unit })}
                  className="flex-1 rounded-md bg-brand px-3 py-2 text-sm font-medium text-white hover:bg-brand/90">Log a verified price</button>
              )}
              <button onClick={() => setReqFor({ id: target.stockItemId, item_name: target.name })}
                disabled={openItemIds.has(target.stockItemId)}
                className="flex-1 rounded-md border px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
                {openItemIds.has(target.stockItemId) ? 'Check already requested' : 'Ask for a price check'}
              </button>
            </>
          ) : undefined}
          footer={selectedStock && selectedStock.display_price == null ? (
            <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-500 dark:bg-slate-900/40 dark:text-slate-400">
              This item has never been on an approved purchase order or quoted. Ask procurement for a price check before you quote with it.
            </p>
          ) : undefined} />
      )}

      {logFor && <LogVerifiedPriceModal stockItem={logFor === 'any' ? undefined : logFor} onClose={() => setLogFor(null)} />}
      {reqFor && <RequestPriceCheckModal stockItem={reqFor === 'any' ? undefined : reqFor} onClose={() => setReqFor(null)} />}
    </div>
  )
}

/** Change since the previous price; the 90-day change when that's all there is. */
function moveOf(p: LatestPriceRow): number | null {
  if (p.latest_is_jump) return null
  const v = p.change_vs_previous_pct ?? p.price_trend_90d_pct
  return v == null ? null : Number(v)
}

function StatButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} className="rounded-xl text-left transition-shadow hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-brand">{children}</button>
}

/** A number card's shape while the prices load, instead of a 0 that jumps. */
function StatPlaceholder({ label }: { label: string }) {
  return (
    <div className="min-w-0 rounded-xl border bg-white px-3 py-2.5 shadow-sm dark:border-slate-700 dark:bg-slate-800" role="status" aria-label={`${label}: loading`}>
      <p className="truncate text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
      <div className="shimmer mt-1.5 h-5 w-16 rounded" />
      <div className="shimmer mt-1.5 h-2.5 w-24 rounded" />
    </div>
  )
}

function MoversPlaceholder({ title, icon }: { title: string; icon: React.ReactNode }) {
  return (
    <div className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{icon}{title}</h3>
      <ul className="divide-y dark:divide-slate-700">
        {[0, 1, 2, 3, 4].map(i => (
          <li key={i} className="flex items-center justify-between gap-3 py-2">
            <div className="shimmer h-3 rounded" style={{ width: `${55 - (i % 3) * 10}%` }} />
            <div className="shimmer h-3 w-28 shrink-0 rounded" />
          </li>
        ))}
      </ul>
    </div>
  )
}

/** The table's rows in grey while it loads. */
function TablePlaceholder({ cols, rows = 8 }: { cols: number; rows?: number }) {
  return (
    <div className="overflow-hidden border-t dark:border-slate-700" role="status" aria-label="Loading prices">
      <div className="divide-y dark:divide-slate-700">
        {Array.from({ length: rows }, (_, r) => (
          <div key={r} className="flex items-center gap-4 px-4 py-3">
            <div className="min-w-0 flex-[2] space-y-1.5">
              <div className="shimmer h-3 rounded" style={{ width: `${75 - (r % 3) * 15}%` }} />
              <div className="shimmer h-2.5 w-1/3 rounded" />
            </div>
            {Array.from({ length: cols - 1 }, (_, c) => (
              <div key={c} className={`flex-1 ${c > 2 ? 'hidden sm:block' : ''}`}>
                <div className="shimmer h-3 rounded" style={{ width: `${60 - ((r + c) % 3) * 12}%` }} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  )
}

function MoversCard({ title, icon, rows, onOpen }: { title: string; icon: React.ReactNode; rows: LatestPriceRow[]; onOpen: (r: LatestPriceRow) => void }) {
  return (
    <div className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-slate-700 dark:text-slate-200">{icon}{title}</h3>
      {rows.length === 0 ? <p className="py-2 text-xs text-slate-400">Nothing yet.</p> : (
        <ul className="divide-y dark:divide-slate-700">
          {rows.map(r => (
            <li key={r.stock_item_id}>
              <button onClick={() => onOpen(r)} className="flex w-full items-center justify-between gap-3 py-1.5 text-left text-sm hover:text-brand">
                <span className="min-w-0 truncate text-slate-700 dark:text-slate-200">{r.item_name}</span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-xs tabular-nums text-slate-500">{formatCurrency(r.previous_price)} → {formatCurrency(r.display_price)}</span>
                  <ChangeBadge pct={moveOf(r)} />
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

const VOL_HELP: Record<Volatility, string> = {
  volatile: 'Price moves a lot (read from price history unless procurement set it).',
  moderate: 'Price moves a little. Also the default for items without enough prices.',
  stable: 'Price barely moves.',
}

function Chip({ label, active, onClick, tone, title }: { label: string; active: boolean; onClick: () => void; tone?: Freshness; title?: string }) {
  const activeCls = tone ? FRESHNESS_CLASS[tone] : 'bg-brand text-white border-brand'
  return (
    <button onClick={onClick} aria-pressed={active} title={title} className={`rounded-full border px-2.5 py-1 text-xs capitalize transition-colors ${
      active ? activeCls : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300'
    }`}>{label}</button>
  )
}

function toggleSet<T>(s: Set<T>, v: T): Set<T> {
  const out = new Set(s); if (out.has(v)) out.delete(v); else out.add(v); return out
}
