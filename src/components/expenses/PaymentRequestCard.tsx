import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useProjects } from '@/hooks/useLookups'
import { pickableForCost, type PickerProject } from '@/lib/buckets'
import { formatCurrency } from '@/lib/utils'
import { EXPENSE_TYPE_THEME } from '@/lib/expenseTypeTheme'
import { OVERHEAD, type ApprovalQueueRow } from '@/lib/expenseQuality'
import type { ExpenseQuestion } from '@/lib/approvals'
import { ProjectOrOverheadSelect } from '@/components/expenses/ExpenseFields'
import {
  STEPS, WHICH_PROJECT, isRejected, shortDay, stepDates, stepOf, waitedDays, waitsFor, type Need, type PaymentRequest,
} from '@/lib/paymentRequests'

/** Raised, approved, sent, paid: what is done, and how long the next has waited. */
function PaymentTracker({ r, now, late }: { r: PaymentRequest; now: number; late: boolean }) {
  const at = stepOf(r)
  const dates = stepDates(r)
  const rejected = isRejected(r)
  const days = waitedDays(r, now)
  return (
    <ol className="grid grid-cols-4">
      {STEPS.map((name, i) => {
        const done = i <= at
        const next = i === at + 1
        const label = rejected && i === 1 ? 'Not approved' : i === 3 && r.payment_state === 'advance' ? 'Paid ahead' : name
        const when = done ? shortDay(dates[i], now)
          : next && !rejected ? (days == null ? 'waiting' : days === 0 ? 'since today' : `waiting ${days} day${days === 1 ? '' : 's'}`) : ''
        return (
          <li key={name} className="relative flex flex-col items-center px-0.5 text-center">
            {i > 0 && <span aria-hidden className={`absolute right-1/2 top-[9px] h-0.5 w-full ${done ? 'bg-green-700 dark:bg-green-500' : 'bg-slate-200 dark:bg-slate-600'}`} />}
            <span className={`relative z-10 flex h-5 w-5 items-center justify-center rounded-full border-2 ${
              rejected && i === 1 ? 'border-red-600 bg-red-600 text-white'
                : done ? 'border-green-700 bg-green-700 text-white dark:border-green-500 dark:bg-green-600'
                : next && !rejected ? 'border-blue-700 bg-white dark:border-blue-400 dark:bg-slate-800'
                : 'border-slate-300 bg-white dark:border-slate-600 dark:bg-slate-800'}`}>
              {rejected && i === 1 ? <X className="h-3 w-3" strokeWidth={3} /> : done && <Check className="h-3 w-3" strokeWidth={3} />}
            </span>
            <span className={`mt-1 text-xs font-semibold ${
              rejected && i === 1 ? 'text-red-700 dark:text-red-400'
                : done ? 'text-green-800 dark:text-green-400'
                : next && !rejected ? 'text-blue-800 dark:text-blue-300' : 'text-slate-500 dark:text-slate-400'}`}>{label}</span>
            <span className={`text-[11px] leading-tight ${next && late ? 'font-medium text-red-700 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>{when}</span>
          </li>
        )
      })}
    </ol>
  )
}

export interface CardContext {
  need: Need
  issues?: ApprovalQueueRow['issues']
  question?: ExpenseQuestion
  ownerName?: string | null
  requester?: string | null
  mine: boolean
}

export function PaymentRequestCard({ r, x, now, suggested, canPlace }: {
  r: PaymentRequest
  x: CardContext
  now: number
  /** Projects this person used lately, offered as one-tap buttons. */
  suggested: string[]
  /** Whether this person may set the project (the requester, finance and the like). */
  canPlace: boolean
}) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: projects = [] } = useProjects()
  const [busy, setBusy] = useState(false)
  const [answer, setAnswer] = useState('')

  const choices = useMemo(() => {
    const byId = new Map((projects as PickerProject[]).map(p => [p.id, p]))
    return suggested.map(id => byId.get(id)).filter((p): p is PickerProject => !!p && pickableForCost(p)).slice(0, 3)
  }, [projects, suggested])

  function refresh() {
    for (const k of ['expenses', 'expense-approval-queue', 'approval-context', 'costs-needing-project', 'expense-issues']) {
      void qc.invalidateQueries({ queryKey: [k] })
    }
  }

  async function place(choice: string | null) {
    if (!choice || busy) return
    const overhead = choice === OVERHEAD
    setBusy(true)
    const { error } = await supabase.rpc('assign_cost_project', { p_kind: 'expense', p_id: r.id, p_project: overhead ? null : choice, p_overhead: overhead })
    // Finance asked just this, so picking the project is the answer.
    const q = x.question
    if (!error && q && !q.answered_at && q.question === WHICH_PROJECT) {
      const name = overhead ? 'Company overhead' : (projects as PickerProject[]).find(p => p.id === choice)?.project_name
      const { error: e2 } = await supabase.rpc('answer_expense_question', { p_question_id: q.id, p_answer: name ?? 'Project picked' })
      if (e2) toast(e2.message, 'error')
    }
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast(x.issues?.includes('no_ledger') ? 'Project added. Finance picks the ledger, then can approve it.' : 'Project added. Finance can approve it now.', 'success')
    refresh()
  }

  async function send() {
    if (!answer.trim() || !x.question || busy) return
    setBusy(true)
    const { error } = await supabase.rpc('answer_expense_question', { p_question_id: x.question.id, p_answer: answer.trim() })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Your answer is with finance', 'success')
    setAnswer('')
    refresh()
  }

  const rejected = isRejected(r)
  const at = stepOf(r)
  const alert = !!x.need && (x.mine || x.need === 'project')
  const late = (waitedDays(r, now) ?? 0) >= 15
  const payee = r.vendors?.vendor_name ?? r.vendors_name
  const noProject = !r.project_id && !r.is_overhead
  const noteCls = rejected ? 'bg-red-50 text-red-800 dark:bg-red-900/20 dark:text-red-300'
    : alert ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-200'
    : at === 3 ? 'bg-green-50 text-green-800 dark:bg-green-900/20 dark:text-green-300'
    : 'bg-slate-100 text-slate-700 dark:bg-slate-700/50 dark:text-slate-200'

  return (
    <article className={`rounded-xl border bg-white p-4 dark:bg-slate-800 ${alert ? 'border-amber-300 dark:border-amber-700' : 'dark:border-slate-700'}`}>
      <div className="grid gap-x-6 gap-y-3 lg:grid-cols-[minmax(0,1fr)_440px_auto] lg:items-start">
        <div className="min-w-0">
          <div className="flex items-start justify-between gap-3">
            <Link to={`/expenses/${r.id}`} className="line-clamp-2 min-w-0 text-[15px] font-semibold text-slate-900 hover:text-brand hover:underline dark:text-slate-100">
              {r.item_service_description?.trim() || r.expense_code || 'Payment request'}
            </Link>
            <span className="shrink-0 text-[15px] font-bold tabular-nums text-slate-900 dark:text-slate-100 lg:hidden">{formatCurrency(r.amount_etb)}</span>
          </div>
          <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
            {r.projects?.project_name ?? (r.expense_type === 'cpo_bond' ? r.project_name ?? 'CPO' : r.is_overhead ? 'Company overhead' : noProject && (x.need === 'project' || !r.bundle)
              ? <span className="font-medium text-amber-700 dark:text-amber-400">No project</span> : 'Projects on the order')}
            {payee ? ` · ${payee}` : ''}
            {!x.mine && ` · ${x.requester ?? EXPENSE_TYPE_THEME[r.expense_type ?? 'general']?.label ?? 'Expense'}`}
          </p>
          <p className="mt-0.5 font-mono text-[11px] text-slate-500 dark:text-slate-400">{[r.expense_code, r.bundle?.bundle_code].filter(Boolean).join(' · ')}</p>
        </div>
        <PaymentTracker r={r} now={now} late={late} />
        <Link to={`/expenses/${r.id}`} className="hidden w-40 items-center justify-end gap-1 text-right text-[15px] font-bold tabular-nums text-slate-900 hover:text-brand dark:text-slate-100 lg:flex">
          {formatCurrency(r.amount_etb)} <ChevronRight className="h-4 w-4 shrink-0 text-slate-400" />
        </Link>
      </div>

      <div className={`mt-3 rounded-lg px-3 py-2 text-sm ${noteCls}`}>
        <p>{waitsFor(r, now, x)}</p>
        {x.need === 'project' && canPlace && (
          <div className="mt-2 flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
              {choices.map(p => (
                <button key={p.id} type="button" disabled={busy} onClick={() => place(p.id)} title={p.project_name ?? undefined}
                  className="min-h-10 truncate rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:border-amber-500 disabled:opacity-50 dark:border-amber-700 dark:bg-slate-800 dark:text-slate-100 sm:max-w-52">
                  {p.project_name}
                </button>
              ))}
              <button type="button" disabled={busy} onClick={() => place(OVERHEAD)}
                className="min-h-10 rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-800 hover:border-amber-500 disabled:opacity-50 dark:border-amber-700 dark:bg-slate-800 dark:text-slate-100">
                Overhead
              </button>
            </div>
            <div className="text-slate-800 dark:text-slate-100 sm:w-64">
              <ProjectOrOverheadSelect value={null} onChange={place} disabled={busy} placeholder="Another project…" />
            </div>
          </div>
        )}
        {x.need === 'answer' && x.mine && (
          <div className="mt-2 flex flex-col gap-2 sm:flex-row">
            <input value={answer} onChange={e => setAnswer(e.target.value)} aria-label="Your answer to finance" placeholder="Your answer"
              onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); void send() } }}
              className="min-h-10 min-w-0 flex-1 rounded-lg border border-amber-300 bg-white px-3 text-sm text-slate-900 outline-none focus:ring-2 focus:ring-amber-400 dark:border-amber-700 dark:bg-slate-800 dark:text-slate-100" />
            <button type="button" disabled={busy || !answer.trim()} onClick={send}
              className="min-h-10 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900">Send</button>
          </div>
        )}
      </div>
    </article>
  )
}
