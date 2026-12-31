import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { Wrench } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatCurrency, formatDate } from '@/lib/utils'

interface Source {
  job_id: string; job_code: string; title: string; machine: string | null; what: string; price: number | null
  garage: string | null; trip: string | null; back_on: string | null; fixed: boolean | null; job_status: string
}

/** The repairs a payment is for, when it came from maintenance (637). */
export function MaintExpenseCard({ expenseId }: { expenseId: string }) {
  const { data: rows } = useQuery({
    queryKey: ['expense-maint-source', expenseId],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('maint_expense_source', { p_expense: expenseId })
      if (error) throw error
      return (data ?? []) as Source[]
    },
  })
  if (!rows?.length) return null
  const { garage, trip } = rows[0]
  return (
    <div className="rounded-xl border bg-white p-4 dark:border-slate-700 dark:bg-slate-800">
      <p className="flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100"><Wrench className="h-4 w-4 text-brand" /> {garage ? `Garage repair at ${garage}` : 'Paid directly for a repair'}</p>
      <p className="text-xs text-slate-500">{garage ? <>Made from the garage's price on <Link to="/maintenance?tab=garage" className="text-brand hover:underline">{trip}</Link>.</> : 'Asked for from maintenance, without purchasing.'}</p>
      <ul className="mt-2 divide-y text-sm dark:divide-slate-700">
        {rows.map(r => (
          <li key={r.job_id + r.what} className="flex items-center gap-3 py-2">
            <Link to={`/maintenance/${r.job_id}`} className="min-w-0 flex-1 hover:underline">
              <span className="block font-medium text-slate-800 dark:text-slate-100">{r.machine ?? r.title}</span>
              <span className="block text-xs text-slate-500">{r.job_code} · {r.what}{r.back_on ? ` · ${r.fixed ? 'fixed' : 'not fixed'}, back ${formatDate(r.back_on)}` : garage ? ' · still at the garage' : ''}</span>
            </Link>
            {r.price != null && <span className="tabular-nums text-slate-700 dark:text-slate-200">{formatCurrency(r.price)}</span>}
          </li>
        ))}
      </ul>
    </div>
  )
}
