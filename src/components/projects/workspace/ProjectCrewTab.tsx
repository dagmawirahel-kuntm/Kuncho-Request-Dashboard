import { Link } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { formatDate } from '@/lib/utils'
import { birr } from '@/lib/projectOverview'

const SUB_STATUS: Record<string, { label: string; cls: string }> = {
  drafting: { label: 'Drafting', cls: 'text-slate-600 dark:text-slate-300' },
  agreed: { label: 'Agreed', cls: 'text-blue-700 dark:text-blue-300' },
  in_progress: { label: 'In progress', cls: 'text-blue-700 dark:text-blue-300' },
  completed: { label: 'Complete', cls: 'text-emerald-700 dark:text-emerald-400' },
  terminated: { label: 'Ended', cls: 'text-slate-500' },
}

/**
 * Who is doing the work on a project (594): subcontractors with what's been
 * certified, the daily labour sheets, then the work board and staff.
 */
export function ProjectCrewTab({ projectId, children }: { projectId: string; children?: React.ReactNode }) {
  const { data: subs = [] } = useQuery({
    queryKey: ['project-subcontracts', projectId],
    queryFn: async () => {
      const { data, error } = await supabase.from('v_subcontract_board')
        .select('id, vendor_name, scope_of_work, agreed_amount, certified, paid, status, percent_complete')
        .eq('project_id', projectId).order('created_at')
      if (error) throw error
      return (data ?? []) as { id: string; vendor_name: string | null; scope_of_work: string | null; agreed_amount: number; certified: number; paid: number; status: string; percent_complete: number }[]
    },
  })
  const { data: days = [] } = useQuery({
    queryKey: ['project-labour-days', projectId],
    queryFn: async () => {
      const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)
      const { data, error } = await supabase.from('labour_days').select('id, work_date, status').eq('project_id', projectId).gte('work_date', since).order('work_date', { ascending: false })
      if (error) throw error
      return (data ?? []) as { id: string; work_date: string; status: string }[]
    },
  })
  const open = days.filter(d => d.status === 'open').length

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start gap-4">
        <section className="min-w-0 flex-[999_1_520px] overflow-hidden rounded-xl border bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <header className="flex items-baseline justify-between border-b px-4 py-3 dark:border-slate-700">
            <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Subcontractors</h2>
            <Link to={`/subcontracts/new?project=${projectId}`} className="text-xs font-medium text-brand hover:underline">+ Subcontract</Link>
          </header>
          {subs.length === 0 ? <p className="px-4 py-4 text-sm text-slate-500">No subcontractors on this project.</p> : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[560px] text-sm">
                <thead className="text-left text-[11px] uppercase tracking-wide text-slate-500">
                  <tr className="border-b dark:border-slate-700"><th className="px-4 py-2">Scope</th><th className="px-2 py-2">Who</th><th className="px-2 py-2">Status</th><th className="px-2 py-2 text-right">Agreed</th><th className="px-4 py-2 text-right">Certified</th></tr>
                </thead>
                <tbody className="divide-y dark:divide-slate-700/60">
                  {subs.map(s => (
                    <tr key={s.id}>
                      <td className="px-4 py-2"><Link to={`/subcontracts/${s.id}`} className="font-medium text-slate-800 hover:text-brand hover:underline dark:text-slate-100">{s.scope_of_work?.trim() || 'Subcontract'}</Link></td>
                      <td className="px-2 py-2 text-slate-600 dark:text-slate-300">{s.vendor_name ?? '—'}</td>
                      <td className={`whitespace-nowrap px-2 py-2 text-xs font-semibold ${SUB_STATUS[s.status]?.cls ?? ''}`}>{SUB_STATUS[s.status]?.label ?? s.status}</td>
                      <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{birr(Number(s.agreed_amount))}</td>
                      <td className="whitespace-nowrap px-4 py-2 text-right tabular-nums">{birr(Number(s.certified))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="min-w-0 flex-[1_1_300px] space-y-3 rounded-xl border bg-white p-4 shadow-sm dark:border-slate-700 dark:bg-slate-800">
          <h2 className="text-sm font-semibold text-slate-800 dark:text-slate-100">Daily labour</h2>
          {days.length === 0
            ? <p className="text-sm text-slate-600 dark:text-slate-300">No labour sheets in the last 14 days.</p>
            : <p className="text-sm text-slate-600 dark:text-slate-300">
                {days.length} sheet{days.length === 1 ? '' : 's'} in the last 14 days, the latest {formatDate(days[0].work_date)}.
                {open > 0 && <span className="text-amber-700 dark:text-amber-400"> {open} not submitted.</span>}
              </p>}
          <Link to={`/labour/day?project=${projectId}`} className="inline-flex min-h-[44px] items-center rounded-lg bg-brand px-4 text-sm font-semibold text-white hover:bg-brand/90">Log today's crew</Link>
          <p className="border-t pt-2 text-xs text-slate-500 dark:border-slate-700">Overtime, the pay desk and workers are under <Link to="/labour" className="text-brand hover:underline">Labour</Link>.</p>
        </section>
      </div>
      {children}
    </div>
  )
}
