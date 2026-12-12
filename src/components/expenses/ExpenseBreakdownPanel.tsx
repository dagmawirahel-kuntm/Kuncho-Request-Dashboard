import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, Split, Trash2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useCategories } from '@/hooks/useLookups'
import { formatCurrency } from '@/lib/utils'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { DECIDED_BY, useExpenseInside } from '@/lib/expenseSplit'

const VAGUE = ['Multiple', 'Inventory', 'PETTY']
const fieldCls = 'w-full rounded-md border px-2.5 py-1.5 text-sm outline-none focus:ring-2 focus:ring-brand dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100'

/**
 * What a mixed expense is made of (598): its share of each category, the
 * purchase order lines behind it and where each line's category came from,
 * and — for finance — a split by hand when there are no lines to go by.
 */
export function ExpenseBreakdownPanel({ expenseId, amount, categoryName, canSplit }: {
  expenseId: string
  amount: number
  categoryName: string | null
  canSplit: boolean
}) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const mixed = !!categoryName && VAGUE.includes(categoryName)
  const { data, isLoading } = useExpenseInside(expenseId)
  const { data: categories = [] } = useCategories()
  const options = useMemo(() => (categories as { id: string; category_name: string }[])
    .filter(c => !VAGUE.includes(c.category_name)).map(c => ({ id: c.id, label: c.category_name })), [categories])
  const [editing, setEditing] = useState(false)
  const [rows, setRows] = useState<{ category_id: string | null; amount: string; note: string }[]>([])
  const [busy, setBusy] = useState(false)

  // Opened from Fix records ("break it down"): scroll here once loaded.
  useEffect(() => {
    if (!isLoading && window.location.hash === '#inside') document.getElementById('inside')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }, [isLoading])

  const byHand = data?.by_hand ?? []
  const lines = data?.lines ?? []
  const split = data?.split ?? []
  // Nothing to show for an ordinary single-category expense.
  if (!mixed && byHand.length === 0) return null
  if (isLoading) return null

  const unsorted = lines.filter(l => !l.category_id && l.total > 0)
  const entered = rows.reduce((s, r) => s + (Number(r.amount) || 0), 0)
  const left = Math.round((amount - entered) * 100) / 100

  function startEditing() {
    setRows(byHand.length
      ? byHand.map(b => ({ category_id: b.category_id, amount: String(b.amount), note: b.note ?? '' }))
      : split.filter(s => s.category_id).map(s => ({ category_id: s.category_id, amount: String(s.amount), note: '' })).concat(split.some(s => s.category_id) ? [] : [{ category_id: null, amount: String(amount), note: '' }]))
    setEditing(true)
  }
  async function save(lines: { category_id: string | null; amount: number; note: string }[]) {
    setBusy(true)
    const { error } = await supabase.rpc('set_expense_category_split', { p_expense: expenseId, p_lines: lines })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(lines.length ? 'Broken down' : 'Back to the purchase order lines', 'success')
    setEditing(false)
    for (const k of ['expense-inside', 'expense-category-split', 'expense-issues', 'project-spending']) qc.invalidateQueries({ queryKey: [k] })
  }

  return (
    <section id="inside" className="overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3.5 dark:border-slate-700">
        <div>
          <h2 className="text-sm font-bold text-slate-800 dark:text-slate-100">What's inside</h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {byHand.length ? 'Broken down by finance.' : lines.length ? 'Shared out by the purchase order lines, by value.' : 'Filed under one mixed category, with no lines to go by.'}
            {' '}Reports by category use this; the ledger posts each received line to its own account.
          </p>
        </div>
        {canSplit && !editing && (
          <button onClick={startEditing} className="inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-200 dark:hover:bg-slate-700">
            <Split className="h-3.5 w-3.5" /> {byHand.length ? 'Change the split' : 'Split by hand'}
          </button>
        )}
      </header>

      {!editing && (
        <div className="space-y-3 px-5 py-4">
          {split.length > 0 && (
            <ul className="space-y-1.5">
              {split.map((s, i) => {
                const pct = amount ? (s.amount / amount) * 100 : 0
                return (
                  <li key={`${s.category_id ?? 'none'}-${i}`} className="text-sm">
                    <div className="flex justify-between gap-3">
                      <span className={s.category_id ? 'text-slate-700 dark:text-slate-200' : 'font-medium text-amber-700 dark:text-amber-400'}>
                        {s.category ?? (s.source === 'po_lines' ? 'Not sorted yet' : 'Uncategorized')}
                      </span>
                      <span className="tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(s.amount)} <span className="text-xs text-slate-400">{pct.toFixed(0)}%</span></span>
                    </div>
                    <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-700">
                      <div className={`h-full rounded-full ${s.category_id ? 'bg-brand' : 'bg-amber-400'}`} style={{ width: `${Math.max(pct, 1)}%` }} />
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
          {split.length === 1 && split[0].source === 'mixed' && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              Nothing says what this was made of.{canSplit ? ' Split it by hand from the receipt or the description.' : ' Finance can split it by hand.'}
            </p>
          )}
          {unsorted.length > 0 && !byHand.length && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
              {unsorted.length} line{unsorted.length === 1 ? ' has' : 's have'} no category ({unsorted.map(l => l.item ?? 'unnamed item').slice(0, 3).join(', ')}{unsorted.length > 3 ? '…' : ''}).
              {' '}Set the item's ledger on <Link to="/finance/item-ledgers" className="font-medium underline">Item ledgers</Link> and every receipt of it follows{canSplit ? ', or split this one by hand' : ''}.
            </p>
          )}
          {lines.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-xs font-medium text-brand">The {lines.length} purchase order line{lines.length === 1 ? '' : 's'}</summary>
              <div className="mt-2 overflow-x-auto">
                <table className="w-full min-w-[520px] text-xs">
                  <thead className="text-left uppercase tracking-wide text-slate-500">
                    <tr className="border-b dark:border-slate-700"><th className="py-1.5 pr-2">Item</th><th className="py-1.5 pr-2 text-right">Qty × price</th><th className="py-1.5 pr-2 text-right">Line</th><th className="py-1.5">Category</th></tr>
                  </thead>
                  <tbody className="divide-y dark:divide-slate-700/60">
                    {lines.map((l, i) => (
                      <tr key={i}>
                        <td className="py-1.5 pr-2 text-slate-700 dark:text-slate-200">{l.item ?? '—'}</td>
                        <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums text-slate-500">{l.quantity ?? '—'}{l.unit ? ` ${l.unit}` : ''} × {l.unit_price != null ? formatCurrency(l.unit_price) : '—'}</td>
                        <td className="whitespace-nowrap py-1.5 pr-2 text-right tabular-nums">{formatCurrency(l.total)}</td>
                        <td className="py-1.5">
                          {l.category ? <>{l.category} <span className="text-slate-400">· from {DECIDED_BY[l.decided_by ?? ''] ?? '—'}</span></> : <span className="font-medium text-amber-700 dark:text-amber-400">Not sorted yet</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          )}
        </div>
      )}

      {editing && (
        <div className="space-y-2 px-5 py-4">
          {rows.map((r, i) => (
            <div key={i} className="grid grid-cols-[minmax(0,1fr)_120px_32px] gap-2 sm:grid-cols-[minmax(0,1fr)_140px_minmax(0,1fr)_32px]">
              <SearchableSelect value={r.category_id} onChange={id => setRows(rs => rs.map((x, j) => (j === i ? { ...x, category_id: id } : x)))} options={options} placeholder="Category…" />
              <input type="number" step="0.01" inputMode="decimal" aria-label="Amount" className={`${fieldCls} text-right tabular-nums`} value={r.amount}
                onChange={e => setRows(rs => rs.map((x, j) => (j === i ? { ...x, amount: e.target.value } : x)))} />
              <input aria-label="Note" placeholder="What was it (optional)" className={`${fieldCls} hidden sm:block`} value={r.note}
                onChange={e => setRows(rs => rs.map((x, j) => (j === i ? { ...x, note: e.target.value } : x)))} />
              <button onClick={() => setRows(rs => rs.filter((_, j) => j !== i))} aria-label="Remove line" className="rounded p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 dark:hover:bg-red-900/20"><Trash2 className="h-4 w-4" /></button>
            </div>
          ))}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <button onClick={() => setRows(rs => [...rs, { category_id: null, amount: left > 0 ? String(left) : '', note: '' }])}
              className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline"><Plus className="h-3.5 w-3.5" /> Add a line</button>
            <span className={`text-xs tabular-nums ${Math.abs(left) <= 1 ? 'text-emerald-700 dark:text-emerald-400' : 'text-amber-700 dark:text-amber-400'}`}>
              {Math.abs(left) <= 1 ? 'Adds up to the expense' : left > 0 ? `${formatCurrency(left)} still to place` : `${formatCurrency(-left)} too much`}
            </span>
          </div>
          <div className="flex flex-wrap gap-2 pt-2">
            <button disabled={busy || Math.abs(left) > 1 || rows.some(r => !r.category_id || !(Number(r.amount) > 0))}
              onClick={() => save(rows.map(r => ({ category_id: r.category_id, amount: Number(r.amount), note: r.note })))}
              className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white hover:bg-brand/90 disabled:opacity-50">{busy ? 'Saving…' : 'Save the split'}</button>
            <button onClick={() => setEditing(false)} className="rounded-lg px-3 py-2 text-sm text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-700">Cancel</button>
            {byHand.length > 0 && (
              <button disabled={busy} onClick={() => save([])} className="ml-auto rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20">
                {lines.length ? 'Remove — go back to the PO lines' : 'Remove the split'}
              </button>
            )}
          </div>
        </div>
      )}
    </section>
  )
}
