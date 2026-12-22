// Payments made straight on this job (618): who, for which part, how much.
import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Banknote } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatCurrency } from '@/lib/utils'
import { shortDate } from '@/lib/jobRequests'
import { workTerms, type ExpenseWork } from '@/lib/expenseRouting'
import type { WorkOrder } from '@/types/database'

type Row = Pick<ExpenseWork, 'basis' | 'quantity' | 'unit' | 'days' | 'people' | 'rate'> & {
  expense_id: string; code: string; paid_on: string; who: string | null; work: string | null; part: string | null; amount: number | null; approval_status: string; payment_state: string | null
}

export function JobPaymentsCard({ wo }: { wo: Pick<WorkOrder, 'id' | 'project_id' | 'status'> }) {
  const { data: rows = [] } = useQuery({
    queryKey: ['work-order-payments', wo.id],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('work_order_payments', { p_wo: wo.id })
      if (error) throw error
      return (data ?? []) as Row[]
    },
  })
  const open = wo.status === 'requested' || wo.status === 'in_progress'
  if (!rows.length && !open) return null
  const total = rows.reduce((s, r) => s + (r.approval_status === 'rejected' ? 0 : Number(r.amount ?? 0)), 0)
  return (
    <section className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
        <div>
          <h2 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700 dark:text-slate-200"><Banknote className="h-4 w-4" /> Paid for this job</h2>
          <p className="text-xs text-slate-500">{rows.length ? 'Payments outside the weekly labour pay.' : 'For work that is not on the weekly labour pay.'}</p>
        </div>
        <div className="flex items-center gap-3">
          {total > 0 && <span className="text-sm font-bold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(total)}</span>}
          {open && <Link to={`/expenses/new/work?project_id=${wo.project_id}&work_order=${wo.id}`} className="rounded-md border px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">Pay someone for it</Link>}
        </div>
      </div>
      {rows.length > 0 && (
        <ul className="divide-y border-t dark:divide-slate-700 dark:border-slate-700">
          {rows.map(r => (
            <li key={r.expense_id} className="flex items-start justify-between gap-3 px-4 py-2.5 text-sm">
              <div className="min-w-0">
                <Link to={`/expenses/${r.expense_id}`} className="font-medium text-slate-800 hover:underline dark:text-slate-100">{r.who ?? 'Someone'}</Link>
                <p className="text-xs text-slate-500">{[r.part ?? r.work, workTerms(r), shortDate(r.paid_on)].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="shrink-0 text-right">
                {r.amount != null && <p className="tabular-nums">{formatCurrency(r.amount)}</p>}
                <p className="text-xs text-slate-500">{r.approval_status === 'rejected' ? 'Rejected' : r.payment_state === 'paid' ? 'Paid' : r.approval_status === 'finance_approved' ? 'Approved' : 'Waiting for finance'}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
