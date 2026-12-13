import { useMemo, useState } from 'react'
import { Store, Info } from 'lucide-react'
import { useVendorCompare, type VendorCompareRow } from '@/hooks/useMarketPrices'
import { formatCurrency, formatCurrencyCompact, formatDateGC } from '@/lib/utils'
import { VendorScorecard } from '@/components/market/VendorScorecard'

/**
 * Items bought from two or more vendors in the last 6 months. Each buy is
 * compared with the cheapest price another vendor gave us for the same item
 * (and variant) within 45 days of it; what we paid over that adds up into
 * "paid over the cheapest". The cheapest vendor's latest price sits next to
 * the price we last paid, so the next order can go to them.
 */
export function VendorCompareTab({ q, onOpen }: { q: string; onOpen: (r: VendorCompareRow) => void }) {
  const { data: rows = [], isLoading } = useVendorCompare()
  const ql = q.trim().toLowerCase()
  const shown = useMemo(() => rows.filter(r => !ql
    || `${r.item_name} ${r.item_code ?? ''} ${r.variant_label ?? ''} ${r.last_vendor_name ?? ''} ${r.best_vendor_name ?? ''}`.toLowerCase().includes(ql)), [rows, ql])
  const total = rows.reduce((s, r) => s + r.overpaid_180d, 0)
  const spend = rows.reduce((s, r) => s + r.spend_180d, 0)
  const notCheapest = rows.filter(r => r.last_vendor_id !== r.best_vendor_id && (r.gap_pct ?? 0) >= 2).length
  const [view, setView] = useState<'items' | 'vendors'>('items')

  const switcher = (
    <div className="flex gap-1.5 px-4 pt-4" role="group" aria-label="View">
      {([['items', 'Items: where we overpaid'], ['vendors', 'Vendor scorecard']] as const).map(([id, label]) => (
        <button key={id} type="button" onClick={() => setView(id)} aria-pressed={view === id}
          className={`rounded-full border px-3 py-1 text-xs transition-colors ${view === id ? 'border-brand bg-brand text-white' : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100 dark:border-slate-600 dark:bg-slate-700 dark:text-slate-300'}`}>
          {label}
        </button>
      ))}
    </div>
  )

  if (view === 'vendors') return <div className="border-t dark:border-slate-700">{switcher}<div className="pt-3"><VendorScorecard q={q} /></div></div>
  if (isLoading) return <p className="border-t py-12 text-center text-sm text-slate-400 dark:border-slate-700">Comparing vendors…</p>

  return (
    <div className="border-t dark:border-slate-700">
      {switcher}
      <div className="grid grid-cols-1 gap-3 p-4 sm:grid-cols-3">
        <Figure label="Paid over the cheapest vendor" value={formatCurrencyCompact(total)}
          sub={spend > 0 ? `${((total / spend) * 100).toFixed(1)}% of ${formatCurrencyCompact(spend)} spent on these items, 6 months` : '6 months'} tone="amber" />
        <Figure label="Items bought from 2+ vendors" value={String(rows.length)} sub="same item and variant, 6 months" />
        <Figure label="Last bought above the cheapest" value={String(notCheapest)} sub="the next order could go elsewhere" />
      </div>
      <p className="flex items-start gap-1.5 px-4 pb-3 text-xs text-slate-500 dark:text-slate-400">
        <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
        Each purchase is compared with the cheapest price another vendor gave us for the same item within 45 days of it. Prices still waiting for a check (big jumps, unusual prices) are left out.
      </p>
      {shown.length === 0 ? (
        <p className="border-t py-12 text-center text-sm text-slate-400 dark:border-slate-700">{rows.length ? 'No items match.' : 'No item has been bought from two vendors in the last 6 months.'}</p>
      ) : (
        <div className="overflow-x-auto border-t dark:border-slate-700">
          <table className="w-full min-w-[860px] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Item</th>
                <th className="px-2 py-2 text-right font-medium">Last paid</th>
                <th className="px-2 py-2 text-right font-medium">Cheapest vendor's latest</th>
                <th className="px-2 py-2 text-right font-medium">Gap</th>
                <th className="px-2 py-2 text-right font-medium" title="What each buy cost over the cheapest other vendor's price within 45 days of it">Paid over cheapest</th>
                <th className="px-4 py-2 text-right font-medium">Buys · vendors</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700">
              {shown.map(r => {
                const same = r.last_vendor_id === r.best_vendor_id
                return (
                  <tr key={`${r.stock_item_id}|${r.variant_id ?? '-'}`} onClick={() => onOpen(r)} className="cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-700/40">
                    <td className="px-4 py-2">
                      <div className="max-w-[260px] truncate font-medium text-slate-700 dark:text-slate-200">{r.item_name}</div>
                      <div className="max-w-[260px] truncate text-[11px] text-slate-400">{[r.variant_label, r.item_code, r.sub_category_name].filter(Boolean).join(' · ')}</div>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right">
                      <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(r.last_price)}</span>
                      <span className="block max-w-[180px] truncate text-[10px] text-slate-400">{r.last_vendor_name ?? '—'} · {formatDateGC(r.last_at)}</span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right">
                      {same ? (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-600 dark:text-emerald-400"><Store className="h-3.5 w-3.5" /> Same vendor</span>
                      ) : (
                        <>
                          <span className="font-semibold tabular-nums text-emerald-700 dark:text-emerald-400">{formatCurrency(r.best_price)}</span>
                          <span className="block max-w-[180px] truncate text-[10px] text-slate-400">{r.best_vendor_name ?? '—'} · {formatDateGC(r.best_at)}</span>
                        </>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums">
                      {same || r.gap_pct == null || r.gap_pct < 0.5 ? <span className="text-slate-300 dark:text-slate-600">—</span>
                        : <span className={r.gap_pct >= 10 ? 'font-semibold text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-400'}>+{r.gap_pct.toFixed(1)}%</span>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right">
                      {r.overpaid_180d >= 1 ? (
                        <>
                          <span className="font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(r.overpaid_180d)}</span>
                          <span className="block text-[10px] text-slate-400">on {r.buys_over} of {r.buys} buys</span>
                        </>
                      ) : <span className="text-xs text-slate-300 dark:text-slate-600">—</span>}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-right text-xs tabular-nums text-slate-600 dark:text-slate-300">{r.buys} · {r.vendors}</td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function Figure({ label, value, sub, tone }: { label: string; value: string; sub: string; tone?: 'amber' }) {
  return (
    <div className="rounded-lg bg-slate-50 px-3 py-2.5 dark:bg-slate-900/40">
      <p className="text-[11px] font-medium uppercase tracking-wide text-slate-500 dark:text-slate-400">{label}</p>
      <p className={`text-lg font-bold tabular-nums ${tone === 'amber' ? 'text-amber-600 dark:text-amber-400' : 'text-slate-900 dark:text-slate-50'}`}>{value}</p>
      <p className="truncate text-[11px] text-slate-400">{sub}</p>
    </div>
  )
}
