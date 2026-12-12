import { useState } from 'react'
import { Link } from 'react-router-dom'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Share2, RefreshCw } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Panel } from '@/components/record/Record'
import { money } from '@/lib/buckets'

type Share = { project_id: string; project_name: string; workshop: number; office: number; total: number }

/**
 * What each project carries of the overhead this fiscal year (592). Workshop
 * costs (supplies, upkeep, PPE, workshop salaries) go by the worker-days each
 * project used; office, rent and admin by each project's share of direct
 * cost. Re-run every night; finance can re-run it now.
 */
export function OverheadSpreadPanel({ canRerun }: { canRerun: boolean }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const [running, setRunning] = useState(false)
  const [showAll, setShowAll] = useState(false)
  const { data: rows = [], isLoading } = useQuery({
    queryKey: ['project-overhead-share'],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('project_overhead_share')
      if (error) throw error
      return (data ?? []) as Share[]
    },
  })

  async function rerun() {
    setRunning(true)
    const { error } = await supabase.rpc('rebuild_cost_allocation')
    setRunning(false)
    if (error) { toast(error.message, 'error'); return }
    toast('Overhead spread again for every month of the year', 'success')
    qc.invalidateQueries({ queryKey: ['project-overhead-share'] })
  }

  const ws = rows.reduce((s, r) => s + Number(r.workshop), 0)
  const of = rows.reduce((s, r) => s + Number(r.office), 0)
  const shown = showAll ? rows : rows.slice(0, 10)

  return (
    <Panel title="Spread onto projects" icon={Share2} count={rows.length} padded={false}
      action={canRerun && (
        <button onClick={rerun} disabled={running}
          className="inline-flex items-center gap-1 rounded-md border px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-600 dark:text-slate-300 dark:hover:bg-slate-700">
          <RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} /> {running ? 'Spreading…' : 'Re-run now'}
        </button>
      )}>
      <p className="border-b px-4 py-2 text-xs text-slate-500 dark:border-slate-700 dark:text-slate-400">
        Workshop costs ({money(Math.round(ws))}: supplies, upkeep, PPE and workshop salaries) follow the worker-days each project used that month.
        Office, rent and admin ({money(Math.round(of))}) follow each project's share of that month's direct cost.
        Bills still waiting for a project are left out until they're placed. Re-run every night.
      </p>
      {isLoading ? <p className="p-6 text-center text-sm text-slate-400">Loading…</p> : rows.length === 0 ? (
        <p className="p-6 text-center text-sm text-slate-400">Nothing spread yet this fiscal year.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-xs text-slate-500 dark:text-slate-400">
              <tr className="border-b dark:border-slate-700">
                <th className="px-4 py-2 text-left font-medium">Project</th>
                <th className="px-4 py-2 text-right font-medium">Workshop</th>
                <th className="px-4 py-2 text-right font-medium">Office &amp; admin</th>
                <th className="px-4 py-2 text-right font-medium">Carried</th>
              </tr>
            </thead>
            <tbody className="divide-y dark:divide-slate-700">
              {shown.map(r => (
                <tr key={r.project_id}>
                  <td className="px-4 py-2"><Link to={`/projects/${r.project_id}`} className="text-slate-700 hover:text-brand dark:text-slate-200">{r.project_name}</Link></td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-600 dark:text-slate-300">{money(Math.round(Number(r.workshop)))}</td>
                  <td className="px-4 py-2 text-right tabular-nums text-slate-600 dark:text-slate-300">{money(Math.round(Number(r.office)))}</td>
                  <td className="px-4 py-2 text-right font-medium tabular-nums text-slate-800 dark:text-slate-100">{money(Math.round(Number(r.total)))}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {rows.length > 10 && (
            <button onClick={() => setShowAll(v => !v)} className="w-full border-t px-4 py-2 text-xs text-slate-500 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-700/50">
              {showAll ? 'Show fewer' : `Show all ${rows.length} projects`}
            </button>
          )}
        </div>
      )}
    </Panel>
  )
}
