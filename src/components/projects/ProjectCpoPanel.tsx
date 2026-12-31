import { Link } from 'react-router-dom'
import { Landmark, Plus } from 'lucide-react'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency, formatDate } from '@/lib/utils'
import { cpoState, purposeLabel, useProjectCpos } from '@/lib/cpo'
import { Panel, Pill } from '@/components/record/Record'

/** The CPOs a project's client holds as guarantees (635). Shown with the money, never counted in the cost. */
export function ProjectCpoPanel({ projectId }: { projectId: string }) {
  const { hasRole } = useAuth()
  const { data: cpos = [], isLoading, isError } = useProjectCpos(projectId)
  const today = new Date().toLocaleDateString('en-CA')
  const canAsk = hasRole('admin', 'executive', 'finance', 'project_manager', 'operations_manager', 'procurement_officer', 'sales')
  return (
    <Panel title="CPOs with the client" icon={Landmark} count={cpos.length || null}
      action={canAsk ? <Link to={`/expenses/new/cpo?purpose=retention&project_id=${projectId}`} className="inline-flex items-center gap-1 text-sm font-semibold text-brand hover:underline"><Plus className="h-4 w-4" /> Ask for a retention CPO</Link> : undefined}>
      {isError ? <p className="text-sm text-red-600 dark:text-red-400">The CPOs didn't load. Refresh the page to try again.</p>
        : isLoading ? <p className="text-sm text-slate-500">Loading…</p>
        : !cpos.length ? <p className="text-sm text-slate-500 dark:text-slate-400">None yet. A CPO can stand in place of the retention, so the client pays us in full.</p>
        : (
          <ul className="divide-y dark:divide-slate-700">
            {cpos.map(b => {
              const s = cpoState(b, today)
              const body = (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-semibold text-slate-800 dark:text-slate-100">{purposeLabel(b.purpose) ?? 'CPO'}{b.percent ? ` · ${Number(b.percent)}%` : ''}</span>
                    <span className="block text-xs text-slate-500 dark:text-slate-400">
                      {[b.letter_no ?? b.bond_id_ref, b.returned_on ? `came back ${formatDate(b.returned_on).split(' · ')[0]}` : b.due_back ? `back on ${formatDate(b.due_back).split(' · ')[0]}` : 'no return date'].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                  <Pill tone={s.tone}>{s.label}</Pill>
                  <span className="text-sm font-semibold tabular-nums text-slate-800 dark:text-slate-100">{formatCurrency(Number(b.total_bond_amount ?? 0))}</span>
                </>
              )
              const row = 'flex items-center gap-3 py-2.5'
              return <li key={b.id}>{b.related_expense_id ? <Link to={`/expenses/${b.related_expense_id}`} className={`${row} hover:opacity-80`}>{body}</Link> : <div className={row}>{body}</div>}</li>
            })}
          </ul>
        )}
    </Panel>
  )
}
