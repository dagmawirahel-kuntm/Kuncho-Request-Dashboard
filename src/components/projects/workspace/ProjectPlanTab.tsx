import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Boxes, Plus } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { useToast } from '@/contexts/ToastContext'
import { Panel } from '@/components/record/Record'
import { ScheduleSection } from '@/components/projects/ScheduleSection'
import { PlanOverview } from '@/components/workshop/PlanOverview'
import { PACKAGE_KEYS, useCanArrangePackages, useProjectPackage } from '@/lib/workshopPackages'

// The job's Plan tab (626): its work plan, right on the job's page, so
// nobody hunts for it in the menu. Laid out as a grid, a board, or stage by stage. A job with no plan can start one here.
// The older Schedule shows here only for the few jobs that still have one;
// new work goes on the plan.

function useHasSchedule(projectId: string) {
  return useQuery({
    queryKey: ['project-has-schedule', projectId],
    queryFn: async () => {
      const { data, error } = await supabase.from('schedules').select('id, schedule_tasks(count)').eq('project_id', projectId)
      if (error) throw error
      return ((data ?? []) as { schedule_tasks?: { count: number }[] }[]).some(s => (s.schedule_tasks?.[0]?.count ?? 0) > 0)
    },
    staleTime: 300000,
  })
}

export function ProjectPlanTab({ projectId, projectName }: { projectId: string; projectName: string }) {
  const qc = useQueryClient()
  const { toast } = useToast()
  const canArrange = useCanArrangePackages()
  const { data: plan, isLoading } = useProjectPackage(projectId)
  const { data: hasSchedule } = useHasSchedule(projectId)
  const [busy, setBusy] = useState(false)

  async function start() {
    setBusy(true)
    const { error } = await supabase.rpc('save_workshop_package', { p_project: projectId, p_title: null, p_target: null, p_note: null })
    setBusy(false)
    if (error) { toast(error.message, 'error'); return }
    for (const k of PACKAGE_KEYS) qc.invalidateQueries({ queryKey: [k] })
    toast('Work plan started', 'success')
  }

  return (
    <div className="space-y-4">
      {isLoading ? <p className="p-6 text-sm text-slate-500">Loading…</p>
        : plan ? <PlanOverview id={plan.id} />
        : (
          <Panel title="Work plan" icon={Boxes}>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              This job has no work plan yet. The plan lists the pieces being made or built and puts each work order on its piece and stage, so everyone sees who does what next.
            </p>
            {canArrange
              ? <button disabled={busy} onClick={start} className="mt-3 inline-flex min-h-[44px] items-center gap-1.5 rounded-lg bg-brand px-4 text-sm font-semibold text-white disabled:opacity-50"><Plus className="h-4 w-4" /> Start the work plan</button>
              : <p className="mt-2 text-xs text-slate-500">The job's PM or operations start it.</p>}
          </Panel>
        )}
      {hasSchedule && (
        <details className="rounded-xl border bg-white dark:border-slate-700 dark:bg-slate-800">
          <summary className="cursor-pointer px-4 py-3 text-sm font-semibold text-slate-600 dark:text-slate-300">Older schedule for this job</summary>
          <div className="p-4 pt-0">
            <p className="mb-3 text-xs text-slate-500">Kept for reference. New work goes on the work plan above.</p>
            <ScheduleSection projectId={projectId} projectName={projectName} />
          </div>
        </details>
      )}
    </div>
  )
}
