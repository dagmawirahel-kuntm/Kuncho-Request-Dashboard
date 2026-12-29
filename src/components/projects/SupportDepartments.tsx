// A job's supporting departments (migration 630): each does its part through
// its own work orders, at cost on the job, and names the person who runs that
// part: the department head by default, or the job owner. When the job owner
// runs it, the department head approves those entries (no one approves their own).
// 631: that approver signs the part's work order attendance sheets and can run
// its work orders; HR still approves attendance and overtime.
import { useMemo } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { useStaff } from '@/hooks/useLookups'
import { SearchableSelect } from '@/components/shared/SearchableSelect'
import { useJobDepartments, useSupportParts } from '@/lib/jobDepartments'

export function SupportDepartments({ projectId, leadDepartmentId, jobOwnerId }: { projectId: string; leadDepartmentId: string | null; jobOwnerId: string | null }) {
  const { toast } = useToast()
  const qc = useQueryClient()
  const { data: depts = [] } = useJobDepartments()
  const { data: parts = [] } = useSupportParts(projectId)
  const { data: staff = [] } = useStaff()
  const staffOptions = useMemo(() => staff.map((s: { id: string; employee_name: string }) => ({ id: s.id, label: s.employee_name })), [staff])
  const refresh = () => qc.invalidateQueries({ queryKey: ['support-parts', projectId] })

  async function toggle(deptId: string, on: boolean) {
    const head = depts.find(d => d.id === deptId)?.head_staff_id ?? null
    const { error } = on
      ? await supabase.from('project_support_departments').insert({ project_id: projectId, department_id: deptId, runner_staff_id: head })
      : await supabase.from('project_support_departments').delete().eq('project_id', projectId).eq('department_id', deptId)
    if (error) { toast(error.message, 'error'); return }
    refresh()
  }
  async function setRunner(deptId: string, runner: string | null) {
    const { error } = await supabase.from('project_support_departments').update({ runner_staff_id: runner }).eq('project_id', projectId).eq('department_id', deptId)
    if (error) { toast(error.message, 'error'); return }
    refresh()
  }

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium text-slate-600 dark:text-slate-400">Supporting departments</p>
      {depts.filter(d => d.id !== leadDepartmentId).map(d => {
        const part = parts.find(p => p.department_id === d.id)
        const ownerRuns = !!part?.runner_staff_id && part.runner_staff_id === jobOwnerId
        return (
          <div key={d.id} className="grid gap-2 sm:grid-cols-[180px_minmax(0,1fr)] sm:items-center">
            <label className="flex min-h-[36px] items-center gap-2 text-sm text-slate-700 dark:text-slate-200">
              <input type="checkbox" className="h-4 w-4" checked={!!part} onChange={e => toggle(d.id, e.target.checked)} /> {d.name}
            </label>
            {part && (
              <div>
                <SearchableSelect value={part.runner_staff_id} onChange={v => setRunner(d.id, v)} options={staffOptions} placeholder={`Who runs it (default: ${d.head_title})`} />
                {(() => {
                  const approverId = !part.runner_staff_id || ownerRuns ? d.head_staff_id : part.runner_staff_id
                  const approver = staff.find((s: { id: string; employee_name: string }) => s.id === approverId)?.employee_name
                  return (
                    <p className="mt-1 text-[11px] text-slate-500">
                      {ownerRuns ? 'The job owner runs this part, so ' : ''}
                      {approver ? `${approver} signs its work orders' attendance sheets.` : `The ${d.head_title} signs its work orders' attendance sheets; name them on the Sales board.`}
                      {' '}HR still approves attendance and overtime.
                    </p>
                  )
                })()}
              </div>
            )}
          </div>
        )
      })}
      <p className="text-[11px] text-slate-400">Their work orders count under their own department, at cost on this job.</p>
    </div>
  )
}
