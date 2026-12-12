import { useState } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight, Check, Zap } from 'lucide-react'
import { useToast } from '@/contexts/ToastContext'
import { useOrderLineChecks, useCheckOrderLine, usePriceJumps, type OrderLineCheckRow } from '@/hooks/useMarketPrices'
import { formatCurrency, formatDateGC } from '@/lib/utils'

const qty = (n: number | null) => (n == null ? '—' : Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 }))

/**
 * What to tidy before trusting the numbers: prices that jumped more than 50%
 * from the one before (sorted in Item Variants), and bought order lines whose
 * requested quantity is far from what was bought — the curtain line once asked
 * for 557,895 of something bought as 85.83 m².
 */
export function DataChecksTab({ canEdit }: { canEdit: boolean }) {
  const { data: jumps = [], isLoading: jumpsLoading } = usePriceJumps()
  const { data: lines = [], isLoading: linesLoading } = useOrderLineChecks()

  return (
    <div className="space-y-6 border-t p-4 dark:border-slate-700">
      <section>
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Prices that jumped more than 50% ({jumpsLoading ? '…' : jumps.length})</h3>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">Usually a unit slip (a roll priced as a metre, a pack as a piece). They're held out of rises, drops, vendor comparisons and the index until someone keeps or leaves them out.</p>
          </div>
          {canEdit && jumps.length > 0 && (
            <Link to="/procurement/item-variants" className="inline-flex shrink-0 items-center gap-1 rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand/90">
              Check them in Item Variants <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          )}
        </div>
        {jumps.length > 0 && (
          <ul className="mt-2 divide-y rounded-lg border dark:divide-slate-700 dark:border-slate-700">
            {jumps.slice(0, 8).map(j => (
              <li key={j.price_id} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 text-sm">
                <Zap className={`h-3.5 w-3.5 shrink-0 ${(j.jump_pct ?? 0) > 0 ? 'text-red-500' : 'text-emerald-500'}`} />
                <span className="min-w-0 flex-1 truncate font-medium text-slate-700 dark:text-slate-200">{j.item_name}</span>
                <span className="text-xs tabular-nums text-slate-500">{formatCurrency(j.previous_price)} → <b className="text-slate-700 dark:text-slate-200">{formatCurrency(j.unit_price)}</b> per {j.unit}</span>
                <span className={`w-16 text-right text-xs font-semibold tabular-nums ${(j.jump_pct ?? 0) > 0 ? 'text-red-600 dark:text-red-400' : 'text-emerald-600 dark:text-emerald-400'}`}>
                  {(j.jump_pct ?? 0) > 0 ? '+' : ''}{Number(j.jump_pct ?? 0).toFixed(0)}%
                </span>
                <span className="w-full pl-6 text-[11px] text-slate-400 sm:w-auto sm:pl-0">{j.vendor_name ?? '—'} · {formatDateGC(j.sourced_at)}</span>
              </li>
            ))}
            {jumps.length > 8 && <li className="px-3 py-2 text-xs text-slate-400">…and {jumps.length - 8} more</li>}
          </ul>
        )}
      </section>

      <section>
        <h3 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Order lines: asked for vs bought ({linesLoading ? '…' : lines.length})</h3>
        <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
          The requested quantity is five times or more away from what was bought, or missing. Market prices use what was bought, but reports that read the request get it wrong.
          {canEdit ? ' Put the bought quantity on the request, or mark it right.' : ''}
        </p>
        {linesLoading ? <p className="py-6 text-center text-sm text-slate-400">Loading…</p>
          : lines.length === 0 ? <p className="mt-2 rounded-lg border py-6 text-center text-sm text-slate-400 dark:border-slate-700">Nothing to check.</p>
          : (
            <div className="mt-2 overflow-x-auto rounded-lg border dark:border-slate-700">
              <table className="w-full min-w-[760px] text-sm">
                <thead className="bg-slate-50 text-xs text-slate-500 dark:bg-slate-900/40">
                  <tr>
                    <th className="px-3 py-2 text-left font-medium">Line</th>
                    <th className="px-2 py-2 text-right font-medium">Asked for</th>
                    <th className="px-2 py-2 text-right font-medium">Bought</th>
                    <th className="px-2 py-2 text-right font-medium">Bought for</th>
                    {canEdit && <th className="px-3 py-2" />}
                  </tr>
                </thead>
                <tbody className="divide-y dark:divide-slate-700">
                  {lines.map(l => <LineRow key={l.order_item_id} l={l} canEdit={canEdit} />)}
                </tbody>
              </table>
            </div>
          )}
      </section>
    </div>
  )
}

function LineRow({ l, canEdit }: { l: OrderLineCheckRow; canEdit: boolean }) {
  const { toast } = useToast()
  const check = useCheckOrderLine()
  const [busy, setBusy] = useState(false)
  async function act(quantity: number | null) {
    setBusy(true)
    try {
      await check.mutateAsync({ order_item_id: l.order_item_id, quantity })
      toast(quantity == null ? 'Marked right' : `Request now says ${qty(quantity)}`, 'success')
    } catch (e) { toast((e as Error).message, 'error') } finally { setBusy(false) }
  }
  return (
    <tr>
      <td className="px-3 py-2">
        <Link to={`/purchase-requests/${l.order_id}`} className="block max-w-[280px] truncate font-medium text-slate-700 hover:text-brand dark:text-slate-200">{l.item_name ?? '—'}</Link>
        <span className="block max-w-[280px] truncate text-[11px] text-slate-400">{[l.request_code ?? l.order_name, l.bundle_code, formatDateGC(l.bought_at)].filter(Boolean).join(' · ')}</span>
      </td>
      <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">
        <span className={l.reason === 'missing' ? 'text-slate-400' : 'font-semibold text-amber-700 dark:text-amber-400'}>{l.reason === 'missing' ? 'not given' : qty(l.requested_qty)}</span>
        <span className="block text-[10px] text-slate-400">{l.unit ?? ''}{l.requested_amount != null ? ` · ${formatCurrency(l.requested_amount)}` : ''}</span>
      </td>
      <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-slate-700 dark:text-slate-200">{qty(l.bought_qty)}<span className="block text-[10px] text-slate-400">at {formatCurrency(l.unit_price)}</span></td>
      <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums text-slate-700 dark:text-slate-200">{formatCurrency(l.bought_amount)}</td>
      {canEdit && (
        <td className="whitespace-nowrap px-3 py-2 text-right">
          <button disabled={busy} onClick={() => act(l.bought_qty)} title="Set the requested quantity to what was bought"
            className="mr-1.5 inline-flex items-center gap-1 rounded-md bg-brand px-2 py-1 text-xs font-semibold text-white hover:bg-brand/90 disabled:opacity-40">
            <Check className="h-3 w-3" /> Use {qty(l.bought_qty)}
          </button>
          <button disabled={busy} onClick={() => act(null)} title="The request is right as it is"
            className="rounded-md border px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-40 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
            It's right
          </button>
        </td>
      )}
    </tr>
  )
}
