import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { Info } from 'lucide-react'
import { useVendorScorecard, type VendorScoreRow } from '@/hooks/useMarketLab'
import { confidenceOf } from '@/lib/confidence'
import { ConfidenceChip } from '@/components/market/ConfidenceChip'
import { formatCurrencyCompact, formatCurrency } from '@/lib/utils'

type Sort = 'spend' | 'cheap' | 'dear'

const pct = (v: number) => `${Math.abs(v).toFixed(1)}%`

/**
 * Per vendor, last 12 months: where their prices sit against each item's
 * usual price (all vendors' prices for it), and whether a purchase cost
 * more than the same vendor's quote for the item in the 60 days before.
 */
export function VendorScorecard({ q }: { q: string }) {
  const { data: rows = [], isLoading } = useVendorScorecard()
  const [sort, setSort] = useState<Sort>('spend')
  const ql = q.trim().toLowerCase()
  const shown = useMemo(() => {
    const r = rows.filter(v => !ql || v.vendor_name.toLowerCase().includes(ql))
    const by: Record<Sort, (a: VendorScoreRow, b: VendorScoreRow) => number> = {
      spend: (a, b) => b.spend_365d - a.spend_365d,
      cheap: (a, b) => (a.vs_market_pct ?? 99) - (b.vs_market_pct ?? 99),
      dear: (a, b) => (b.vs_market_pct ?? -99) - (a.vs_market_pct ?? -99),
    }
    return r.sort(by[sort])
  }, [rows, ql, sort])
  const pairs = rows.reduce((s, r) => s + r.quote_pairs, 0)

  if (isLoading) return <p className="border-t py-12 text-center text-sm text-slate-400 dark:border-slate-700">Scoring vendors…</p>

  return (
    <div>
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 pb-3">
        <p className="flex items-start gap-1.5 text-xs text-slate-500 dark:text-slate-400">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>
            “Price vs usual” compares each of their prices with the item's usual price across all vendors (items with 3+ prices).
            “Paid vs quoted” compares a purchase with their own quote for the item in the 60 days before
            {pairs === 0 && ' — it fills in as quotes are logged and then bought'}.
          </span>
        </p>
        <label className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
          Sort
          <select value={sort} onChange={e => setSort(e.target.value as Sort)}
            className="rounded-md border px-2 py-1 text-xs dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100">
            <option value="spend">Most spent</option>
            <option value="cheap">Cheapest first</option>
            <option value="dear">Dearest first</option>
          </select>
        </label>
      </div>
      {shown.length === 0 ? (
        <p className="border-t py-12 text-center text-sm text-slate-400 dark:border-slate-700">{rows.length ? 'No vendors match.' : 'No vendor prices in the last 12 months.'}</p>
      ) : (
        <div className="overflow-x-auto border-t dark:border-slate-700">
          <table className="w-full min-w-[820px] text-sm">
            <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
              <tr>
                <th className="px-4 py-2 text-left font-medium">Vendor</th>
                <th className="px-2 py-2 text-right font-medium">Price vs usual</th>
                <th className="px-2 py-2 text-right font-medium">Paid vs quoted</th>
                <th className="px-2 py-2 text-right font-medium">Quotes · buys</th>
                <th className="px-2 py-2 text-right font-medium">Spent, 12 mo</th>
                <th className="px-4 py-2 text-left font-medium">Based on</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700">
              {shown.map(v => {
                const conf = confidenceOf(v.compared, 20, 5)
                return (
                  <tr key={v.vendor_id} className="hover:bg-slate-50 dark:hover:bg-slate-700/40">
                    <td className="px-4 py-2">
                      <Link to={`/vendors/${v.vendor_id}`} className="block max-w-[260px] truncate font-medium text-slate-700 hover:text-brand dark:text-slate-200">{v.vendor_name}</Link>
                      <span className="text-[11px] text-slate-400">{v.items} item{v.items === 1 ? '' : 's'}</span>
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums">
                      {v.vs_market_pct == null ? <span className="text-slate-300 dark:text-slate-600">—</span>
                        : Math.abs(v.vs_market_pct) < 1 ? <span className="text-slate-600 dark:text-slate-300">at usual</span>
                        : <span className={v.vs_market_pct < 0 ? 'font-semibold text-emerald-700 dark:text-emerald-400' : 'font-semibold text-red-600 dark:text-red-400'}>
                            {pct(v.vs_market_pct)} {v.vs_market_pct < 0 ? 'below' : 'above'}
                          </span>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums">
                      {v.paid_vs_quoted_pct == null ? <span className="text-slate-300 dark:text-slate-600">—</span>
                        : Math.abs(v.paid_vs_quoted_pct) < 1 ? <span className="text-slate-600 dark:text-slate-300">same</span>
                        : <span className={v.paid_vs_quoted_pct > 0 ? 'font-semibold text-red-600 dark:text-red-400' : 'text-emerald-700 dark:text-emerald-400'}>
                            {v.paid_vs_quoted_pct > 0 ? '+' : '−'}{pct(v.paid_vs_quoted_pct)} <span className="font-normal text-slate-400">· {v.quote_pairs}</span>
                          </span>}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums text-slate-600 dark:text-slate-300">{v.quotes} · {v.buys}</td>
                    <td className="whitespace-nowrap px-2 py-2 text-right text-xs tabular-nums text-slate-700 dark:text-slate-200" title={formatCurrency(v.spend_365d)}>
                      {v.spend_365d > 0 ? formatCurrencyCompact(v.spend_365d) : '—'}
                    </td>
                    <td className="px-4 py-2"><ConfidenceChip level={conf} detail={`${v.compared} price${v.compared === 1 ? '' : 's'}`} /></td>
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
