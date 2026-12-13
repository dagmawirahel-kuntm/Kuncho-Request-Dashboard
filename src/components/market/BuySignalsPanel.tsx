import { useMemo } from 'react'
import { useBuySignals, SIGNAL_HISTORY_DAYS, type BuySignal } from '@/hooks/useMarketLab'
import { formatDate } from '@/lib/utils'

const LABEL: Record<BuySignal, string> = { stock_up: 'Stock up', as_needed: 'Buy as needed', wait: 'Wait', not_enough: 'Not enough data' }
const TONE: Record<BuySignal, string> = {
  stock_up: 'text-red-700 dark:text-red-300',
  wait: 'text-emerald-700 dark:text-emerald-300',
  as_needed: 'text-slate-700 dark:text-slate-200',
  not_enough: 'text-slate-500 dark:text-slate-400',
}
const ORDER: Record<BuySignal, number> = { stock_up: 0, wait: 1, as_needed: 2, not_enough: 3 }

/**
 * Buy now or wait, for key items only, and only once an item has nine
 * months of prices. Until then it says so — and when the first will be ready.
 */
export function BuySignalsPanel() {
  const { data: rows = [], isLoading } = useBuySignals()
  const { ready, waiting } = useMemo(() => {
    const ready = rows.filter(r => r.signal !== 'not_enough').sort((a, b) => ORDER[a.signal] - ORDER[b.signal] || (b.change_pct ?? 0) - (a.change_pct ?? 0))
    const waiting = rows.filter(r => r.signal === 'not_enough' && r.prices >= 6).sort((a, b) => b.history_days - a.history_days)
    return { ready, waiting }
  }, [rows])

  return (
    <section className="min-w-0 border-t p-4 dark:border-slate-700 lg:border-l lg:border-t-0" aria-labelledby="signals-h">
      <h3 id="signals-h" className="text-sm font-semibold text-slate-800 dark:text-slate-100">Buy now or wait</h3>
      <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
        Key items, from the last 2 months against the 4 before, and the exchange rate for imported ones. Each item needs {Math.round(SIGNAL_HISTORY_DAYS / 30)} months of prices first.
      </p>

      {isLoading ? (
        <div className="mt-3 space-y-2">{[0, 1, 2].map(i => <div key={i} className="shimmer h-12 rounded-lg" />)}</div>
      ) : ready.length > 0 ? (
        <ul className="mt-3 space-y-2">
          {ready.slice(0, 8).map(r => (
            <li key={r.stock_item_id} className="flex items-center justify-between gap-3 rounded-lg border px-3 py-2 dark:border-slate-700">
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-100">{r.item_name}</p>
                <p className="text-[11px] text-slate-500 dark:text-slate-400">{r.origin ? `${r.origin === 'imported' ? 'Imported' : 'Local'} · ` : ''}{r.reason}</p>
              </div>
              <span className={`shrink-0 text-xs font-semibold ${TONE[r.signal]}`}>{LABEL[r.signal]}</span>
            </li>
          ))}
        </ul>
      ) : (
        <div className="mt-3 space-y-2">
          <p className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:bg-slate-900/40 dark:text-slate-300">
            No key item has enough history yet.
            {waiting[0] && <> The first should be ready around <b>{formatDate(waiting[0].ready_on)}</b>.</>}
          </p>
          {waiting.slice(0, 5).map(r => (
            <div key={r.stock_item_id}>
              <div className="flex justify-between gap-2 text-[11px]">
                <span className="truncate text-slate-700 dark:text-slate-200">{r.item_name}</span>
                <span className="shrink-0 tabular-nums text-slate-500">{r.history_days} of {SIGNAL_HISTORY_DAYS} days</span>
              </div>
              <div className="mt-0.5 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
                <div className="h-full rounded-full bg-slate-400 dark:bg-slate-500" style={{ width: `${Math.min(100, (r.history_days / SIGNAL_HISTORY_DAYS) * 100)}%` }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}
