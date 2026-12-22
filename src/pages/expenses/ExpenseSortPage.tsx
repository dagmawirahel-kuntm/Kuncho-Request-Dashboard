import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2 } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useAuth } from '@/contexts/AuthContext'
import { useToast } from '@/contexts/ToastContext'
import { ActionDialog } from '@/components/shared/ActionDialog'
import { formatCurrency, formatDate } from '@/lib/utils'
import { useTabParam } from '@/lib/useTabParam'
import type { MisfiledRow } from '@/lib/expenseRouting'

// Expenses in the wrong place (618): plain ones that are really someone's work,
// transport or personal money. Finance moves each; the code, amount, approval
// and payment stay.

type Tab = 'labour' | 'transport' | 'personal'
const TAB: Record<Tab, string> = { labour: "Someone's work", transport: 'Transport', personal: 'Personal' }
const MOVE: Record<Tab, { to: string; label: string }> = {
  labour: { to: 'labour', label: 'Move to labour' }, transport: { to: 'transport', label: 'Move to transport' }, personal: { to: 'owner', label: 'Move to Owner drawings' },
}
type Act = { row: MisfiledRow; what: 'plain' | 'ask' }

export default function ExpenseSortPage() {
  const { hasRole } = useAuth()
  const canMove = hasRole('admin', 'finance')
  const { toast } = useToast()
  const qc = useQueryClient()
  const [tab, setTab] = useTabParam<Tab>(['labour', 'transport', 'personal'], 'labour')
  const [act, setAct] = useState<Act | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const { data: rows = [], isLoading, error } = useQuery({
    queryKey: ['misfiled-expenses'],
    queryFn: async () => {
      const { data, error: e } = await supabase.rpc('expenses_in_wrong_place', { p_days: 180 })
      if (e) throw e
      return (data ?? []) as MisfiledRow[]
    },
  })
  const shown = rows.filter(r => r.kind === tab)
  const count = useMemo(() => ({ labour: 0, transport: 0, personal: 0, ...Object.fromEntries((['labour', 'transport', 'personal'] as Tab[]).map(k => [k, rows.filter(r => r.kind === k).length])) }), [rows])

  function refresh() {
    for (const k of ['misfiled-expenses', 'expenses', 'expense-approval-queue', 'expense-issues']) qc.invalidateQueries({ queryKey: [k] })
  }
  async function move(row: MisfiledRow, to: string, note?: string) {
    setBusy(row.id)
    const { data, error: e } = await supabase.rpc('expense_reroute', { p_expense: row.id, p_to: to, p_note: note ?? null })
    setBusy(null)
    if (e) { toast(e.message, 'error'); return false }
    toast((data as { asked_manager: boolean }).asked_manager ? `${row.code} moved. The project manager is asked which job it was for` : to === 'plain' ? `${row.code} stays where it is` : `${row.code} moved`, 'success')
    refresh()
    return true
  }
  async function confirm() {
    if (!act) return
    if (act.what === 'plain') { if (await move(act.row, 'plain', text.trim())) setAct(null); return }
    setBusy(act.row.id)
    const { error: e } = await supabase.rpc('ask_expense_question', { p_expense_id: act.row.id, p_question: text.trim() })
    setBusy(null)
    if (e) { toast(e.message, 'error'); return }
    toast('Asked. Their answer shows on the expense', 'success')
    setAct(null)
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-800 dark:text-slate-100">Expenses in the wrong place</h1>
        <p className="text-sm text-slate-500 dark:text-slate-400">Plain expenses from the last six months that read like someone's work, transport or personal money.</p>
        {!canMove && <p className="mt-1 text-xs text-amber-600">Finance moves these; you can see what is left.</p>}
      </div>

      <div className="flex gap-1 overflow-x-auto border-b dark:border-slate-700">
        {(['labour', 'transport', 'personal'] as Tab[]).map(k => (
          <button key={k} type="button" onClick={() => setTab(k)} className={`shrink-0 border-b-2 px-3 pb-2 text-sm font-medium ${tab === k ? 'border-brand text-brand' : 'border-transparent text-slate-500'}`}>
            {TAB[k]} <span className="ml-1 text-xs text-slate-400">{count[k]}</span>
          </button>
        ))}
      </div>

      {error ? <p className="text-sm text-red-600">{(error as Error).message}</p> : isLoading ? <p className="py-12 text-center text-sm text-slate-400">Loading…</p>
        : !shown.length ? <p className="flex items-center justify-center gap-2 py-12 text-sm text-slate-500"><CheckCircle2 className="h-4 w-4 text-emerald-500" /> Nothing here to sort.</p> : (
        <ul className="divide-y rounded-xl border bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
          {shown.map(r => {
            const notes = [
              r.twin ? <span key="t" className="text-violet-700 dark:text-violet-300">Same person, amount and words as {r.twin}. Compare the two</span> : null,
              r.unclear ? <span key="u" className="text-amber-700 dark:text-amber-400">Nobody can tell what this paid for</span> : null,
              r.kind === 'labour' && !r.worker ? <span key="w">{r.payee ?? 'The payee'} is not on our worker list</span> : null,
              r.kind === 'labour' && r.worker === 'tier_2_casual' ? <span key="c">On our casual list</span> : null,
            ].filter(Boolean)
            return (
              <li key={r.id} className="grid gap-x-4 gap-y-2 px-4 py-3 md:grid-cols-[minmax(0,1fr)_auto_auto] md:items-center">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800 dark:text-slate-100"><Link to={`/expenses/${r.id}`} className="hover:underline">“{(r.what ?? '').trim().replace(/\s+/g, ' ').slice(0, 90)}”</Link></p>
                  <p className="text-xs text-slate-500">{r.payee ?? 'No payee'} · {r.project ?? 'No project'} · {formatDate(r.date)}</p>
                  {notes.length > 0 && <p className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-slate-600 dark:text-slate-300">{notes}</p>}
                </div>
                <div className="flex items-baseline gap-2 md:block md:text-right">
                  <p className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(r.amount)}</p>
                  <p className="text-xs text-slate-500">{r.payment === 'paid' ? 'Paid' : r.payment === 'sent' ? 'Sent' : r.approval === 'finance_approved' ? 'Approved, not paid' : 'Waiting for approval'}</p>
                </div>
                {canMove && (
                  <div className="flex flex-wrap gap-2 md:justify-end">
                    <button type="button" disabled={busy === r.id} onClick={() => move(r, MOVE[r.kind].to)} className="rounded-md bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand/90 disabled:opacity-50">{busy === r.id ? 'Moving…' : MOVE[r.kind].label}</button>
                    {r.can_ask && (r.unclear || r.twin) && <button type="button" onClick={() => { setText(r.twin ? `Is this the same as ${r.twin}?` : 'What was this for?'); setAct({ row: r, what: 'ask' }) }} className="rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 dark:border-slate-600 dark:text-slate-300">Ask what it is</button>}
                    <button type="button" onClick={() => { setText(''); setAct({ row: r, what: 'plain' }) }} className="rounded-md px-2 py-1.5 text-xs font-medium text-slate-500 hover:underline">Leave it</button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}
      <p className="text-xs text-slate-500">Moving one keeps its code, amount, approval and payment. Only where it belongs changes, and who moved it is recorded. For work that isn't paid yet, the project manager is asked which job it was for.</p>

      {act && (
        <ActionDialog title={act.what === 'plain' ? 'Leave it as a plain expense' : `Ask about ${act.row.code}`} confirmLabel={act.what === 'plain' ? 'Leave it' : 'Ask'}
          description={act.what === 'plain' ? 'It drops off this list. Your reason stays on it.' : 'Whoever entered it gets the question.'}
          busy={busy === act.row.id} canConfirm={text.trim().length >= 5} onClose={() => setAct(null)} onConfirm={confirm}>
          <textarea rows={3} autoFocus className="w-full rounded-lg border px-3 py-2 text-sm dark:border-slate-600 dark:bg-slate-900" value={text} onChange={e => setText(e.target.value)} placeholder={act.what === 'plain' ? 'Why does it stay here?' : ''} aria-label={act.what === 'plain' ? 'Why does it stay here?' : 'Your question'} />
        </ActionDialog>
      )}
    </div>
  )
}
