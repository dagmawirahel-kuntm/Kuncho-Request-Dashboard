// Job departments (migration 630): the lines of client work a job belongs to
// (MICE, Interiors, Projects, Workshop Production, Leather), each with a head.
// Not the company's org chart, which is the departments table.
import { useQuery } from '@tanstack/react-query'
import { supabase } from '@/lib/supabase'
import type { JobDepartment } from '@/types/database'

export function useJobDepartments() {
  return useQuery({
    queryKey: ['job-departments'],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from('job_departments').select('*').order('sort_order')
      if (error) throw error
      return (data ?? []) as JobDepartment[]
    },
  })
}

/** v_department_work: work and cost by the department doing it. */
export interface DepartmentWorkRow {
  department_id: string
  department: string
  sort_order: number
  open_work_orders: number
  done_work_orders: number
  jobs_with_open_work: number
  open_supporting: number
  labour_cost: number
  materials_cost: number
  total_cost: number
}
/** v_department_sales: deals and won value by the lead department. */
export interface DepartmentSalesRow {
  department_id: string
  department: string
  sort_order: number
  open_deals: number
  open_value: number
  won_deals: number
  won_value: number
  active_projects: number
}

export function useDepartmentReport() {
  return useQuery({
    queryKey: ['department-report'],
    queryFn: async () => {
      const [w, s] = await Promise.all([
        supabase.from('v_department_work').select('*').order('sort_order'),
        supabase.from('v_department_sales').select('*').order('sort_order'),
      ])
      if (w.error) throw w.error
      if (s.error) throw s.error
      return { work: (w.data ?? []) as DepartmentWorkRow[], sales: (s.data ?? []) as DepartmentSalesRow[] }
    },
  })
}

/** A project's supporting departments and who runs each part. */
export interface SupportPart { project_id: string; department_id: string; runner_staff_id: string | null }
export function useSupportParts(projectId: string | null | undefined) {
  return useQuery({
    queryKey: ['support-parts', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const { data, error } = await supabase.from('project_support_departments').select('project_id, department_id, runner_staff_id').eq('project_id', projectId!)
      if (error) throw error
      return (data ?? []) as SupportPart[]
    },
  })
}
