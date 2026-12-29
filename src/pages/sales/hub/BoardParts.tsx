// Sales board parts added with migration 630: won deals waiting for their
// handover, and the five job departments with their heads and numbers.
import { useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useAuth } from '@/contexts/AuthContext'
import { formatCurrency } from '@/lib/utils'
import { useStaff } from '@/hooks/useLookups'
import { useDepartmentReport, useJobDepartments } from '@/lib/jobDepartments'
import { PROOF_LABEL, dealStage } from '@/lib/salesJourney'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import type { HubDeal } from '@/lib/salesHub'
import type { WonProof } from '@/types/database'

/** Won deals: those still waiting for the job owner, then the latest handed over. */
export function WonPanel({ deals }: { deals: HubDeal[] }) {
  const waiting = deals.filter(d => dealStage(d.stage) === 'won')
  const handed = deals.filter(d => d.stage === 'handed_over')
    .sort((a, b) => (b.handed_over_at ?? '').localeCompare(a.handed_over_at ?? '')).slice(0, 5)
  const row = (d: HubDeal) => (
    <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
      <div className="min-w-0">
        <Link to={`/opportunities/${d.id}/edit`} className="font-medium text-slate-800 hover:text-brand dark:text-slate-100">{d.title}</Link>
        <p className="truncate text-xs text-slate-500 dark:text-slate-400">
          {[d.party, d.lead_department, d.won_proof ? PROOF_LABEL[d.won_proof as WonProof] : 'no proof recorded'].filter(Boolean).join(' · ')}
          {d.won_proof === 'proof_to_follow' && <span className="text-amber-600"> · proof still to come</span>}
        </p>
      </div>
      {d.project_id
        ? <Link to={`/projects/${d.project_id}`} className="shrink-0 text-xs text-indigo-600 hover:underline dark:text-indigo-300">{d.project_name ?? 'Project'} →</Link>
        : <span className="shrink-0 text-xs text-amber-600">No project linked</span>}
    </li>
  )
  return (
    <div className="space-y-3">
      <div>
        <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Waiting for the job owner ({waiting.length})</p>
        {waiting.length ? <ul className="divide-y dark:divide-slate-700">{waiting.map(row)}</ul>
          : <p className="py-2 text-xs text-slate-400">None. A won deal moves to Handed over when its job owner accepts it or the first work order is raised.</p>}
      </div>
      {!!handed.length && (
        <div>
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400">Handed over lately</p>
          <ul className="divide-y dark:divide-slate-700">{handed.map(row)}</ul>
        </div>
      )}
    </div>
  )
}

/** The five departments: head, open deals, won value, and work done for any job. */
export function DepartmentsPanel() {
  const { role } = useAuth()
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: depts = [] } = useJobDepartments()
  const { data: report } = useDepartmentReport()
  const { data: staff = [] } = useStaff()
  const staffOptions = useMemo(() => staff.map((s: { id: string; employee_name: string }) => ({ id: s.id, label: s.employee_name })), [staff])
  const canSetHead = role === 'admin' || role === 'executive'

  async function setHead(id: string, head: string | null) {
    const { error } = await supabase.from('job_departments').update({ head_staff_id: head }).eq('id', id)
    if (error) { toast(error.message, 'error'); return }
    qc.invalidateQueries({ queryKey: ['job-departments'] })
    toast('Head saved', 'success')
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
      {depts.map(d => {
        const s = report?.sales.find(r => r.department_id === d.id)
        const w = report?.work.find(r => r.department_id === d.id)
        const headName = staff.find((x: { id: string }) => x.id === d.head_staff_id)?.employee_name
        return (
          <div key={d.id} className="rounded-lg border p-3 text-sm dark:border-slate-700">
            <p className="font-semibold text-slate-800 dark:text-slate-100">{d.name}</p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{d.owns}</p>
            <div className="mt-2 text-xs">
              <p className="text-slate-500 dark:text-slate-400">{d.head_title}</p>
              {canSetHead
                ? <SearchableSelect value={d.head_staff_id} onChange={v => setHead(d.id, v)} options={staffOptions} placeholder="Pick the head…" />
                : <p className="font-medium text-slate-700 dark:text-slate-200">{headName ?? 'Not set yet'}</p>}
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-2 gap-y-1 text-xs tabular-nums">
              <dt className="text-slate-500">Open deals</dt><dd className="text-right">{s?.open_deals ?? 0} · {formatCurrency(Number(s?.open_value ?? 0))}</dd>
              <dt className="text-slate-500">Won</dt><dd className="text-right">{s?.won_deals ?? 0} · {formatCurrency(Number(s?.won_value ?? 0))}</dd>
              <dt className="text-slate-500">Active jobs led</dt><dd className="text-right">{s?.active_projects ?? 0}</dd>
              <dt className="text-slate-500">Open work orders</dt><dd className="text-right">{w?.open_work_orders ?? 0}{w?.open_supporting ? ` (${w.open_supporting} on others' jobs)` : ''}</dd>
              <dt className="text-slate-500">Cost of its work</dt><dd className="text-right">{formatCurrency(Number(w?.total_cost ?? 0))}</dd>
            </dl>
          </div>
        )
      })}
      <p className="text-[11px] text-slate-400 sm:col-span-2 xl:col-span-5">
        Sales and won value count under the lead department only. Work and its cost count under the department doing each work order, at cost, whoever leads the job.
      </p>
    </div>
  )
}
