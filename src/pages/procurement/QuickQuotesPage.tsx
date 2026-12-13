import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Search, Trash2, Save, AlertTriangle } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import {
  useLatestPrices, useLogVerifiedPrice, useVendorItems, FRESHNESS_CLASS, FRESHNESS_LABEL,
  type LatestPriceRow,
} from '@/hooks/useMarketPrices'
import { useVariantsForItems, useInvalidateVariantData } from '@/hooks/useItemVariants'
import { formatCurrency, formatDate } from '@/lib/utils'

interface Entry { price: string; variantId: string | null }

/**
 * Log a vendor's quotes in one go — a phone call, a shop visit or a proforma.
 * Pick the vendor once; everything they have priced before is listed with
 * the last price, so only the new prices need typing.
 */
export default function QuickQuotesPage() {
  const { toast } = useToast()
  const log = useLogVerifiedPrice()
  const invalidateVariants = useInvalidateVariantData()
  const [vendorId, setVendorId] = useState<string | null>(null)
  const [reference, setReference] = useState('')
  const [q, setQ] = useState('')
  const [added, setAdded] = useState<string[]>([])
  const [entries, setEntries] = useState<Record<string, Entry>>({})
  const [saving, setSaving] = useState(false)

  const { data: vendors = [] } = useQuery({
    queryKey: ['active-vendors'],
    staleTime: 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('vendors').select('id, vendor_name').eq('active', true).order('vendor_name')
      if (error) throw error
      return (data ?? []) as { id: string; vendor_name: string }[]
    },
  })
  const vendorOptions = vendors.map(v => ({ id: v.id, label: v.vendor_name }))

  const { data: latest = [] } = useLatestPrices()
  const byId = useMemo(() => new Map(latest.map(r => [r.stock_item_id, r])), [latest])
  const { data: vendorItems = [], isLoading: loadingItems } = useVendorItems(vendorId)
  const lastFromVendor = useMemo(() => new Map(vendorItems.map(r => [r.stock_item_id, r])), [vendorItems])

  // The vendor's own items (most-priced first), then the ones added by hand.
  const rows = useMemo(() => {
    const own = [...vendorItems].sort((a, b) => b.times - a.times || b.sourced_at.localeCompare(a.sourced_at)).map(r => r.stock_item_id)
    const ids = [...added.filter(id => !lastFromVendor.has(id)), ...own]
    const ql = q.trim().toLowerCase()
    return ids
      .map(id => byId.get(id))
      .filter((r): r is LatestPriceRow => !!r)
      .filter(r => !ql || r.item_name.toLowerCase().includes(ql) || (r.item_code ?? '').toLowerCase().includes(ql) || entries[r.stock_item_id]?.price)
  }, [vendorItems, added, lastFromVendor, byId, q, entries])

  const { data: variantsMap } = useVariantsForItems(rows.map(r => r.stock_item_id))

  const addOptions = useMemo(
    () => latest.filter(r => !lastFromVendor.has(r.stock_item_id) && !added.includes(r.stock_item_id))
      .map(r => ({ id: r.stock_item_id, label: r.item_name, sub: `${r.item_code} · ${r.unit}` })),
    [latest, lastFromVendor, added])

  const filled = Object.entries(entries).filter(([, e]) => Number(e.price) > 0)
  const missingVariant = filled.filter(([id, e]) => (variantsMap?.get(id)?.length ?? 0) > 0 && !e.variantId)

  function setEntry(id: string, patch: Partial<Entry>) {
    setEntries(es => ({ ...es, [id]: { ...(es[id] ?? { price: '', variantId: null }), ...patch } }))
  }

  async function saveAll() {
    if (!vendorId) { toast('Pick the vendor first', 'error'); return }
    if (!filled.length) { toast('Type at least one price', 'error'); return }
    if (missingVariant.length) { toast(`Pick which product was quoted for ${missingVariant.length} item${missingVariant.length > 1 ? 's' : ''}`, 'error'); return }
    setSaving(true)
    const saved: string[] = []
    const failed: string[] = []
    let tagged = false
    for (const [id, e] of filled) {
      try {
        const priceId = await log.mutateAsync({
          stock_item_id: id, unit_price: Number(e.price), vendor_id: vendorId,
          source_reference: reference.trim() || undefined, notes: 'Logged from quick quotes',
        })
        if (e.variantId && priceId) {
          const { error } = await supabase.rpc('review_market_prices', { p_price_ids: [priceId], p_variant_id: e.variantId, p_exclude: false, p_note: null })
          if (error) throw error
          tagged = true
        }
        saved.push(id)
      } catch (err) {
        failed.push(`${byId.get(id)?.item_name ?? 'item'}: ${(err as Error).message}`)
      }
    }
    if (tagged) invalidateVariants()
    setEntries(es => Object.fromEntries(Object.entries(es).filter(([id]) => !saved.includes(id))))
    setSaving(false)
    if (saved.length) toast(`${saved.length} price${saved.length > 1 ? 's' : ''} logged`, 'success')
    if (failed.length) toast(`Not saved — ${failed.join('; ')}`, 'error')
  }

  const inputCls = 'w-full rounded-md border px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand dark:bg-slate-800 dark:border-slate-600 dark:text-slate-100'

  return (
    <div className="space-y-4 max-w-3xl">
      <div>
        <Link to="/procurement/market-trends" className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-brand">
          <ArrowLeft className="h-3.5 w-3.5" /> Market Trends
        </Link>
        <h1 className="mt-1 text-2xl font-bold text-slate-800 dark:text-slate-100">Log quotes</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
          Called a shop or got a proforma? Pick the vendor, type the prices they gave, save once. Each price also closes any open price check on that item.
        </p>
      </div>

      <div className="rounded-xl border bg-white dark:bg-slate-800 dark:border-slate-700 p-4 grid gap-3 sm:grid-cols-2">
        <div>
          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Vendor *</label>
          <SearchableSelect value={vendorId} onChange={v => { setVendorId(v); setEntries({}); setAdded([]) }} options={vendorOptions} placeholder="Who quoted?" />
        </div>
        <div>
          <label className="text-xs font-medium text-slate-600 dark:text-slate-400">Reference</label>
          <input value={reference} onChange={e => setReference(e.target.value)} placeholder="Phone call · Proforma #… · shop visit"
            className={`${inputCls} mt-1`} />
        </div>
      </div>

      {!vendorId ? (
        <p className="rounded-xl border border-dashed dark:border-slate-700 px-4 py-8 text-center text-sm text-slate-500">
          Pick a vendor to see what they have priced before.
        </p>
      ) : (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="relative flex-1">
              <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-slate-400" />
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Filter this list…"
                className={`${inputCls} pl-8`} />
            </div>
            <div className="sm:w-72">
              <SearchableSelect value={null} onChange={id => { if (id) setAdded(a => [id, ...a]) }} options={addOptions}
                placeholder="+ Add another item" />
            </div>
          </div>

          {loadingItems ? (
            <div className="space-y-2">{[0, 1, 2].map(i => <div key={i} className="h-20 rounded-xl shimmer" />)}</div>
          ) : rows.length === 0 ? (
            <p className="rounded-xl border border-dashed dark:border-slate-700 px-4 py-8 text-center text-sm text-slate-500">
              {q ? 'Nothing matches.' : 'No prices from this vendor yet — add the items they quoted.'}
            </p>
          ) : (
            <ul className="space-y-2">
              {rows.map(r => {
                const last = lastFromVendor.get(r.stock_item_id)
                const e = entries[r.stock_item_id]
                const n = Number(e?.price)
                const base = last?.unit_price ?? r.display_price
                const change = n > 0 && base ? (n - base) / base : null
                const variants = variantsMap?.get(r.stock_item_id) ?? []
                return (
                  <li key={r.stock_item_id} className={`rounded-xl border bg-white dark:bg-slate-800 p-3 ${n > 0 ? 'border-brand/50' : 'dark:border-slate-700'}`}>
                    <div className="flex items-start gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-100 truncate">{r.item_name}</p>
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {last
                            ? <>Last from them {formatCurrency(last.unit_price)} / {last.unit ?? r.unit} · {formatDate(last.sourced_at)}{last.times > 1 ? ` · ${last.times} prices` : ''}</>
                            : <>Not priced by them before · per {r.unit}</>}
                        </p>
                        <p className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 dark:text-slate-400">
                          <span>Market {formatCurrency(r.display_price)}</span>
                          <span className={`rounded px-1.5 py-px text-[10px] font-medium ${FRESHNESS_CLASS[r.freshness]}`}>{FRESHNESS_LABEL[r.freshness]}</span>
                        </p>
                      </div>
                      <div className="w-32 shrink-0">
                        <input inputMode="decimal" value={e?.price ?? ''} placeholder="New price"
                          onChange={ev => setEntry(r.stock_item_id, { price: ev.target.value.replace(/[^\d.]/g, '') })}
                          aria-label={`New price for ${r.item_name}`}
                          className={`${inputCls} text-right tabular-nums`} />
                        {change != null && (
                          <p className={`mt-0.5 text-right text-[10px] tabular-nums ${Math.abs(change) >= 0.5 ? 'text-red-600 font-medium' : 'text-slate-500'}`}>
                            {change >= 0 ? '+' : ''}{Math.round(change * 100)}% vs {last ? 'last' : 'market'}
                          </p>
                        )}
                      </div>
                      {added.includes(r.stock_item_id) && (
                        <button type="button" onClick={() => { setAdded(a => a.filter(x => x !== r.stock_item_id)); setEntry(r.stock_item_id, { price: '' }) }}
                          aria-label="Remove" className="mt-1.5 rounded p-1 text-slate-400 hover:text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>
                      )}
                    </div>
                    {change != null && Math.abs(change) >= 0.5 && (
                      <p className="mt-2 flex items-center gap-1.5 text-[11px] text-red-700 dark:text-red-300">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> A big move — is it for the same unit ({last?.unit ?? r.unit})?
                      </p>
                    )}
                    {n > 0 && variants.length > 0 && (
                      <select value={e?.variantId ?? ''} onChange={ev => setEntry(r.stock_item_id, { variantId: ev.target.value || null })}
                        className={`${inputCls} mt-2 text-xs ${!e?.variantId ? 'border-amber-400' : ''}`}>
                        <option value="">— Which product was quoted? —</option>
                        {variants.map(v => <option key={v.id} value={v.id}>{v.label}</option>)}
                      </select>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}

      {vendorId && (
        <div className="sticky bottom-0 z-20 -mx-1 rounded-t-xl border bg-white/95 dark:bg-slate-900/95 dark:border-slate-700 backdrop-blur px-4 py-3 shadow-[0_-4px_12px_rgba(0,0,0,0.06)]">
          <div className="flex items-center gap-3">
            <p className="flex-1 text-sm text-slate-600 dark:text-slate-300">
              {filled.length ? `${filled.length} price${filled.length > 1 ? 's' : ''} to save` : 'Type the prices they gave'}
              {missingVariant.length > 0 && <span className="ml-2 text-xs text-amber-700 dark:text-amber-400">· {missingVariant.length} need a product</span>}
            </p>
            <button type="button" onClick={saveAll} disabled={saving || !filled.length}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white disabled:opacity-50">
              {saving ? 'Saving…' : <><Save className="h-4 w-4" /> Save</>}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
