import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HardHat, Plane, Shuffle } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { formatDate } from '@/lib/utils'
import { UNITS } from '@/lib/workOrders'
import { FormattedNumberInput } from '@/components/shared/FormattedNumberInput'
import { JobChoice } from './JobChoice'
import { Ask, fieldCls } from './FormBits'
import { jobPayload, jobProblem, NO_JOB, qtyText, useExpenseWork, useWorkPayJobs, workTerms, type JobAnswer } from '@/lib/expenseRouting'
import type { Expense } from '@/types/database'

const card = 'rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800'

/** What a payment for work, a ticket or a moved expense is tied to (618). */
export function ExpenseWorkCard({ expense }: { expense: Pick<Expense, 'id' | 'project_id' | 'approval_status' | 'payment_state'> & { plain_reason?: string | null } }) {
  const { data: w } = useExpenseWork(expense.id)
  const { data: jobs } = useWorkPayJobs(w && !w.work_order_id && expense.payment_state !== 'paid' ? expense.project_id ?? null : null)
  const { data: travel } = useQuery({
    queryKey: ['expense-travel', expense.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('expense_travel').select('*').eq('expense_id', expense.id).maybeSingle()
      if (error) throw error
      return data as { travellers: string; from_place: string | null; to_place: string | null; leaves_on: string | null; returns_on: string | null; ticket_no: string | null; purpose: string | null } | null
    },
  })
  const { data: moves = [] } = useQuery({
    queryKey: ['expense-moves', expense.id],
    queryFn: async () => {
      const { data, error } = await supabase.from('expense_moves').select('id, moved_to, note, moved_by_name, moved_at').eq('expense_id', expense.id).order('moved_at', { ascending: false })
      if (error) throw error
      return (data ?? []) as { id: string; moved_to: string; note: string | null; moved_by_name: string | null; moved_at: string }[]
    },
  })
  const terms = w ? workTerms(w) : null
  const needsJob = !!w && !w.work_order_id && !!jobs && !jobs.internal

  return (
    <>
      {w && (
        <section className={card}>
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"><HardHat className="h-4 w-4" /> The work</h2>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Fact k="What was done">{w.work ?? 'Not written'}</Fact>
            <Fact k="Who did it">{w.worker_name ?? 'Not written'}</Fact>
            {w.work_order_id && w.work_orders && (
              <Fact k="Work order"><Link to={`/work-orders/${w.work_order_id}`} className="font-medium text-brand hover:underline">{w.work_orders.code} {w.work_orders.title ?? ''}</Link>
                {w.work_order_items ? <span className="block text-xs text-slate-500">{w.work_order_items.description}</span> : null}{w.job_made ? <span className="block text-xs text-slate-500">Made with this payment</span> : null}</Fact>
            )}
            {terms && <Fact k="Price agreed">{terms}{w.from_date ? <span className="block text-xs text-slate-500">{formatDate(w.from_date)}{w.to_date && w.to_date !== w.from_date ? ` to ${formatDate(w.to_date)}` : ''}</span> : null}</Fact>}
          </dl>
          {w.raised_from != null && <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-900/10 dark:text-amber-200">The part had {qtyText(w.raised_from)} {w.unit ?? ''} and was raised for this payment: {w.raised_reason}</p>}
          {(w.mark_done || w.finish_job) && (
            <p className="mt-2 text-xs text-slate-500">
              {w.job_updated_at ? 'The job was updated when this was approved.' : `When this is approved, ${[w.mark_done ? `${qtyText(w.quantity)} ${w.unit ?? ''} is marked done` : null, w.finish_job ? 'the job closes' : null].filter(Boolean).join(' and ')}.`}
            </p>
          )}
          {needsJob && <WhichJob expenseId={expense.id} projectId={expense.project_id!} work={w.work ?? ''} quantity={w.quantity} unit={w.unit} asksQuantity={!w.basis} blocks={!w.moved} />}
        </section>
      )}
      {travel && (
        <section className={card}>
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"><Plane className="h-4 w-4" /> The trip</h2>
          <dl className="mt-3 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
            <Fact k="Who">{travel.travellers}</Fact>
            <Fact k="Where">{[travel.from_place, travel.to_place].filter(Boolean).join(' to ')}</Fact>
            <Fact k="When">{travel.leaves_on ? formatDate(travel.leaves_on) : ''}{travel.returns_on ? ` to ${formatDate(travel.returns_on)}` : ''}</Fact>
            {travel.ticket_no && <Fact k="Ticket">{travel.ticket_no}</Fact>}
            {travel.purpose && <Fact k="For">{travel.purpose}</Fact>}
          </dl>
        </section>
      )}
      {(moves.length > 0 || expense.plain_reason) && (
        <section className={`${card} text-xs text-slate-600 dark:text-slate-300`}>
          {moves.map(m => (
            <p key={m.id} className="flex items-start gap-1.5"><Shuffle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-400" />
              <span>{m.moved_to === 'plain' ? 'Left as a plain expense' : `Moved from a plain expense to ${m.moved_to === 'labour' ? "someone's work" : m.moved_to === 'owner' ? 'Owner drawings' : 'transport'}`} by {m.moved_by_name ?? 'finance'}, {formatDate(m.moved_at)}{m.note && m.moved_to !== 'plain' ? `: ${m.note}` : ''}</span></p>
          ))}
          {expense.plain_reason && <p className="mt-1">Why it is a plain expense: {expense.plain_reason}</p>}
        </section>
      )}
    </>
  )
}

function Fact({ k, children }: { k: string; children: React.ReactNode }) {
  return <div><dt className="text-xs text-slate-500">{k}</dt><dd className="text-slate-800 dark:text-slate-100">{children}</dd></div>
}

function WhichJob({ expenseId, projectId, work, quantity, unit, asksQuantity, blocks }: {
  expenseId: string; projectId: string; work: string; quantity: number | null; unit: string | null
  /** An old expense moved here never said how much was done. */
  asksQuantity: boolean; blocks: boolean
}) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const { data: jobs } = useWorkPayJobs(projectId)
  const [job, setJob] = useState<JobAnswer>(NO_JOB)
  const [qty, setQty] = useState<number | null>(quantity)
  const [u, setU] = useState(unit ?? 'm²')
  const [busy, setBusy] = useState(false)
  const part = jobs?.jobs.find(j => j.id === job.jobId)?.items.find(i => i.id === job.itemId) ?? null
  if (!jobs) return null
  if (!jobs.can_make) return <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:bg-amber-900/10 dark:text-amber-200">{jobs.manager ?? 'Operations'} was asked which work order this was for.{blocks ? ' Finance can approve it after that.' : ''}</p>
  const theUnit = part?.unit ?? u
  const problem = !job.jobId && !job.making ? 'Pick the work order, or make one' : jobProblem(job, jobs, qty, quantity != null)

  async function save() {
    setBusy(true)
    const { data, error } = await supabase.rpc('set_expense_job', { p_expense: expenseId, p: { ...jobPayload(job), quantity: qty, unit: qty ? theUnit : null, mark_done: !!qty } })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    for (const k of ['expense-work', 'work-pay-jobs', 'expense-approval-queue', 'work-order-payments']) qc.invalidateQueries({ queryKey: [k] })
    toast(`Tied to ${(data as { job: string }).job}`, 'success')
  }

  return (
    <div className="mt-4 space-y-3 rounded-xl border border-amber-200 bg-amber-50/60 p-3 dark:border-amber-800/40 dark:bg-amber-900/10">
      <div>
        <p className="text-sm font-semibold text-slate-800 dark:text-slate-100">Which job was this for?</p>
        <p className="text-xs text-slate-600 dark:text-slate-300">{blocks ? 'Finance approves it once the work order is known.' : 'So its cost shows on the job.'}</p>
      </div>
      {asksQuantity && (
        <Ask label={<>How much was done <span className="font-normal text-slate-400">(if it is counted)</span></>}>
          <div className="flex items-center gap-2">
            <div className="w-32"><FormattedNumberInput className={fieldCls} value={qty} onChange={n => setQty(n ?? null)} /></div>
            {part?.unit ? <span className="text-sm text-slate-500">{part.unit}</span> : <div className="w-24 shrink-0"><select className={fieldCls} value={u} onChange={e => setU(e.target.value)} aria-label="Unit">{[...new Set([...UNITS, u])].map(x => <option key={x}>{x}</option>)}</select></div>}
          </div>
        </Ask>
      )}
      <JobChoice data={jobs} work={work} quantity={qty} unit={theUnit} counted={quantity != null} value={job} onChange={setJob} />
      <div className="flex items-center gap-3">
        <button type="button" onClick={save} disabled={busy || !!problem} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">{busy ? 'Saving…' : 'Save the job'}</button>
        {problem && <span className="text-xs text-slate-500">{problem}</span>}
      </div>
    </div>
  )
}
